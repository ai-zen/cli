import { join } from "node:path";

import { getLocale } from "./i18n/index.js";
import {
  addressLabel,
  connect as connectToHost,
  ensureHost,
  hostFilePath,
  isLoopbackHost,
  parseAddress,
  readHostFile,
  readLocalToken,
  readSettings,
  redactToken,
  SessionMirror,
  sessionIdOf,
  settingsPath,
  settingsToTarget,
  webSocketUrl,
  writeSettings,
  type ClientOptions,
  type ConnectionSettings,
  type EnsureHostResult,
  type HostClient,
  type HostEvent,
  type HostLaunchStage,
  type HostTarget,
  type Unsubscribe,
} from "./server-client/index.js";
import type { CliEnv } from "./env.js";
import type { HostConnection } from "./session/types.js";
import { AGENTS_HOST_RANGE } from "./version.js";

export function connectionFile(env: CliEnv): string {
  return settingsPath(env.aiZenDir, "cli");
}

export function launchLogFile(env: CliEnv): string {
  return join(env.aiZenDir, "logs", "cli", "launch.log");
}

export async function readConnectPlan(env: CliEnv): Promise<ConnectionSettings | null> {
  if (env.serverUrl !== undefined) {
    return withExplicitToken({ mode: "remote", url: env.serverUrl }, env);
  }
  const stored = await readSettings(connectionFile(env));
  return stored ? withExplicitToken(stored, env) : null;
}

export function withExplicitToken(settings: ConnectionSettings, env: CliEnv): ConnectionSettings {
  if (settings.mode !== "remote" || !env.serverToken) return settings;
  return { ...settings, token: env.serverToken };
}

export async function saveConnectPlan(env: CliEnv, settings: ConnectionSettings): Promise<void> {
  await writeSettings(connectionFile(env), settings);
}

export function bindConnection(client: HostClient, language: string | undefined): HostConnection {
  const mirrors = new Map<string, SessionMirror>();
  const handlers = new Set<{
    onEvent: (event: HostEvent) => void;
    onError?: (error: unknown) => void;
  }>();
  let stop: Unsubscribe | null = null;

  const dispatch = (event: HostEvent): void => {
    const sessionId = sessionIdOf(event);
    if (sessionId !== null) mirrors.get(sessionId)?.apply(event);
    for (const handler of [...handlers]) handler.onEvent(event);
  };

  const ensureSubscribed = (): void => {
    if (stop !== null) return;
    stop = client.subscribe(dispatch, (error) => {
      for (const handler of [...handlers]) handler.onError?.(error);
    });
  };

  const openMirror = async (sessionId: string): Promise<SessionMirror> => {
    const opened = await client.api.session.open.query({ sessionId });
    const existing = mirrors.get(sessionId);
    if (existing) {
      existing.applyOpen(opened);
      return existing;
    }
    const mirror = new SessionMirror(opened.session);
    mirrors.set(sessionId, mirror);
    mirror.applyOpen(opened);
    ensureSubscribed();
    return mirror;
  };

  return {
    api: client.api,
    language,
    subscribe(onEvent, onError) {
      const handler = { onEvent, ...(onError === undefined ? {} : { onError }) };
      handlers.add(handler);
      ensureSubscribed();
      return () => {
        handlers.delete(handler);
        if (handlers.size === 0 && mirrors.size === 0 && stop !== null) {
          stop();
          stop = null;
        }
      };
    },
    reconnect: () => client.reconnect(),
    close: () => client.close(),
    open: openMirror,
    resync: openMirror,
    closeMirror(sessionId) {
      mirrors.delete(sessionId);
      if (handlers.size === 0 && mirrors.size === 0 && stop !== null) {
        stop();
        stop = null;
      }
    },
  };
}

export interface ConnectHostOptions {
  env: CliEnv;
  settings: ConnectionSettings;
  ensure?: typeof ensureHost;
  onStage?: (stage: HostLaunchStage) => void;
  signal?: AbortSignal;
}

export type ConnectedHost = Omit<EnsureHostResult, "client"> & { client: HostConnection };

export async function connectHost(options: ConnectHostOptions): Promise<ConnectedHost> {
  const ensure = options.ensure ?? ensureHost;
  const result = await ensure({
    dataRoot: options.env.aiZenDir,
    launchLog: launchLogFile(options.env),
    settings: withExplicitToken(options.settings, options.env),
    language: getLocale(),
    versionRange: AGENTS_HOST_RANGE,
    ...(options.onStage === undefined ? {} : { onStage: options.onStage }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  return { ...result, client: bindConnection(result.client, getLocale()) };
}

export type ProbeResult = { ok: true } | { ok: false; message: string };

export async function probeConnection(options: ConnectHostOptions): Promise<ProbeResult> {
  let connected: ConnectedHost | null = null;
  try {
    connected = await connectHost(options);
    return { ok: true };
  } catch (error) {
    const settings = withExplicitToken(options.settings, options.env);
    return { ok: false, message: redactToken(messageOf(error), settings) };
  } finally {
    if (connected) void connected.client.close();
  }
}

export type HostStatus =
  | {
      running: true;
      endpoint: string;
      host: { version: string };
    }
  | { running: false; reason: string };

export interface HostStatusOptions {
  connect?: (options: ClientOptions) => Promise<HostClient>;
}

export async function readHostStatus(
  env: CliEnv,
  options: HostStatusOptions = {},
): Promise<HostStatus> {
  const connect = options.connect ?? connectToHost;
  const settings = (await readConnectPlan(env)) ?? { mode: "local" as const };

  const ask = async (target: HostTarget, token: string): Promise<HostStatus> => {
    let client: HostClient | null = null;
    try {
      client = await connect({ url: webSocketUrl(target), token, language: getLocale() });
      return {
        running: true,
        endpoint: addressLabel(target),
        host: await client.api.host.version.query(),
      };
    } catch (error) {
      return { running: false, reason: redactToken(messageOf(error), settings) };
    } finally {
      if (client) void client.close();
    }
  };

  const { url, token } = settingsToTarget(settings);
  if (settings.mode === "remote" && url) {
    const target = parseAddress(url);
    return ask(target, await tokenFor(target, token, env));
  }

  const facts = await readHostFile(env.aiZenDir);
  if (!facts) return { running: false, reason: `没有发现文件：${hostFilePath(env.aiZenDir)}` };
  const target: HostTarget = { host: facts.host, port: facts.port };
  return ask(target, (await readLocalToken(env.aiZenDir)) ?? "");
}

async function tokenFor(
  target: HostTarget,
  fromSettings: string | undefined,
  env: CliEnv,
): Promise<string> {
  if (fromSettings) return fromSettings;
  if (!isLoopbackHost(target.host)) return "";
  return (await readLocalToken(env.aiZenDir)) ?? "";
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
