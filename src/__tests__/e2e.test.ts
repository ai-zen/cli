/**
 * 端到端：真 `node dist/index.js`、真退出码、真 stdout / stderr、真宿主进程。
 *
 * 这一册验的是**装出来的那个产物**跑起来对不对：参数面那七个入口（`--help` / `--version` / `-p` /
 * `--save` / `--server-status` / `hook` / 进界面那一档）各自落在哪个退出码、哪个出口上。路由本身由
 * `src/app.test.ts` 用假件钉住（那一册不起进程、不抢终端），两层都要有：一层管「哪条路走对了」，
 * 这一层管「产物在真进程里跑得起来」。
 *
 * 跑的是 `dist/index.js`，所以 `npm run test:e2e` 会先 build；没 build 时最后那一条会说清楚。
 *
 * `-p` 那一趟真起宿主、真连、真发一次请求，模型换成本机的假端点（`@ai-zen/fake-llm` 的
 * `startFakeLlm`），于是答复与用量都确定，断言能写等号，也不联网。宿主是命令行自己拉起来的 detached
 * 进程，所以收摊要按数据根把还活着的宿主杀掉（`pgrep -f --ai-zen-dir <这一份>`）—— 不杀的话它是常驻
 * 进程，vitest 会跟着它挂着不退。
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathsFor } from "@ai-zen/agents-sdk/host";

import { startFakeLlm } from "@ai-zen/fake-llm";
import type { FakeLlm } from "@ai-zen/fake-llm";
import { afterEach, describe, expect, it } from "vitest";

import { benchClock } from "../test-support/clock.js";
import { writeSettingsFile } from "../test-support/settings.js";

/** 这一册测的是产物，不是源码 */
const CLI = join(process.cwd(), "dist", "index.js");
/**
 * 宿主真正的入口：包自己的 `exports` 的 `.` 就指 `dist/cli.js`，所以解析它、不拼路径。
 *
 * 只有 `--server-status` 那一条要自己起宿主（它要的是一台“已经跑着”的宿主），其余都让 `ai` 自己拉起
 * —— 那是它们要验的事。
 */
const HOST_CLI = createRequire(import.meta.url).resolve("@ai-zen/agents-host");
/** 包自己的版本号：`--version` 那一行必须等于它（`rolldown.config.mjs` 在构建时定死） */
const VERSION = (
  JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf-8")) as {
    version: string;
  }
).version;
/** 假端点的固定答复：断言 stdout 用等号，不用「非空」 */
const REPLY = "假答复：这一句来自假端点";

interface CliResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

/**
 * 跑一次产物。
 *
 * `stdin` 一律喂进去再关：这一册的每一条都是「管道里没有东西」或「喂一份正文」，终端那两条走的是
 * `--tui` 与「无参数」—— 而子进程的 stdin 永远不是 TTY（它是一条管道），所以「不带参数 + 空管道」正好
 * 是「纯 stdio 既没有参数也没有管道输入」那一格。
 */
function runCli(
  args: readonly string[],
  options: { stdin?: string; env?: Record<string, string> } = {},
): Promise<CliResult> {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, ...options.env },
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

/** 一摊：临时根、数据根、假端点（不连宿主那一类用例没有假端点） */
interface Bench {
  readonly root: string;
  readonly dataRoot: string;
  readonly fake: FakeLlm | null;
}

const benches: Bench[] = [];

afterEach(async () => {
  for (const bench of benches.splice(0).reverse()) await dispose(bench);
});

/**
 * 开一摊：一份能跑起一轮的配置 + 一台假端点。
 *
 * 配置写在起宿主之前：`runOnce` 要按 `defaultAgent` 读那条定义、按三级解析挑一台模型，两样缺一样就
 * 跑不起来。`autoTitle` 关掉：起名那一趟会再向模型要一句，而剧本是按次数发的。
 */
async function makeBench(): Promise<Bench> {
  const root = await mkdtemp(join(tmpdir(), "ai-zen-cli-e2e-"));
  const dataRoot = join(root, "data");
  // 这一代的东西在 `<数据根>/v2/` 下（`pathsFor` 是唯一出处），那一层要先建出来
  await mkdir(dirname(pathsFor(dataRoot).configFile), { recursive: true });

  const fake = await startFakeLlm({
    port: 0,
    verify: false,
    script: [{ role: "assistant", content: REPLY, usage: { inputTokens: 3, outputTokens: 2 } }],
  });
  await writeFile(
    pathsFor(dataRoot).configFile,
    JSON.stringify(
      {
        // 数据根里那一份 config.json：这一代写下的每一份都带 "version": 2（app/generation.ts）
        version: 2,
        endpoints: [{ id: "fake", name: "假端点", apiKey: "fake-key", baseUrl: fake.baseUrl }],
        models: [{ id: "fake-model", name: "假模型", endpointId: "fake", modelName: "fake-model" }],
      },
      null,
      2,
    ),
  );
  // 偏好那一半在 settings.json（`TRD.md` §18.3）：写在 config.json 里宿主已经不读了
  await writeSettingsFile(pathsFor(dataRoot).settingsFile, {
    defaultModel: "fake-model",
    defaultAgent: "default",
    autoTitle: false,
  });

  const bench: Bench = { root, dataRoot, fake };
  benches.push(bench);
  return bench;
}

