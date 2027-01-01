import { join } from "node:path";

import { pathsFor } from "@ai-zen/agents-sdk";

import type { CliEnv } from "./env.js";
import { t } from "./i18n/index.js";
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
    warn(t("connect.readUnusable", { path, why }));
    return null;
  };
  const mode = read.entries["mode"];
  if (mode !== "local" && mode !== "remote") return unusable(t("connect.badMode"));
  if (mode === "local") return { mode: "local" };

  const url = textOf(read.entries["url"]);
  if (url === undefined) return unusable(t("connect.missingUrl"));
  let normalized: string;
  try {
    normalized = normalizeAddress(url);
  } catch {
    return unusable(t("connect.badUrl", { url }));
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
    plan.mode === "remote" ? t("connect.forgetCredentials") : t("connect.forgetHost"),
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
    warn(
      t("connect.addressUnusable", {
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return null;
  }
}

export async function resolveConnectPlan(
  env: CliEnv,
  warn: (line: string) => void,
): Promise<ConnectPlan> {
  const explicit = planFromAddress(env.serverUrl, env.serverToken, warn);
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
