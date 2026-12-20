#!/usr/bin/env node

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
  await run("pnpm", ["--dir", AGENTS_ROOT, "-r", "--filter", "@ai-zen/agents-host...", "build"]);
  await run("pnpm", ["--dir", CLI_ROOT, "run", "build"]);
}

async function stopHost() {
  const running = runningHost();
  if (running === undefined) return;
  process.kill(running.pid, "SIGTERM");
  for (let waited = 0; waited < STOP_GRACE_MS && runningHost() !== undefined; waited += 100)
    await sleep(100);
  if (runningHost() !== undefined) fail(`无法停止本地宿主（pid ${running.pid}）`);
}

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
  const found = runningHost();
  if (found === undefined) {
    fail(`本地宿主报已就绪，但发现文件里那一台已经不在了（看 ${appLog()}）`);
  }
}

function appLog() {
  return join(DATA_ROOT, "v2", "logs", "app.log");
}

async function chooseHost(existing) {
  if (existing === undefined) {
    await startHost();
    return;
  }

  process.stdout.write(`本地宿主已在运行：${existing.url}（pid ${existing.pid}）\n`);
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
