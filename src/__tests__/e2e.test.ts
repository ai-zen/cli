import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathsFor } from "@ai-zen/agents-sdk";

import { startFakeLlm } from "@ai-zen/fake-llm";
import type { FakeLlm } from "@ai-zen/fake-llm";
import { afterEach, describe, expect, it } from "vitest";

import { benchClock } from "../test-support/clock.js";
import { seedEntities } from "../test-support/entities.js";
import { writeSettingsFile } from "../test-support/settings.js";

const CLI = join(process.cwd(), "dist", "index.js");
const HOST_CLI = createRequire(import.meta.url).resolve("@ai-zen/agents-host");
const VERSION = (
  JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf-8")) as {
    version: string;
  }
).version;
const REPLY = "假答复：这一句来自假端点";

interface CliResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

function runCli(
  args: readonly string[],
  options: { stdin?: string; env?: Record<string, string>; script?: string } = {},
): Promise<CliResult> {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, [options.script ?? CLI, ...args], {
      // 系统语言钉成中文：stdio 那一档也会按它定语言，断言里的中文才是确定的
      env: { ...process.env, LANG: "zh_CN.UTF-8", LC_ALL: "", LC_MESSAGES: "", ...options.env },
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf-8")));
    proc.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf-8")));
    proc.stdin.end(options.stdin ?? "");

    proc.on("close", (code) => resolve({ stdout, stderr, exitCode: code ?? -1 }));
    proc.on("error", () => resolve({ stdout, stderr, exitCode: -1 }));
  });
}

interface Bench {
  readonly root: string;
  readonly dataRoot: string;
  readonly fake: FakeLlm | null;
}

const benches: Bench[] = [];

afterEach(async () => {
  for (const bench of benches.splice(0).reverse()) await dispose(bench);
});

async function makeBench(): Promise<Bench> {
  const root = await mkdtemp(join(tmpdir(), "ai-zen-cli-e2e-"));
  const dataRoot = join(root, "data");
  await mkdir(pathsFor(dataRoot).generationDir, { recursive: true });

  const fake = await startFakeLlm({
    port: 0,
    verify: false,
    script: [{ role: "assistant", content: REPLY, usage: { inputTokens: 3, outputTokens: 2 } }],
  });
  seedEntities(pathsFor(dataRoot).databaseFile, {
    endpoints: [{ id: "fake", name: "假端点", api_key: "fake-key", base_url: fake.baseUrl }],
    models: [{ id: "fake-model", name: "假模型", endpoint_id: "fake", model_name: "fake-model" }],
  });
  await writeSettingsFile(pathsFor(dataRoot).settingsFile, {
    default_model: "fake-model",
    default_agent: "default",
    auto_title: false,
  });

  const bench: Bench = { root, dataRoot, fake };
  benches.push(bench);
  return bench;
}

async function startHost(dataRoot: string): Promise<void> {
  spawn(process.execPath, [HOST_CLI, "serve", "--ai-zen-dir", dataRoot, "--port", "0"], {
    stdio: "ignore",
  });

  const hostFile = pathsFor(dataRoot).hostFile;
  const deadline = benchClock.now() + 15_000;
  while (benchClock.now() < deadline) {
    if (existsSync(hostFile)) return;
    await benchClock.wait(50);
  }
  throw new Error(`宿主 15 秒内没写出发现文件：「${hostFile}」`);
}

async function makeScratchDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ai-zen-cli-e2e-scratch-"));
  benches.push({ root, dataRoot: root, fake: null });
  return root;
}

async function dispose(bench: Bench): Promise<void> {
  await stopHostsAt(bench.dataRoot);
  await bench.fake?.close();
  await rm(bench.root, { recursive: true, force: true });
}

function hostPids(dataRoot: string): number[] {
  try {
    const out = execFileSync("pgrep", ["-f", "--", `--ai-zen-dir ${dataRoot}`], {
      encoding: "utf8",
    });
    return out
      .split("\n")
      .map((line) => Number(line.trim()))
      .filter((pid) => Number.isInteger(pid) && pid > 0);
  } catch {
    return [];
  }
}

async function stopHostsAt(dataRoot: string, timeoutMs = 15_000): Promise<void> {
  const deadline = benchClock.now() + timeoutMs;
  let quiet = 0;
  while (benchClock.now() < deadline) {
    const pids = hostPids(dataRoot);
    if (pids.length === 0) {
      quiet += 1;
      if (quiet >= 4) return;
    } else {
      quiet = 0;
      for (const pid of pids) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
    }
    await benchClock.wait(40);
  }
  throw new Error(`这一份数据根上还有宿主没收掉：「${dataRoot}」（等了 ${timeoutMs}ms）`);
}

