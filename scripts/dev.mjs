#!/usr/bin/env node
/**
 * `pnpm dev` —— 构建宿主与 CLI，然后用这一版代码跑 CLI。
 *
 * 数据根上已经有宿主在跑，就问一句：连接现有宿主（Enter）/ 以本次构建重启（r）/ 退出（q）。
 * 没有就直接启动一台。退出时宿主保留，下一次运行时直接连接。
 *
 * 参数全部原样转给 CLI（`pnpm dev -- --resume`）。数据根取 `AI_ZEN_DIR`，缺省 `~/.ai-zen`。
 */

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const CLI_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const AGENTS_ROOT = resolve(CLI_ROOT, "../agents");
const HOST_ENTRY = join(AGENTS_ROOT, "packages/host/dist/cli.js");
const CLI_ENTRY = join(CLI_ROOT, "dist/index.js");
const DATA_ROOT = resolve(process.env.AI_ZEN_DIR ?? join(homedir(), ".ai-zen"));

const READY_TIMEOUT_MS = 20_000;
const STOP_GRACE_MS = 5_000;

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function runningHost() {
  const path = join(DATA_ROOT, "run/host.json");
  if (!existsSync(path)) return undefined;
  try {
    const found = JSON.parse(readFileSync(path, "utf8"));
    if (typeof found?.pid !== "number") return undefined;
    process.kill(found.pid, 0);
    return found;
  } catch {
    return undefined;
  }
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

/** 起一台宿主，等它写出发现文件；返回那个子进程 */
async function startHost() {
  const child = spawn(process.execPath, [HOST_ENTRY, "serve", "--ai-zen-dir", DATA_ROOT], {
    stdio: "inherit",
    env: { ...process.env, AI_ZEN_DIR: DATA_ROOT },
  });

  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) fail(`本地宿主启动后立即退出（退出码 ${child.exitCode}）`);
    // 只认这次起的那个 pid：发现文件里可能还是上一把留下的
    if (runningHost()?.pid === child.pid) return child;
    await sleep(100);
  }
  child.kill("SIGKILL");
  fail(`本地宿主在 ${READY_TIMEOUT_MS / 1000} 秒内未就绪`);
}

/** 已经有宿主在跑就问一句：连接现有宿主 / 以本次构建重启 / 退出 */
async function chooseHost(existing) {
  if (existing === undefined) return await startHost();

  process.stdout.write(
    `本地宿主已在运行：${existing.host}:${existing.port}（pid ${existing.pid}）\n`,
  );
  // 没有人能回答时不替人停进程：连接现有宿主
  if (!process.stdin.isTTY) return undefined;

  const answer = await ask("  连接现有宿主（Enter）/ 以本次构建重启（r）/ 退出（q）：");
  if (/^q/i.test(answer)) process.exit(0);
  if (!/^r/i.test(answer)) return undefined;

  await stopHost();
  return await startHost();
}

try {
  await build();
  if (!existsSync(HOST_ENTRY)) fail(`找不到宿主入口：${HOST_ENTRY}`);
  if (!existsSync(CLI_ENTRY)) fail(`找不到 CLI 入口：${CLI_ENTRY}`);

  const host = await chooseHost(runningHost());

  const cli = spawn(process.execPath, [CLI_ENTRY, ...process.argv.slice(2)], {
    stdio: "inherit",
    env: { ...process.env, AI_ZEN_DIR: DATA_ROOT },
  });

  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(0));
  // 宿主没了不等于该退：CLI 会落在连接屏，由人决定再起一台还是退出
  host?.once("exit", (code) => process.stdout.write(`本地宿主已退出（退出码 ${code}）\n`));
  cli.once("exit", (code) => process.exit(code ?? 0));
} catch (error) {
  fail(String(error?.message ?? error));
}
