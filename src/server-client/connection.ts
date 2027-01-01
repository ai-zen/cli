import { pathsFor, resolveDataRoot, translatorFor } from "@ai-zen/agents-sdk";
import type { HostRouter, Paths } from "@ai-zen/agents-sdk";
import {
  connectHost,
  ensureHost,
  isProcessAlive,
  localHostOf,
  localToken,
  readHostFile,
} from "@ai-zen/agents-sdk/server-client";
import type { HostLaunchStage } from "@ai-zen/agents-sdk/server-client";
import type { TRPCClient, TRPCWebSocketClient } from "@ai-zen/agents-sdk/server-client";

import { failureLogText } from "../failure.js";
import { getLocale, t } from "../i18n/index.js";
import { isLoopbackHost, normalizeAddress, remoteTokenReason } from "../server-address.js";
import { AGENTS_HOST_RANGE } from "../version.js";

const GONE_AFTER_MS = 15_000;
const HOST_FILE_POLL_MS = 2_000;

export type HostLostReason = "gone" | "changed";

export interface HostWatchOptions {
  readonly pollMs?: number;
  readonly isAlive?: (pid: number) => boolean;
}

export interface HostHandles {
  readonly mode: "local" | "remote";
  readonly launcher: boolean | undefined;
  readonly client: TRPCClient<HostRouter>;
  readonly url: string;
  readonly version: string;
  readonly paths: Paths;
  readonly modules: readonly string[];
  // 宿主的自述没拿到（版本不在兼容范围、字段缺失都算）：连接照样能用，只是这份自述是空的
  readonly handshakeError?: string;
  // 断线判死/已关：这条连接不再作数
  readonly gone: boolean;
  // 本地宿主进程没了或发现文件换了地址/pid：交给上层重新 ensureHost 并重连。远端模式不提供。
  readonly watchLost?: (
    listener: (reason: HostLostReason) => void,
    options?: HostWatchOptions,
  ) => () => void;
  close(): Promise<void>;
}

export interface OpenHostOptions {
  readonly dataRoot?: string;
  readonly url?: string;
  readonly onStage?: (stage: HostLaunchStage) => void;
  readonly signal?: AbortSignal;
  readonly entry?: string;
  readonly token?: string;
  /** 测试 seam：断线判死的等待时长；生产不传，用默认 GONE_AFTER_MS。 */
  readonly goneAfterMs?: number;
}

