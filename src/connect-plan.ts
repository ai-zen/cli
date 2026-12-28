import { join } from "node:path";

import { pathsFor } from "@ai-zen/agents-sdk";

import type { CliEnv } from "./env.js";
import { patchMemoryFile, readMemoryFile } from "./local-memory.js";
import { normalizeAddress } from "./server-address.js";

export type ConnectPlan =
  | { readonly mode: "local" }
  | { readonly mode: "remote"; readonly url: string; readonly token?: string };

export type StoredConnection =
  | { readonly mode: "local" }
  | {
      readonly mode: "remote";
      readonly url: string;
      readonly rememberToken: boolean;
      readonly token?: string;
    };

export function connectionFile(env: CliEnv): string {
  return join(pathsFor(env.aiZenDir).generationDir, "cli", "connection.json");
}

export async function readConnection(
  env: CliEnv,
  warn: (line: string) => void,
): Promise<StoredConnection | null> {
  const path = connectionFile(env);
  const read = await readMemoryFile(path, warn);
  if (read.kind !== "value") return null;
  const unusable = (why: string): null => {
    warn(`无法读取 ${path}：${why}（将按未连接过继续，文件保持不变）`);
    return null;
  };
  const mode = read.entries["mode"];
  if (mode !== "local" && mode !== "remote") return unusable("mode 字段只能为 local 或 remote");
  if (mode === "local") return { mode: "local" };

  const url = textOf(read.entries["url"]);
  if (url === undefined) return unusable("选择了远端但未记录地址");
  let normalized: string;
  try {
    normalized = normalizeAddress(url);
  } catch {
    return unusable(`记录的地址不是有效的宿主地址：${url}`);
  }
  const token = textOf(read.entries["token"]);
  const rememberToken = read.entries["rememberToken"] === "yes";
  return {
    mode: "remote",
    url: normalized,
    rememberToken,
    ...(rememberToken && token !== undefined ? { token } : {}),
  };
}

// 「不记令牌」要把文件里记着的那串删掉，不能只把 rememberToken 改成 no（明文还躺在文件里）
export async function saveConnection(
  env: CliEnv,
  plan: ConnectPlan,
  rememberToken: boolean,
  warn: (line: string) => void,
): Promise<void> {
  const patch: Record<string, string | undefined> =
    plan.mode === "local"
      ? { mode: "local", url: undefined, rememberToken: undefined, token: undefined }
      : {
          mode: "remote",
          url: plan.url,
          rememberToken: rememberToken ? "yes" : "no",
          token: rememberToken ? plan.token : undefined,
        };
  await patchMemoryFile(
    connectionFile(env),
    patch,
    warn,
    plan.mode === "remote"
      ? "下次连接该宿主时需要重新输入地址与令牌"
      : "下次进入时需要重新选择要连接的宿主",
  );
}

function planFromAddress(
  serverUrl: string | undefined,
  serverToken: string | undefined,
  warn: (line: string) => void,
): ConnectPlan | null {
  if (serverUrl === undefined) return null;
  try {
    return {
      mode: "remote",
      url: normalizeAddress(serverUrl),
      ...(serverToken === undefined ? {} : { token: serverToken }),
    };
  } catch (error) {
    warn(`给定的宿主地址不可用：${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

function planFromEnv(env: CliEnv, warn: (line: string) => void): ConnectPlan | null {
  return planFromAddress(env.serverUrl, env.serverToken, warn);
}

export async function resolveConnectPlan(
  env: CliEnv,
  warn: (line: string) => void,
): Promise<ConnectPlan> {
  const explicit = planFromEnv(env, warn);
  if (explicit !== null) return explicit;
  const stored = await readConnection(env, warn);
  if (stored === null || stored.mode === "local") return { mode: "local" };
  return {
    mode: "remote",
    url: stored.url,
    ...(stored.token === undefined ? {} : { token: stored.token }),
  };
}

function textOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text === "" ? undefined : text;
}
