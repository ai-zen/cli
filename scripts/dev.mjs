#!/usr/bin/env node
/**
 * `pnpm dev` —— 构建宿主与 CLI，然后用这一版代码跑 CLI。
 *
 * 数据根上已经有宿主在跑，就问一句：连接现有宿主（Enter）/ 以本次构建重启（r）/ 退出（q）。
 * 没有就直接启动一台。退出时宿主保留，下一次运行时直接连接。
 *
 * 起宿主时给 `--port 0`（系统挑一个空闲端口）：写死 8790 会撞上这台机器上别处已经跑着的那一台，而
 * 「已经有一台在服务」是按 pid 判的（发现文件里那个 pid 还活着），不按端口，所以让系统分配端口不会让
 * 同一个数据根上出现两台；宿主写进发现文件的 `url` 本来就是实际那一条，CLI 从它读地址。
 *
 * 参数全部原样转给 CLI（`pnpm dev -- --resume`）。数据根取 `AI_ZEN_DIR`，缺省 `~/.ai-zen`。
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const CLI_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const AGENTS_ROOT = resolve(CLI_ROOT, "../agents");
const HOST_ENTRY = join(AGENTS_ROOT, "packages/host/dist/cli.js");
const CLI_ENTRY = join(CLI_ROOT, "dist/index.js");
const DATA_ROOT = resolve(process.env.AI_ZEN_DIR ?? join(homedir(), ".ai-zen"));

const STOP_GRACE_MS = 5_000;

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

/** 发现文件的位置与读法：由 SDK 给，`build()` 之后才装得上（那个脚本自己就是构建入口） */
let discovery;

function runningHost() {
  const found = discovery.readHostFile(discovery.hostFile);
  return found !== undefined && discovery.isProcessAlive(found.pid) ? found : undefined;
}

async function ask(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

function run(command, args) {
  return new Promise((done, failWith) => {
    const child = spawn(command, args, { stdio: "inherit" });
    child.once("error", failWith);
    child.once("exit", (code, signal) =>
      code === 0
        ? done()
        : failWith(new Error(`${command} 执行失败：${signal ?? `退出码 ${code}`}`)),
    );
  });
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function build() {
  // 宿主运行时读各包自己的 dist，所以按拓扑序连依赖一起建（`@ai-zen/agents-host...` 那一条把 core 与 sdk
  // 一起带上）。客户端那一侧没有单独的包：它要的 `server-client` 就在 sdk 里（`TRD.md` §10），不另建一步。
  await run("pnpm", ["--dir", AGENTS_ROOT, "-r", "--filter", "@ai-zen/agents-host...", "build"]);
  await run("pnpm", ["--dir", CLI_ROOT, "run", "build"]);
}

/**
 * 停掉数据根上那台宿主：发 `SIGTERM`，等它自己收尾（`TRD.md` §12：收尾与信号归宿主，客户端不替它拆库）。
 *
 * 为什么不是一个 `stop` 子命令：宿主那四个子命令里没有 `stop`，而「关掉宿主」这件事在协议上是
 * `host.shutdown` 那条过程（客户端那侧的 `/shutdown` 走它）。这里要停的是一台**没有客户端连着**的宿主，
 * 所以用信号 —— 与人在终端里按 Ctrl-C 是同一条路，宿主那侧同一套收尾。
 */
async function stopHost() {
  const running = runningHost();
  if (running === undefined) return;
  process.kill(running.pid, "SIGTERM");
  for (let waited = 0; waited < STOP_GRACE_MS && runningHost() !== undefined; waited += 100)
    await sleep(100);
  if (runningHost() !== undefined) fail(`无法停止本地宿主（pid ${running.pid}）`);
}

/**
 * 起一台宿主：交给 `serve` 那一支，它退 0 就说明 App 已经在跑、发现文件也写好了。
 *
 * `serve` 不是宿主本体：它拉起 App（`app` 那一支，detached 的后台服务，自成一个进程组）之后自己就退场，
 * 发现文件里的 pid 是那一台 App，不是这个子进程 —— 所以这里等的是 `serve` 的退出码，不是它的存活。
 */
async function startHost() {
  const code = await new Promise((done, failWith) => {
    const serve = spawn(
      process.execPath,
      [HOST_ENTRY, "serve", "--ai-zen-dir", DATA_ROOT, "--port", "0"],
      {
        stdio: "inherit",
        env: { ...process.env, AI_ZEN_DIR: DATA_ROOT },
      },
    );
    serve.once("error", failWith);
    serve.once("exit", (exitCode, signal) => done(signal === null ? exitCode : 1));
  });
  if (code !== 0) {
    fail(
      `本地宿主没起来：\`serve\` 的退出码 ${code}（App 自己那句错话在 stderr 上，日志在 ${appLog()}）`,
    );
  }
  // `serve` 退 0 时 App 已经写完发现文件；这里再读一次只是认一下那一台还在
  const found = runningHost();
  if (found === undefined) {
    fail(`本地宿主报已就绪，但发现文件里那一台已经不在了（看 ${appLog()}）`);
  }
}

/** App 自己那一份日志：`<数据根>/v2/logs/app.log`，这里的落点与宿主那一侧同一格 */
function appLog() {
  return join(DATA_ROOT, "v2", "logs", "app.log");
}

/** 已经有宿主在跑就问一句：连接现有宿主 / 以本次构建重启 / 退出 */
async function chooseHost(existing) {
  if (existing === undefined) {
    await startHost();
    return;
  }

  process.stdout.write(`本地宿主已在运行：${existing.url}（pid ${existing.pid}）\n`);
  // 没有人能回答时不替人停进程：连接现有宿主
  if (!process.stdin.isTTY) return;

  const answer = await ask("  连接现有宿主（Enter）/ 以本次构建重启（r）/ 退出（q）：");
  if (/^q/i.test(answer)) process.exit(0);
  if (!/^r/i.test(answer)) return;

  await stopHost();
  await startHost();
}

try {
  await build();
  if (!existsSync(HOST_ENTRY)) fail(`找不到宿主入口：${HOST_ENTRY}`);
  if (!existsSync(CLI_ENTRY)) fail(`找不到 CLI 入口：${CLI_ENTRY}`);

  // 发现文件在哪儿不在这里拼：它是数据根布局的一部分，宿主写它、CLI 读它用的都是 `pathsFor` 那一格，
  // 这里再拼一次 `v2` 就是给同一份布局留两处。读法与探活也取 SDK 那两个函数，不自己认发现文件那五格。
  // 两个子路径都指向 `dist/`，而这个脚本自己就是构建入口，所以 import 放在 `build()` 之后。
  const [{ pathsFor }, { isProcessAlive, readHostFile }] = await Promise.all([
    import("@ai-zen/agents-sdk/host"),
    import("@ai-zen/agents-sdk/server-client"),
  ]);
  discovery = { hostFile: pathsFor(DATA_ROOT).hostFile, isProcessAlive, readHostFile };

  await chooseHost(runningHost());

  const cli = spawn(process.execPath, [CLI_ENTRY, ...process.argv.slice(2)], {
    stdio: "inherit",
    env: { ...process.env, AI_ZEN_DIR: DATA_ROOT },
  });

  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(0));
  cli.once("exit", (code) => process.exit(code ?? 0));
} catch (error) {
  fail(String(error?.message ?? error));
}
