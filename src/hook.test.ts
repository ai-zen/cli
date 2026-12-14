/**
 * shell 钩子安装 / 卸载用例。
 *
 * 全部在临时 HOME 下进行：`detectShell()` 读 `SHELL`，rc 路径来自 `homedir()`，
 * 所以改这几个环境变量就能完全隔离，绝不触碰真实 `~/.bashrc`。
 *
 * `HOME` 与 `USERPROFILE` 两个都要设：`os.homedir()` 在 Windows 上取的是后者，只设 `HOME`
 * 时这些用例会在开发机的真实主目录下找不到刚写的文件（在 bash/zsh 里则完全没问题）。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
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
  // 安装过程会打印提示，测试里静音（同时避免污染 vitest 输出）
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
    // 钩子总是开一条新会话：不续接该目录的上一轮会话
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
    // 模拟上一个版本装下的钩子（MARKER 未变，函数体是旧写法）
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
    // 复现场景：正常装过一次（第一块 = 当前版本），其后又被老版本追加了一块。
    // 旧实现只看第一块 → 判定「已安装」→ 第二块永远清不掉。
    await installHook();
    const installed = await read();
    await fs.writeFile(
      rcFile,
      // 第二个块用当前标记但函数体是老版本（老版本与新版本共用同一对标记）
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
    // 只给写权限（0o200）：读必定 EACCES，而「写」本来是能成的 —— 于是这条用例能分辨
    // 「读失败就收手」与「读失败当空内容、然后写回去」两种行为（后者会把 FOO 抹掉）
    await fs.writeFile(rcFile, "export FOO=1\n", "utf-8");
    await fs.chmod(rcFile, 0o200);

    await expect(installHook()).rejects.toThrow(/EACCES/);

    await fs.chmod(rcFile, 0o600);
    expect(await read()).toBe("export FOO=1\n");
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

    // 「没有安装（文件不存在）」这个判断不成立：文件在，只是读不出来
    expect(console.log).not.toHaveBeenCalled();
    await fs.chmod(rcFile, 0o600);
    expect(await read()).toBe("export FOO=1\n");
  });
});