describe("E2E: 用法与版本", () => {
  it("--help：退出码 0，第一行是那一句标题，参数面里有 -p / --print，stderr 干净", async () => {
    const scratch = await makeScratchDir();
    const run = await runCli(["--help"], {
      env: { AI_ZEN_DIR: scratch, LANG: "zh_CN.UTF-8", LC_ALL: "zh_CN.UTF-8" },
    });

    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe("");
    expect(run.stdout.split("\n")[0]).toBe(`ai — AI-Zen CLI v${VERSION}`);
    expect(run.stdout).toContain("用法");
    expect(run.stdout).toContain("-p");
    expect(run.stdout).toContain("--print");
    expect(run.stdout).toContain("--save");
    expect(run.stdout).toContain("--server-status");
  });

  it("--version：退出码 0，一行一个版本号（等于包自己那一格）", async () => {
    const scratch = await makeScratchDir();
    const run = await runCli(["--version"], { env: { AI_ZEN_DIR: scratch } });

    expect(run.exitCode).toBe(0);
    expect(run.stdout).toBe(`${VERSION}\n`);
    expect(run.stderr).toBe("");
  });

  it("经符号链接启动（全局安装的 ai / npx、node_modules/.bin）：照样执行", async () => {
    const scratch = await makeScratchDir();
    const link = join(scratch, "ai");
    await symlink(CLI, link);
    const run = await runCli(["--version"], { script: link, env: { AI_ZEN_DIR: scratch } });

    expect(run.exitCode).toBe(0);
    expect(run.stdout).toBe(`${VERSION}\n`);
    expect(run.stderr).toBe("");
  });
});

describe("E2E: 一次性那一档（-p / --save / 纯 stdio 的错法）", () => {
  it("-p：真起宿主、真发一次请求，answer 逐字写到 stdout、退出码 0", async () => {
    const bench = await makeBench();
    const run = await runCli(["-p", "你好，宿主"], { env: { AI_ZEN_DIR: bench.dataRoot } });

    expect(run.exitCode).toBe(0);
    expect(run.stdout).toBe(`${REPLY}\n`);
    expect(run.stderr).toBe("");
  }, 60_000);

  it("--save：把这一趟写成一段真会话，新会话的 id 打到 stderr、正文仍只走 stdout", async () => {
    const bench = await makeBench();
    const run = await runCli(["--save", "留一份"], { env: { AI_ZEN_DIR: bench.dataRoot } });

    expect(run.exitCode).toBe(0);
    expect(run.stdout).toBe(`${REPLY}\n`);
    expect(run.stderr).toMatch(/已创建会话：\S+/);
  }, 60_000);

  it("不带参数 + 空管道：既没有参数也没有管道输入 → 退出码 2，stdout 空", async () => {
    const scratch = await makeScratchDir();
    const run = await runCli([], { env: { AI_ZEN_DIR: scratch } });

    expect(run.exitCode).toBe(2);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("没有输入");
  });
});

describe("E2E: --server-status（只打印状态，不拉起宿主）", () => {
  it("宿主真在跑：打印它的地址与版本、退出码 0（令牌从同一个数据根的 v2/run/token 出来）", async () => {
    const bench = await makeBench();
    await startHost(bench.dataRoot);

    const run = await runCli(["--server-status"], { env: { AI_ZEN_DIR: bench.dataRoot } });

    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe("");
    const status = JSON.parse(run.stdout) as {
      running: boolean;
      endpoint?: string;
      host?: { version: string };
    };
    expect(status.running).toBe(true);
    expect(status.endpoint).toMatch(/^ws:\/\//);
    expect(typeof status.host?.version).toBe("string");
  }, 60_000);

  it("这台机器上没有宿主：JSON 说不在跑、退出码 1，也没有谁被拉起来", async () => {
    const scratch = await makeScratchDir();
    const run = await runCli(["--server-status"], {
      env: { AI_ZEN_DIR: scratch, LANG: "zh_CN.UTF-8", LC_ALL: "zh_CN.UTF-8" },
    });

    expect(run.exitCode).toBe(1);
    expect(run.stderr).toBe("");
    const status = JSON.parse(run.stdout) as { running: boolean; reason?: string };
    expect(status.running).toBe(false);
    expect(status.reason).toContain("未找到宿主发现文件");
    expect(existsSync(pathsFor(scratch).hostFile)).toBe(false);
  });
});

describe("E2E: hook 与进界面那一档", () => {
  it("hook 不带子动作：打印用法、退出码 0，stderr 干净", async () => {
    const scratch = await makeScratchDir();
    const run = await runCli(["hook"], { env: { AI_ZEN_DIR: scratch } });

    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("ai hook install|uninstall");
    expect(run.stderr).toBe("");
  });

  it("--tui 而终端不是 TTY：退出码 2，绝不降级成管道那一档", async () => {
    const scratch = await makeScratchDir();
    const run = await runCli(["--tui", "gti"], { env: { AI_ZEN_DIR: scratch } });

    expect(run.exitCode).toBe(2);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("--tui 需要交互式终端");
  });
});

it("构建产物存在（这一册测的是 dist/index.js）", () => {
  expect(existsSync(CLI)).toBe(true);
});
