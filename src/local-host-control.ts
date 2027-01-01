import {
  isProcessAlive,
  pathsFor,
  readHostFile,
  readVersionPin,
  writeVersionPin,
} from "@ai-zen/agents-sdk";

import { cliEnv, type CliEnv } from "./env.js";
import { t } from "./i18n/index.js";
import { readDistTags, runNpm as defaultRunNpm, type RunNpm } from "./npm.js";
import { compareVersions, pickNewest } from "./version-compare.js";

const HOST_PACKAGE = "@ai-zen/agents-host";

export interface LocalHostFacts {
  readonly pid: number | null;
  readonly running: boolean;
  readonly version: string | null;
}

export type LocalHostStop =
  | { readonly kind: "stopped"; readonly pid: number }
  | { readonly kind: "not-running" }
  | { readonly kind: "failed"; readonly why: string };

// 本机那一台宿主在不在、是哪一号、报的是哪个版本：只看发现文件，不问它本人
export function localHostFacts(env: CliEnv = cliEnv()): LocalHostFacts {
  const info = readHostFile(pathsFor(env.aiZenDir).hostFile);
  if (info === undefined) return { pid: null, running: false, version: null };
  return { pid: info.pid, running: isProcessAlive(info.pid), version: info.version };
}

// 连不上它的时候也要能把它关掉：按发现文件里的 pid 结束那个进程，等它真的没了再回话
export async function stopLocalHostProcess(
  options: { timeoutMs?: number; pollMs?: number } = {},
  env: CliEnv = cliEnv(),
): Promise<LocalHostStop> {
  const info = readHostFile(pathsFor(env.aiZenDir).hostFile);
  if (info === undefined) return { kind: "not-running" };
  if (!isProcessAlive(info.pid)) return { kind: "not-running" };
  try {
    process.kill(info.pid, "SIGTERM");
  } catch (error) {
    return { kind: "failed", why: error instanceof Error ? error.message : String(error) };
  }
  const deadline = Date.now() + (options.timeoutMs ?? 3_000);
  const pollMs = options.pollMs ?? 50;
  while (Date.now() < deadline) {
    if (!isProcessAlive(info.pid)) return { kind: "stopped", pid: info.pid };
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  try {
    process.kill(info.pid, "SIGKILL");
  } catch (error) {
    return { kind: "failed", why: error instanceof Error ? error.message : String(error) };
  }
  return { kind: "stopped", pid: info.pid };
}

// 记着「下次启动该用哪个版本」的那一格（升级中途被关掉的宿主就靠它换版本）
export function pinnedLocalHostVersion(env: CliEnv = cliEnv()): string | null {
  return readVersionPin(pathsFor(env.aiZenDir).versionPinFile)?.version ?? null;
}

function pinLocalHostVersion(version: string, env: CliEnv): void {
  writeVersionPin(pathsFor(env.aiZenDir).versionPinFile, {
    version,
    requestedAt: new Date().toISOString(),
  });
}

// 升级前两件事固定连在一起：记下下次启动的版本，再停旧进程（停不掉按 failed 交回）
export async function pinAndStopLocalHost(
  version: string,
  env: CliEnv = cliEnv(),
): Promise<LocalHostStop> {
  pinLocalHostVersion(version, env);
  return await stopLocalHostProcess({}, env);
}

export type LocalHostUpgrade = { readonly version: string } | { readonly reason: string };

export type HostUpdate =
  | { readonly kind: "failed"; readonly reason: string }
  | { readonly kind: "newest"; readonly current: string }
  | { readonly kind: "available"; readonly current: string; readonly target: string };

export type HostCurrentVersion = string | { readonly failed: string };

export async function resolveHostUpdate(
  runNpm: RunNpm,
  current: () => HostCurrentVersion | Promise<HostCurrentVersion>,
): Promise<HostUpdate> {
  const tags = await readDistTags(runNpm, HOST_PACKAGE);
  const target = tags === undefined ? undefined : pickNewest(Object.values(tags));
  if (target === undefined) {
    return { kind: "failed", reason: t("cmd.upgrade.tagsFailed", { pkg: HOST_PACKAGE }) };
  }
  const resolved = await current();
  if (typeof resolved !== "string") return { kind: "failed", reason: resolved.failed };
  const order = compareVersions(target, resolved);
  if (order !== null && order <= 0) return { kind: "newest", current: resolved };
  return { kind: "available", current: resolved, target };
}

// 诊断屏里的「升级宿主」：查最新 tag、记下 startup 版本、停掉旧进程（回连时 ensureHost 按 pin 起新版）
export async function upgradeLocalHost(
  env: CliEnv = cliEnv(),
  runNpm: RunNpm = defaultRunNpm,
): Promise<LocalHostUpgrade> {
  const update = await resolveHostUpdate(
    runNpm,
    () =>
      localHostFacts(env).version ?? pinnedLocalHostVersion(env) ?? t("diagnose.versionUnknown"),
  );
  if (update.kind === "failed") return { reason: update.reason };
  if (update.kind === "newest") {
    return { reason: t("cmd.upgrade.newest", { version: update.current }) };
  }

  const stopped = await pinAndStopLocalHost(update.target, env);
  if (stopped.kind === "failed") {
    return { reason: t("cmd.upgrade.stopFailed", { version: update.target, error: stopped.why }) };
  }
  return { version: update.target };
}
