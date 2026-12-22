import { pathsFor, resolveDataRoot, translatorFor } from "@ai-zen/agents-sdk";
import type { HostRouter, Paths } from "@ai-zen/agents-sdk";
import { connectHost, ensureHost, localToken } from "@ai-zen/agents-sdk/server-client";
import type { HostLaunchStage } from "@ai-zen/agents-sdk/server-client";
import type { TRPCClient, TRPCWebSocketClient } from "@ai-zen/agents-sdk/server-client";

import { getLocale, t } from "../i18n/index.js";
import { isLoopbackHost, normalizeAddress, remoteTokenReason } from "../server-address.js";
import { AGENTS_HOST_RANGE } from "../version.js";

const GONE_AFTER_MS = 5_000;

export interface HostHandles {
  readonly mode: "local" | "remote";
  readonly launcher: boolean | undefined;
  readonly client: TRPCClient<HostRouter>;
  readonly url: string;
  readonly version: string;
  readonly paths: Paths;
  readonly modules: readonly string[];
  readonly procedures: readonly string[];
  // 断线判死/已关：这条连接不再作数
  readonly gone: boolean;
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
}

export async function openHost(options: OpenHostOptions = {}): Promise<HostHandles> {
  const paths = pathsFor(options.dataRoot ?? resolveDataRoot());
  if (options.url !== undefined) return await openRemote(options, paths);

  const entry = options.entry;
  const range = options.range ?? AGENTS_HOST_RANGE;
  const at = await ensureHost(paths, {
    t: translatorFor(getLocale()),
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
      t("connect.localTokenMissing", {
        dataRoot: paths.dataRoot,
        tokenFile: paths.tokenFile,
      }),
    );
  }
  return await dial(
    at.info.url,
    token,
    paths,
    at.info.version,
    "local",
    options.onStage,
    options.goneAfterMs,
  );
}

async function openRemote(options: OpenHostOptions, paths: Paths): Promise<HostHandles> {
  const url = normalizeAddress(options.url ?? "");
  const token = options.token ?? (isLoopbackHost(url) ? localToken(paths.tokenFile) : "");
  if (token === "") throw new Error(remoteTokenReason(url, paths.tokenFile));
  const connected = await connectedHostOf(url, token, options.goneAfterMs);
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
  paths: Paths,
  version: string,
  mode: "local" | "remote",
  onStage: ((stage: HostLaunchStage) => void) | undefined,
  goneAfterMs?: number,
): Promise<HostHandles> {
  const connected = await connectedHostOf(url, token, goneAfterMs);
  const handshake = await handshakeOf(connected);
  onStage?.("connected");
  return handlesOf({ connected, handshake, url, version, paths, mode });
}

interface Connected {
  readonly client: TRPCClient<HostRouter>;
  readonly gone: boolean;
  close(): Promise<void>;
}

// tRPC 自己一直重连；这边要的是旧的「断了 goneAfterMs 就判死」：到点把 socket 关掉，这条连接作废。
async function connectedHostOf(
  url: string,
  token: string,
  goneAfterMs: number = GONE_AFTER_MS,
): Promise<Connected> {
  const { client, socket } = await connectHost(url, { token, t: translatorFor(getLocale()) });
  let gone = false;
  const stopWatching = watchGone(socket, goneAfterMs, () => {
    gone = true;
  });
  return {
    client,
    get gone(): boolean {
      return gone;
    },
    close: async () => {
      gone = true;
      stopWatching();
      await socket.close();
    },
  };
}

function watchGone(
  socket: TRPCWebSocketClient,
  goneAfterMs: number,
  onGone: () => void,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dead = false;
  let stopped = false;
  const stop = (): void => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const watch = socket.connectionState.subscribe({
    next: (state) => {
      if (stopped) return;
      if (dead) {
        // tRPC 的 close() 不是终态：下一次调用会重新开一条，连着重连循环。判死之后谁把它接回来就再掐掉，
        // 那些调用当场以 TRPCClientError 收场，不再挂着等一台不会回来的宿主。
        if (state.state !== "idle") void socket.close();
        return;
      }
      if (state.state === "pending") {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        return;
      }
      timer ??= setTimeout(() => {
        timer = undefined;
        dead = true;
        onGone();
        void socket.close();
      }, goneAfterMs);
      timer.unref?.();
    },
  });
  return () => {
    stop();
    watch.unsubscribe();
  };
}

// 握手失败要把这条连接关掉，不然它连着一个没人拿到的地址
async function handshakeOf(connected: Connected): Promise<{
  modules: readonly string[];
  procedures: readonly string[];
  version: string;
  launcher: boolean | undefined;
}> {
  try {
    const handshake = await connected.client.host.initialize.query();
    return {
      modules: handshake.modules,
      procedures: handshake.procedures,
      version: handshake.versions.host,
      launcher: handshake.launcher,
    };
  } catch (cause) {
    await connected.close().catch(() => {});
    throw cause;
  }
}

function handlesOf(input: {
  connected: Connected;
  handshake: {
    modules: readonly string[];
    procedures: readonly string[];
    version: string;
    launcher: boolean | undefined;
  };
  url: string;
  version: string;
  paths: Paths;
  mode: "local" | "remote";
}): HostHandles {
  return {
    mode: input.mode,
    client: input.connected.client,
    url: input.url,
    version: input.version,
    paths: input.paths,
    modules: input.handshake.modules,
    procedures: input.handshake.procedures,
    launcher: input.handshake.launcher,
    get gone(): boolean {
      return input.connected.gone;
    },
    close: () => input.connected.close(),
  };
}
