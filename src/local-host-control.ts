import {
  isProcessAlive,
  pathsFor,
  readHostFile,
  readVersionPin,
  writeVersionPin,
} from "@ai-zen/agents-sdk";

import { cliEnv } from "./env.js";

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
export function localHostFacts(): LocalHostFacts {
  const info = readHostFile(pathsFor(cliEnv().aiZenDir).hostFile);
  if (info === undefined) return { pid: null, running: false, version: null };
  return { pid: info.pid, running: isProcessAlive(info.pid), version: info.version };
}

// 连不上它的时候也要能把它关掉：按发现文件里的 pid 结束那个进程，等它真的没了再回话
export async function stopLocalHostProcess(
  options: { timeoutMs?: number; pollMs?: number } = {},
): Promise<LocalHostStop> {
  const info = readHostFile(pathsFor(cliEnv().aiZenDir).hostFile);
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
  } catch {
    return { kind: "stopped", pid: info.pid };
  }
  return { kind: "stopped", pid: info.pid };
}

// 记着「下次启动该用哪个版本」的那一格（升级中途被关掉的宿主就靠它换版本）
export function pinnedLocalHostVersion(): string | null {
  return readVersionPin(pathsFor(cliEnv().aiZenDir).versionPinFile)?.version ?? null;
}

export function pinLocalHostVersion(version: string): void {
  writeVersionPin(pathsFor(cliEnv().aiZenDir).versionPinFile, {
    version,
    requestedAt: new Date().toISOString(),
  });
}