export async function openHost(options: OpenHostOptions = {}): Promise<HostHandles> {
  const paths = pathsFor(options.dataRoot ?? resolveDataRoot());
  if (options.url !== undefined) return await openRemote(options, paths);

  const entry = options.entry;
  const at = await ensureHost(paths, {
    t: translatorFor(getLocale()),
    ...(entry === undefined ? {} : { entry }),
    ...(AGENTS_HOST_RANGE === "" ? {} : { range: AGENTS_HOST_RANGE }),
    ...(options.onStage === undefined ? {} : { onStage: options.onStage }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  // unref：否则 ChildProcess 句柄会替不归本进程管的宿主撑住事件循环，命令行退不掉
  at.spawned?.unref();
  const found = localHostOf(paths);
  const token = options.token ?? (found.ok ? found.token : "");
  if (token === "") {
    throw new Error(
      t("connect.localTokenMissing", {
        dataRoot: paths.dataRoot,
        tokenFile: paths.tokenFile,
      }),
    );
  }
  return await connectHostHandles({
    url: at.info.url,
    token,
    paths,
    version: at.info.version,
    mode: "local",
    ...baseConnectOptions(options),
  });
}

async function openRemote(options: OpenHostOptions, paths: Paths): Promise<HostHandles> {
  const url = normalizeAddress(options.url ?? "");
  const token = options.token ?? (isLoopbackHost(url) ? localToken(paths.tokenFile) : "");
  if (token === "") throw new Error(remoteTokenReason(url, paths.tokenFile));
  return await connectHostHandles({
    url,
    token,
    paths,
    mode: "remote",
    ...baseConnectOptions(options),
  });
}

interface ConnectInput {
  readonly url: string;
  readonly token: string;
  readonly paths: Paths;
  readonly mode: "local" | "remote";
  // 不给就用握手报的版本；本机那条路手里有发现文件刚读到的版本
  readonly version?: string;
  readonly onStage?: (stage: HostLaunchStage) => void;
  readonly goneAfterMs?: number;
}

function baseConnectOptions(
  options: OpenHostOptions,
): Pick<ConnectInput, "onStage" | "goneAfterMs"> {
  return {
    ...(options.onStage === undefined ? {} : { onStage: options.onStage }),
    ...(options.goneAfterMs === undefined ? {} : { goneAfterMs: options.goneAfterMs }),
  };
}

async function connectHostHandles(input: ConnectInput): Promise<HostHandles> {
  const connected = await connectedHostOf(input.url, input.token, input.goneAfterMs);
  const handshake = await handshakeOf(connected);
  input.onStage?.("connected");
  return handlesOf({
    connected,
    handshake,
    url: input.url,
    version: input.version ?? handshake.version,
    paths: input.paths,
    mode: input.mode,
  });
}

interface Handshake {
  readonly modules: readonly string[];
  readonly procedures: readonly string[];
  readonly version: string;
  readonly launcher: boolean | undefined;
  readonly error?: string;
}

interface Connected {
  readonly client: TRPCClient<HostRouter>;
  readonly gone: boolean;
  close(): Promise<void>;
  watchLoss(listener: () => void): () => void;
}

// tRPC 自己一直重连；这边要的是：连着 goneAfterMs 都没回来就判死——关掉 socket，挂着的调用当场收场。
// 判死不是永久的：之后宿主回来（socket 又能 pending）就活过来，否则宿主只是卡了几秒时整条连接白白作废。
async function connectedHostOf(
  url: string,
  token: string,
  goneAfterMs: number = GONE_AFTER_MS,
): Promise<Connected> {
  const { client, socket } = await connectHost(url, { token, t: translatorFor(getLocale()) });
  let gone = false;
  const lossListeners = new Set<() => void>();
  const stopWatching = watchGone(socket, goneAfterMs, (value) => {
    gone = value;
    if (!value) return;
    for (const listener of [...lossListeners]) listener();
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
    watchLoss: (listener) => {
      if (gone) {
        listener();
        return () => {};
      }
      lossListeners.add(listener);
      return () => {
        lossListeners.delete(listener);
      };
    },
  };
}

export function watchGone(
  socket: Pick<TRPCWebSocketClient, "connectionState" | "close">,
  goneAfterMs: number,
  onGone: (gone: boolean) => void,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let gone = false;
  let stopped = false;
  const clearTimer = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const watch = socket.connectionState.subscribe({
    next: (state) => {
      if (stopped) return;
      if (state.state === "pending") {
        clearTimer();
        if (gone) {
          gone = false;
          onGone(false);
        }
        return;
      }
      // idle 是「没人要、没在连」（自己关掉 socket 之后停在这里），不算断了。
      if (state.state === "idle") return;
      timer ??= setTimeout(() => {
        timer = undefined;
        gone = true;
        onGone(true);
        void socket.close();
      }, goneAfterMs);
      timer.unref?.();
    },
  });
  return () => {
    stopped = true;
    clearTimer();
    watch.unsubscribe();
  };
}

// 握手答不上来不算连不上：连接照用，那份自述（模块、过程、版本）留空，界面自己说清楚
export async function handshakeOf(connected: Connected): Promise<Handshake> {
  try {
    const handshake = await connected.client.host.initialize.query();
    return {
      modules: handshake.modules,
      procedures: handshake.procedures,
      version: handshake.versions.host,
      launcher: handshake.launcher,
    };
  } catch (cause) {
    return {
      modules: [],
      procedures: [],
      version: "unknown",
      launcher: undefined,
      error: cause instanceof Error ? cause.message : String(cause),
    };
  }
}

interface HandlesInput {
  readonly connected: Connected;
  readonly handshake: Handshake;
  readonly url: string;
  readonly version: string;
  readonly paths: Paths;
  readonly mode: "local" | "remote";
}

function handlesOf(input: HandlesInput): HostHandles {
  const watchLost =
    input.mode === "local"
      ? (listener: (reason: HostLostReason) => void, options?: HostWatchOptions): (() => void) => {
          let stopped = false;
          let fired = false;
          const fire = (reason: HostLostReason): void => {
            if (stopped || fired) return;
            fired = true;
            listener(reason);
          };
          const offGone = input.connected.watchLoss(() => fire("gone"));
          const offFile = watchLocalHostFile(input.paths, input.url, fire, options);
          return () => {
            stopped = true;
            offGone();
            offFile();
          };
        }
      : undefined;
  return {
    mode: input.mode,
    client: input.connected.client,
    url: input.url,
    version: input.version,
    paths: input.paths,
    modules: input.handshake.modules,
    launcher: input.handshake.launcher,
    ...(input.handshake.error === undefined ? {} : { handshakeError: input.handshake.error }),
    get gone(): boolean {
      return input.connected.gone;
    },
    ...(watchLost === undefined ? {} : { watchLost }),
    close: () => input.connected.close(),
  };
}

// 本地宿主换了地址或换了 pid（被重启），或者发现文件里的 pid 已经没了：只报一次，交给上层重连。
export function watchLocalHostFile(
  paths: Paths,
  url: string,
  onLost: (reason: HostLostReason) => void,
  options: HostWatchOptions = {},
): () => void {
  const pollMs = options.pollMs ?? HOST_FILE_POLL_MS;
  const isAlive = options.isAlive ?? isProcessAlive;
  const read = () => {
    try {
      const info = readHostFile(paths.hostFile);
      readProblem = null;
      return info;
    } catch (error) {
      const text = failureLogText(error);
      if (text !== readProblem) {
        readProblem = text;
        console.error(t("host.discoveryReadFailed", { hostFile: paths.hostFile, error: text }));
      }
      return undefined;
    }
  };
  let readProblem: string | null = null;
  const baseline = read();
  let stopped = false;
  let fired = false;
  const check = (): void => {
    if (stopped || fired) return;
    const info = read();
    if (info === undefined) return;
    if (info.url !== url || (baseline !== undefined && info.pid !== baseline.pid)) {
      fired = true;
      onLost("changed");
      return;
    }
    if (!isAlive(info.pid)) {
      fired = true;
      onLost("gone");
    }
  };
  const timer = setInterval(check, pollMs);
  timer.unref?.();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