/**
 * 自己把一台宿主拉起来，等到它写出发现文件才返回。
 *
 * `--port 0` 向系统要一个空闲端口：端口不是这一册该决定的事，而写死 8790 会和开发者机器上已经跑着的
 * 那一台撞上（那样看着像代码坏了，其实只是端口被占）。
 */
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

/** 一个不连宿主的临时数据根（用法那一类用例用它：不碰真实主目录，也没有谁要拉起来） */
async function makeScratchDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ai-zen-cli-e2e-scratch-"));
  benches.push({ root, dataRoot: root, fake: null });
  return root;
}

/** 收一摊：杀这一份数据根上的宿主 → 关假端点 → 删临时目录 */
async function dispose(bench: Bench): Promise<void> {
  await stopHostsAt(bench.dataRoot);
  await bench.fake?.close();
  await rm(bench.root, { recursive: true, force: true });
}

/** 这一份数据根上还活着的宿主 pid：认 `--ai-zen-dir <这一份>` 那一格，别的数据根不算 */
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
    // `pgrep` 一条都没找到时以 1 退出：那正是「一台都没有」
    return [];
  }
}

/**
 * 等到这一份数据根上没有宿主了。
 *
 * 不是「看一眼空了就走」：拉起那一趟不归本进程管，`ensureHost` 也许刚把子进程放出来。所以「看见空的」
 * 要连着看见几次才算数，中途又冒出来一台就再杀一次 —— 重新发现一次只拉一回，这个环一定会停。
 */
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
        } catch {
          // 已经退了
        }
      }
    }
    await benchClock.wait(40);
  }
  throw new Error(`这一份数据根上还有宿主没收掉：「${dataRoot}」（等了 ${timeoutMs}ms）`);
}

describe("E2E: 用法与版本", () => {
  it("--help：退出码 0，第一行是那一句标题，参数面里有 -p / --print，stderr 干净", async () => {
    const scratch = await makeScratchDir();
    // 语言钉成 zh：没有 preferences.json 时帮助那一册按 LANG 认语言，不锁的话同一份断言在开发者
    // 机器上红、在别处绿（或反过来）
    const run = await runCli(["--help"], {
      env: { AI_ZEN_DIR: scratch, LANG: "zh_CN.UTF-8", LC_ALL: "zh_CN.UTF-8" },
    });

    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe("");
    // 第一行是那一句标题，下面接着中文那一册的用法（`--help` 先认语言，再打印）
    expect(run.stdout.split("\n")[0]).toBe(`ai — AI-Zen CLI v${VERSION}`);
    expect(run.stdout).toContain("用法");
    // 提醒词那几档（一次性提问、存档、宿主状态、钩子）都得列出来：帮助是这一版唯一的说明处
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
});

describe("E2E: 一次性那一档（-p / --save / 纯 stdio 的错法）", () => {
  it("-p：真起宿主、真发一次请求，answer 逐字写到 stdout、退出码 0", async () => {
    const bench = await makeBench();
    const run = await runCli(["-p", "你好，宿主"], { env: { AI_ZEN_DIR: bench.dataRoot } });

    expect(run.exitCode).toBe(0);
    // 正文原样，只多末尾那一个换行：不吞、不加前缀、不加颜色
    expect(run.stdout).toBe(`${REPLY}\n`);
    expect(run.stderr).toBe("");
  }, 60_000);

  it("--save：把这一趟写成一段真会话，新会话的 id 打到 stderr、正文仍只走 stdout", async () => {
    const bench = await makeBench();
    const run = await runCli(["--save", "留一份"], { env: { AI_ZEN_DIR: bench.dataRoot } });

    expect(run.exitCode).toBe(0);
    expect(run.stdout).toBe(`${REPLY}\n`);
    // id 由宿主分配，客户端只负责把它写出来：诊断流上有它，管道那一侧看不见
    expect(run.stderr).toMatch(/Saved session: \S+/);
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
    // 语言钉成中文：`reason` 那一格走词典、按环境识别（`LANG` / `LC_ALL`）。改的是这一趟 spawn 的
    // 入参，不是进程级状态 —— 子进程里那一份语言谁也带不走，没有要还原的东西
    const run = await runCli(["--server-status"], {
      env: { AI_ZEN_DIR: scratch, LANG: "zh_CN.UTF-8", LC_ALL: "zh_CN.UTF-8" },
    });

    expect(run.exitCode).toBe(1);
    expect(run.stderr).toBe("");
    const status = JSON.parse(run.stdout) as { running: boolean; reason?: string };
    expect(status.running).toBe(false);
    // 词条那一句（键即中文原文）
    expect(status.reason).toContain("没有发现文件");
    // 判据：这一档不拉起宿主 —— 拉起一定会写发现文件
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
    expect(run.stderr).toContain("--tui requires an interactive terminal");
  });
});

// 没 build 就明确说一句，而不是让每条用例各自失败（`npm run test:e2e` 会先 build）
it("构建产物存在（这一册测的是 dist/index.js）", () => {
  expect(existsSync(CLI)).toBe(true);
});
