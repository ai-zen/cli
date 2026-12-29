import type { ConnectPlan, StoredConnection } from "../connect-plan.js";
import { t } from "../i18n/index.js";
import { readConnection, resolveConnectPlan, saveConnection } from "../connect-plan.js";
import type { CliEnv } from "../env.js";
import { failureText } from "../failure.js";
import { openHost } from "../server-client/index.js";
import type { HostHandles, OpenHostOptions } from "../server-client/index.js";
import { hostEntry } from "../stdio.js";
import {
  localHostFacts,
  stopLocalHostProcess,
  upgradeLocalHost,
  type LocalHostUpgrade,
} from "../local-host-control.js";
import type { HostDiagnoseConnect } from "./screens/host-diagnose.js";
import type { LocalHostFacts, LocalHostStop } from "../local-host-control.js";
import type { ConnectAttempt, ConnectScreenResult } from "./screens/connect.js";
import type { HostDiagnoseResult } from "./screens/host-diagnose.js";
import type { HostDownloadScreenResult, HostLaunchHooks } from "./screens/host-download.js";

export type { ConnectScreenResult, HostDiagnoseResult, HostDownloadScreenResult };

type ShowConnectScreen = (input: {
  reason?: string;
  initial: StoredConnection | null;
  connect: (plan: ConnectPlan) => Promise<ConnectAttempt>;
}) => Promise<ConnectScreenResult>;

type ShowHostDownloadScreen = (input: {
  connect: (hooks: HostLaunchHooks) => Promise<string | null>;
}) => Promise<HostDownloadScreenResult>;

type ShowDiagnoseScreen = (input: {
  reason: string;
  facts: () => LocalHostFacts;
  connect: HostDiagnoseConnect;
  stop: () => Promise<LocalHostStop>;
  upgrade: () => Promise<LocalHostUpgrade>;
}) => Promise<HostDiagnoseResult>;

export interface ConnectionGateDeps {
  env: CliEnv;
  warn: (line: string) => void;
  showConnect: ShowConnectScreen;
  showHostDownload: ShowHostDownloadScreen;
  showDiagnose: ShowDiagnoseScreen;
  open?: (options: OpenHostOptions) => Promise<HostHandles>;
  upgrade?: () => Promise<LocalHostUpgrade>;
  // 刚关掉或换掉宿主：先摆连接屏并带上这句话，不自动去拉
  pending?: { readonly reason: string };
}

type ConnectionGateResult =
  { readonly kind: "connected"; readonly host: HostHandles } | { readonly kind: "exited" };

const RECONNECT_DELAYS_MS = [0, 500, 1_000, 2_000, 4_000] as const;

export interface ReconnectLocalDeps {
  readonly env: CliEnv;
  readonly host: HostHandles;
  readonly open?: (options: OpenHostOptions) => Promise<HostHandles>;
  readonly delaysMs?: readonly number[];
  readonly sleep?: (ms: number) => Promise<void>;
}

// 本地宿主被重启或换了地址：重新走 ensureHost，拿到新 url/token 再连。远端模式不适用。
export async function reconnectLocalHost(deps: ReconnectLocalDeps): Promise<HostHandles> {
  if (deps.host.mode !== "local") throw new Error(t("host.reconnect.localOnly"));
  const open = deps.open ?? openHost;
  const delays = deps.delaysMs ?? RECONNECT_DELAYS_MS;
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let last: unknown;
  for (let index = 0; index < delays.length; index += 1) {
    const delay = delays[index]!;
    if (delay > 0) await sleep(delay);
    try {
      return await open(openOptionsOf(deps.env, { mode: "local" }));
    } catch (cause) {
      last = cause;
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

export async function settleConnection(deps: ConnectionGateDeps): Promise<ConnectionGateResult> {
  const open = deps.open ?? openHost;

  const connectOnce = async (
    plan: ConnectPlan,
    hooks: Partial<HostLaunchHooks> = {},
  ): Promise<ConnectAttempt> => {
    try {
      const host = await open(openOptionsOf(deps.env, plan, hooks));
      if (plan.mode === "local" && host.handshakeError !== undefined) {
        await host.close().catch(() => {});
        return {
          ok: false,
          reason: t("connect.handshakeMismatch", { error: host.handshakeError }),
        };
      }
      return { ok: true, host };
    } catch (error) {
      return { ok: false, reason: failureText(error) };
    }
  };

  const attempt = async (plan: ConnectPlan): Promise<ConnectAttempt> => {
    if (plan.mode !== "local") return await connectOnce(plan);
    let connected: HostHandles | null = null;
    const outcome = await deps.showHostDownload({
      connect: async (hooks) => {
        const attempted = await connectOnce(plan, hooks);
        if (!attempted.ok) return attempted.reason;
        connected = attempted.host;
        return null;
      },
    });
    if (outcome.kind === "fallback") return { ok: false, reason: outcome.reason };
    if (connected === null) return { ok: false, reason: t("download.cancelled") };
    return { ok: true, host: connected };
  };

  const plan = await resolveConnectPlan(deps.env, deps.warn);
  let reason: string | undefined = deps.pending?.reason;
  let diagnose = false;
  if (deps.pending === undefined) {
    const first = await attempt(plan);
    if (first.ok) return { kind: "connected", host: first.host };
    reason = first.reason;
    diagnose = plan.mode === "local";
  }

  const stored = await readConnection(deps.env, deps.warn);
  while (true) {
    if (diagnose) {
      const outcome = await deps.showDiagnose({
        reason: reason ?? "",
        facts: localHostFacts,
        connect: (hooks) =>
          connectOnce({ mode: "local" }, hooks).then((attempted) =>
            attempted.ok ? attempted.host : attempted.reason,
          ),
        stop: stopLocalHostProcess,
        upgrade: deps.upgrade ?? (() => upgradeLocalHost()),
      });
      if (outcome.kind === "exit") return { kind: "exited" };
      if (outcome.kind === "connected") {
        await saveConnection(deps.env, { mode: "local" }, false, deps.warn);
        return { kind: "connected", host: outcome.host };
      }
      diagnose = false;
      continue;
    }

    const outcome = await deps.showConnect({
      ...(reason === undefined ? {} : { reason }),
      initial: stored,
      connect: (chosen) => connectOnce(chosen),
    });
    if (outcome.kind === "exit") return { kind: "exited" };
    if (outcome.kind === "connected") {
      await saveConnection(deps.env, outcome.plan, outcome.rememberToken === true, deps.warn);
      return { kind: "connected", host: outcome.host };
    }
    const attempted = await attempt(outcome.plan);
    if (attempted.ok) {
      await saveConnection(deps.env, { mode: "local" }, false, deps.warn);
      return { kind: "connected", host: attempted.host };
    }
    reason = attempted.reason;
    diagnose = outcome.plan.mode === "local";
  }
}

function openOptionsOf(
  env: CliEnv,
  plan: ConnectPlan,
  hooks: Partial<HostLaunchHooks> = {},
): OpenHostOptions {
  const entry = hostEntry();
  return {
    dataRoot: env.aiZenDir,
    ...(entry === undefined ? {} : { entry }),
    ...(plan.mode === "remote"
      ? {
          url: plan.url,
          ...(plan.token === undefined ? {} : { token: plan.token }),
        }
      : {}),
    ...(hooks.onStage === undefined ? {} : { onStage: hooks.onStage }),
    ...(hooks.signal === undefined ? {} : { signal: hooks.signal }),
  };
}
