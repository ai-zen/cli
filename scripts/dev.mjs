#!/usr/bin/env node
/**
 * `pnpm dev` —— 构建宿主与 CLI，然后用这一版代码跑 CLI。
 *
 * 宿主：数据根上已经有一台在跑就连它，没有就起一台。退出时它留着，下一次直接连。
 * 参数全部原样转给 CLI（`pnpm dev -- --resume`）。数据根取 `AI_ZEN_DIR`，缺省 `~/.ai-zen`。
 */

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CLI_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const AGENTS_ROOT = resolve(CLI_ROOT, "../agents");
const HOST_ENTRY = join(AGENTS_ROOT, "packages/host/dist/cli.js");
const CLI_ENTRY = join(CLI_ROOT, "dist/index.js");
const DATA_ROOT = resolve(process.env.AI_ZEN_DIR ?? join(homedir(), ".ai-zen"));

const READY_TIMEOUT_MS = 20_000;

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

function run(command, args) {
  return new Promise((done, failWith) => {
    const child = spawn(command, args, { stdio: "inherit" });
    child.once("error", failWith);
    child.once("exit", (code, signal) =>
      code === 0 ? done() : failWith(new Error(`${command} 退出：${signal ?? `code ${code}`}`)),
    );
  });
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function build() {
  // 宿主运行时读各包自己的 dist，所以按拓扑序连依赖一起建；client 不在那条链上，单列一步。
  await run("pnpm", ["--dir", AGENTS_ROOT, "-r", "--filter", "@ai-zen/agents-host...", "build"]);
  await run("pnpm", ["--dir", AGENTS_ROOT, "--filter", "@ai-zen/agents-client", "build"]);
  await run("pnpm", ["--dir", CLI_ROOT, "run", "build"]);
}

/** 起一台宿主，等它写出发现文件；返回那个子进程 */
async function startHost() {
  const child = spawn(process.execPath, [HOST_ENTRY, "serve", "--ai-zen-dir", DATA_ROOT], {
    stdio: "inherit",
    env: { ...process.env, AI_ZEN_DIR: DATA_ROOT },
  });

  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) fail(`宿主起完就退了（code ${child.exitCode}）`);
    // 只认这次起的那个 pid：发现文件里可能还是上一把留下的
    const found = runningHost();
    if (found?.pid === child.pid) return child;
    await sleep(100);
  }
  child.kill("SIGKILL");
  fail(`宿主 ${READY_TIMEOUT_MS}ms 内没就绪`);
}

try {
  await build();
  if (!existsSync(HOST_ENTRY)) fail(`缺少 ${HOST_ENTRY}`);
  if (!existsSync(CLI_ENTRY)) fail(`缺少 ${CLI_ENTRY}`);

  const existing = runningHost();
  let host;
  if (existing === undefined) host = await startHost();
  else process.stdout.write(`host ${existing.host}:${existing.port} (pid ${existing.pid})\n`);

  const cli = spawn(process.execPath, [CLI_ENTRY, ...process.argv.slice(2)], {
    stdio: "inherit",
    env: { ...process.env, AI_ZEN_DIR: DATA_ROOT },
  });

  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => process.exit(0));
  }
  // 宿主没了不等于该退：CLI 会落在连接屏，由人决定再起一台还是退出
  host?.once("exit", (code) => process.stdout.write(`host exited (${code})\n`));
  cli.once("exit", (code) => process.exit(code ?? 0));
} catch (error) {
  fail(String(error?.message ?? error));
}
