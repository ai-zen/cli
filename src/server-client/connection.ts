import { pathsFor, resolveDataRoot } from "@ai-zen/agents-sdk/host";
import type { HostPaths } from "@ai-zen/agents-sdk/host";
import {
  handoffController,
  guardController,
  mcpController,
  upgradesController,
} from "@ai-zen/agents-sdk";
import type { Controller } from "@ai-zen/agents-sdk";
import { connectHostApi, ensureHost, localToken } from "@ai-zen/agents-sdk/server-client";
import type { HostApiOf, HostConnection, HostLaunchStage } from "@ai-zen/agents-sdk/server-client";

import { isLoopbackHost, normalizeAddress, remoteTokenReason } from "../server-address.js";
import { AGENTS_HOST_RANGE } from "../version.js";

// 必须写成字面量元组：普通数组会把 HostApiOf 推成 T[]，「我认哪几张」在类型上就丢了
const HOST_ROUTES = [
  handoffController,
  guardController,
  mcpController,
  upgradesController,
] as const satisfies readonly Controller[];

export interface HostHandles {
  readonly mode: "local" | "remote";
  readonly launcher: boolean | undefined;
  readonly api: HostApiOf<typeof HOST_ROUTES>;
  readonly url: string;
  readonly version: string;
  readonly paths: HostPaths;
  readonly modules: readonly string[];
  readonly procedures: readonly string[];
  readonly connection: HostConnection;
  close(): Promise<void>;
}

export interface OpenHostOptions {
  readonly dataRoot?: string;
  readonly url?: string;
  readonly onStage?: (stage: HostLaunchStage) => void;
  readonly signal?: AbortSignal;
  readonly entry?: string;
  readonly range?: string;
  readonly token?: string;
  readonly goneAfterMs?: number;
  readonly now?: () => number;
}

export async function openHost(options: OpenHostOptions = {}): Promise<HostHandles> {
  const paths = pathsFor(options.dataRoot ?? resolveDataRoot());
  if (options.url !== undefined) return await openRemote(options, paths);

  const entry = options.entry;
  const range = options.range ?? AGENTS_HOST_RANGE;
  const at = await ensureHost(paths, {
    ...(entry === undefined ? {} : { entry }),
    ...(range === "" ? {} : { range }),
    ...(options.onStage === undefined ? {} : { onStage: options.onStage }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  // unref：否则 ChildProcess 句柄会替不归本进程管的宿主撑住事件循环，命令行退不掉
  at.spawned?.unref();
  const token = options.token ?? localToken(paths.tokenFile);
  if (token === "") {
    throw new Error(
      `连不上宿主：数据根「${paths.dataRoot}」下没有那一串令牌（${paths.tokenFile}）。` +
        `本机实例启动时会写它；文件不在，多半是这台机器上还没有谁起过宿主。`,
    );
  }
  return await dial(
    at.info.url,
    token,
    paths,
    at.info.version,
    "local",
    options.onStage,
    options.now,
    options.goneAfterMs,
  );
}

async function openRemote(options: OpenHostOptions, paths: HostPaths): Promise<HostHandles> {
  const url = normalizeAddress(options.url ?? "");
  const token = options.token ?? (isLoopbackHost(url) ? localToken(paths.tokenFile) : "");
  if (token === "") throw new Error(remoteTokenReason(url, paths.tokenFile));
  const connected = await connectHostApi(
    url,
    {
      token,
      now: options.now,
      ...(options.goneAfterMs === undefined ? {} : { goneAfterMs: options.goneAfterMs }),
    },
    HOST_ROUTES,
  );
  const handshake = await handshakeOf(connected);
  options.onStage?.("connected");
  return handlesOf({
    connected,
    handshake,
    url,
    version: handshake.version,
    paths,
    mode: "remote",
  });
}

async function dial(
  url: string,
  token: string,
  paths: HostPaths,
  version: string,
  mode: "local" | "remote",
  onStage: ((stage: HostLaunchStage) => void) | undefined,
  now: (() => number) | undefined,
  goneAfterMs?: number,
): Promise<HostHandles> {
  const connected = await connectHostApi(
    url,
    { token, now, ...(goneAfterMs === undefined ? {} : { goneAfterMs }) },
    HOST_ROUTES,
  );
  const handshake = await handshakeOf(connected);
  onStage?.("connected");
  return handlesOf({ connected, handshake, url, version, paths, mode });
}

// 握手失败要把这条连接关掉，不然它连着一个没人拿到的地址
async function handshakeOf(connected: {
  api: HostHandles["api"];
  close(): Promise<void>;
}): Promise<{
  modules: readonly string[];
  procedures: readonly string[];
  version: string;
  launcher: boolean | undefined;
}> {
  try {
    const handshake = await connected.api["host.initialize"].query();
    return {
      modules: handshake.modules,
      procedures: handshake.procedures,
      version: handshake.version,
      launcher: handshake.launcher,
    };
  } catch (cause) {
    await connected.close().catch(() => {});
    throw cause;
  }
}

function handlesOf(input: {
  connected: {
    api: HostHandles["api"];
    url: string;
    connection: HostConnection;
    close(): Promise<void>;
  };
  handshake: {
    modules: readonly string[];
    procedures: readonly string[];
    version: string;
    launcher: boolean | undefined;
  };
  url: string;
  version: string;
  paths: HostPaths;
  mode: "local" | "remote";
}): HostHandles {
  return {
    mode: input.mode,
    api: input.connected.api,
    url: input.url,
    version: input.version,
    paths: input.paths,
    modules: input.handshake.modules,
    procedures: input.handshake.procedures,
    launcher: input.handshake.launcher,
    connection: input.connected.connection,
    close: () => input.connected.close(),
  };
}
