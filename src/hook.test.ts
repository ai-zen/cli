import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { t } from "./i18n/index.js";
import { installHook, uninstallHook } from "./hook.js";

const MARKER_START = "# === ai hook (开始) ===";
const MARKER_END = "# === ai hook (结束) ===";

let home: string;
let rcFile: string;
const originalHome = process.env.HOME;
const originalUserProfile = process.env.USERPROFILE;
const originalShell = process.env.SHELL;

beforeEach(async () => {
  home = await fs.mkdtemp(join(tmpdir(), "aiz-hook-test-"));
  rcFile = join(home, ".bashrc");
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.SHELL = "/bin/bash";
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  if (originalUserProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = originalUserProfile;
  if (originalShell === undefined) delete process.env.SHELL;
  else process.env.SHELL = originalShell;
  await fs.rm(home, { recursive: true, force: true });
});

const read = () => fs.readFile(rcFile, "utf-8");
const countBlocks = (content: string) => content.split(MARKER_START).length - 1;

describe("installHook", () => {
  it('写入 bash 钩子，函数体为 `ai --tui --new -- "$@"`', async () => {
    await installHook();
    const content = await read();
    expect(content).toContain(MARKER_START);
    expect(content).toContain(MARKER_END);
    expect(content).toContain("command_not_found_handle() {");
    expect(content).toContain('  ai --tui --new -- "$@"');
    expect(countBlocks(content)).toBe(1);
  });

  it("保留 rc 文件原有内容", async () => {
    await fs.writeFile(rcFile, "export FOO=1\nalias ll='ls -l'\n", "utf-8");
    await installHook();
    const content = await read();
    expect(content).toContain("export FOO=1");
    expect(content).toContain("alias ll='ls -l'");
  });

  it("重复安装是幂等的（不重复追加块）", async () => {
    await installHook();
    const first = await read();
    await installHook();
    const second = await read();
    expect(second).toBe(first);
    expect(countBlocks(second)).toBe(1);
  });

  it('已装旧函数体（`ai --tui --new "$@"`，没有 `--`）时原地升级到最新版本', async () => {
    await fs.writeFile(
      rcFile,
      [
        "export FOO=1",
        "",
        MARKER_START,
        "command_not_found_handle() {",
        '  ai --tui --new "$@"',
        "}",
        MARKER_END,
        "",
      ].join("\n"),
      "utf-8",
    );

    await installHook();
    const content = await read();
    expect(content).toContain('ai --tui --new -- "$@"');
    expect(content).not.toContain('ai --tui --new "$@"');
    expect(countBlocks(content)).toBe(1);
    expect(content).toContain("export FOO=1");
  });

  it("rc 里残留两个块、且第一块已是最新版时，仍会收敛成一个块", async () => {
    await installHook();
    const installed = await read();
    await fs.writeFile(
      rcFile,
      [
        installed.replace(/\n+$/, ""),
        MARKER_START,
        "command_not_found_handle() {",
        '  aiz "$@"',
        "}",
        MARKER_END,
        "",
      ].join("\n"),
      "utf-8",
    );
    expect(countBlocks(await read())).toBe(2);

    await installHook();
    const content = await read();
    expect(countBlocks(content)).toBe(1);
    expect(content).not.toContain('aiz "$@"');
    expect(content).toContain('ai --tui --new -- "$@"');
  });

  it("rc 读不出来（不是「不存在」）：命令失败，rc 一个字节都没动", async () => {
    await fs.writeFile(rcFile, "export FOO=1\n", "utf-8");
    await fs.chmod(rcFile, 0o200);

    await expect(installHook()).rejects.toThrow(/EACCES/);

    await fs.chmod(rcFile, 0o600);
    expect(await read()).toBe("export FOO=1\n");
  });

  it("不支持的 shell：走注入的 error 与 exit，退出码 1", async () => {
    const errors: string[] = [];
    const exits: number[] = [];
    const exit = (code: number): never => {
      exits.push(code);
      throw new Error("exit");
    };

    await expect(
      installHook({
        env: { SHELL: "/bin/fish" },
        home,
        error: (line) => errors.push(line),
        exit,
      }),
    ).rejects.toThrow("exit");

    expect(errors).toEqual([t("hook.unsupportedShell")]);
    expect(exits).toEqual([1]);
  });

  it("注入读写与日志：不碰 console 与真实 rc 文件", async () => {
    const files = new Map<string, string>();
    const lines: string[] = [];

    await installHook({
      env: { SHELL: "/bin/bash" },
      home: "/fake/home",
      readFile: async (path) => {
        const content = files.get(path);
        if (content === undefined) {
          throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        }
        return content;
      },
      writeFile: async (path, content) => {
        files.set(path, content);
      },
      log: (line) => lines.push(line),
    });

    const rcFile = "/fake/home/.bashrc";
    expect([...files.keys()]).toEqual([rcFile]);
    expect(files.get(rcFile)).toContain(MARKER_START);
    expect(files.get(rcFile)).toContain(MARKER_END);
    expect(lines).toHaveLength(3);
    expect(console.log).not.toHaveBeenCalled();
  });

  it("zsh 用 command_not_found_handler 并写入 .zshrc", async () => {
    process.env.SHELL = "/usr/bin/zsh";
    rcFile = join(home, ".zshrc");
    await installHook();
    const content = await read();
    expect(content).toContain("command_not_found_handler() {");
    expect(content).toContain('ai --tui --new -- "$@"');
  });
});

describe("uninstallHook", () => {
  it("移除钩子块并保留其余内容", async () => {
    await fs.writeFile(rcFile, "export FOO=1\n", "utf-8");
    await installHook();
    await uninstallHook();
    const content = await read();
    expect(content).not.toContain(MARKER_START);
    expect(content).not.toContain("ai --tui");
    expect(content).toContain("export FOO=1");
  });

  it("未安装时不动文件", async () => {
    const original = "export FOO=1\n";
    await fs.writeFile(rcFile, original, "utf-8");
    await uninstallHook();
    expect(await read()).toBe(original);
  });

  it("rc 文件不存在时不报错", async () => {
    await expect(uninstallHook()).resolves.toBeUndefined();
  });

  it("rc 读不出来（不是「不存在」）：如实失败，不说「没装过」", async () => {
    await fs.writeFile(rcFile, "export FOO=1\n", "utf-8");
    await fs.chmod(rcFile, 0o200);

    await expect(uninstallHook()).rejects.toThrow(/EACCES/);

    expect(console.log).not.toHaveBeenCalled();
    await fs.chmod(rcFile, 0o600);
    expect(await read()).toBe("export FOO=1\n");
  });
});
