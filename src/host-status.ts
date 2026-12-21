import { pathsFor } from "@ai-zen/agents-sdk";
import {
  connectHostApi,
  localToken,
  readHostFile,
  type ConnectedHostApi,
} from "@ai-zen/agents-sdk/server-client";

import type { CliEnv } from "./env.js";
import { t } from "./i18n/index.js";
import { isLoopbackHost, remoteTokenReason } from "./server-address.js";

export type HostStatus =
  | {
      readonly running: true;
      readonly endpoint: string;
      readonly host: { readonly version: string; readonly sdk: string; readonly core: string };
    }
  | { readonly running: false; readonly reason: string };

export async function readHostStatus(env: CliEnv): Promise<HostStatus> {
  const paths = pathsFor(env.aiZenDir);
  const url = env.serverUrl ?? readHostFile(paths.hostFile)?.url;
  if (url === undefined) {
    return {
      running: false,
      reason: t("未找到宿主发现文件：{hostFile}", { hostFile: paths.hostFile }),
    };
  }

  let token = env.serverToken;
  if (token === undefined) {
    if (!isLoopbackHost(url)) {
      return { running: false, reason: remoteTokenReason(url, paths.tokenFile) };
    }
    const local = localToken(paths.tokenFile);
    if (local === "") {
      return {
        running: false,
        reason: t("无法读取本机令牌：{tokenFile}（该数据根下尚未写入令牌）", {
          tokenFile: paths.tokenFile,
        }),
      };
    }
    token = local;
  }

  let connected: ConnectedHostApi;
  try {
    connected = await connectHostApi(url, { token });
  } catch (error) {
    return { running: false, reason: sentenceOf(error) };
  }
  try {
    const handshake = await connected.api["host.initialize"].query();
    return {
      running: true,
      endpoint: url,
      host: {
        version: handshake.versions.host,
        sdk: handshake.versions.sdk,
        core: handshake.versions.core,
      },
    };
  } catch (error) {
    return { running: false, reason: sentenceOf(error) };
  } finally {
    await connected.close();
  }
}

export type HostReturn =
  | { readonly kind: "returned"; readonly version: string }
  | { readonly kind: "wrong-version"; readonly version: string }
  | { readonly kind: "never-returned"; readonly waitedMs: number };

const HOST_RETURN_TIMEOUT_MS = 180_000;
const HOST_RETURN_POLL_MS = 500;

interface HostReturnOptions {
  readonly timeoutMs?: number;
  readonly pollMs?: number;
}

export async function waitForHostReturn(
  env: CliEnv,
  target: string,
  options: HostReturnOptions = {},
): Promise<HostReturn> {
  const timeoutMs = options.timeoutMs ?? HOST_RETURN_TIMEOUT_MS;
  const pollMs = options.pollMs ?? HOST_RETURN_POLL_MS;
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  let sawDown = false;
  for (;;) {
    const status = await readHostStatus(env);
    if (status.running) {
      if (status.host.version === target) return { kind: "returned", version: status.host.version };
      if (sawDown) return { kind: "wrong-version", version: status.host.version };
    } else {
      sawDown = true;
    }
    const now = Date.now();
    if (now >= deadline) return { kind: "never-returned", waitedMs: now - startedAt };
    await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, deadline - now)));
  }
}

function sentenceOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
