import type { ConnectPlan, StoredConnection } from "../connect-plan.js";
import { t } from "../i18n/index.js";
import { readConnection, resolveConnectPlan, saveConnection } from "../connect-plan.js";
import type { CliEnv } from "../env.js";
import { failureText } from "../failure.js";
import { openHost } from "../server-client/index.js";
import type { HostHandles, OpenHostOptions } from "../server-client/index.js";
import { hostEntry } from "../stdio.js";
import type { ConnectAttempt, ConnectScreenResult } from "./screens/connect.js";
import type { HostDownloadScreenResult, HostLaunchHooks } from "./screens/host-download.js";

export type { ConnectScreenResult, HostDownloadScreenResult };

type ShowConnectScreen = (input: {
  reason?: string;
  initial: StoredConnection | null;
  connect: (plan: ConnectPlan) => Promise<ConnectAttempt>;
}) => Promise<ConnectScreenResult>;

type ShowHostDownloadScreen = (input: {
  connect: (hooks: HostLaunchHooks) => Promise<string | null>;
}) => Promise<HostDownloadScreenResult>;

export interface ConnectionGateDeps {
  env: CliEnv;
  warn: (line: string) => void;
  showConnect: ShowConnectScreen;
  showHostDownload: ShowHostDownloadScreen;
  open?: (options: OpenHostOptions) => Promise<HostHandles>;
}

type ConnectionGateResult =
  | { readonly kind: "connected"; readonly host: HostHandles }
  | { readonly kind: "failed"; readonly reason: string }
  | { readonly kind: "exited" };

export async function settleConnection(deps: ConnectionGateDeps): Promise<ConnectionGateResult> {
  const open = deps.open ?? openHost;

  const attempt = async (plan: ConnectPlan): Promise<ConnectAttempt> => {
    if (plan.mode !== "local") return await connect(plan);
    let connected: HostHandles | null = null;
    const outcome = await deps.showHostDownload({
      connect: async (hooks) => {
        const attempted = await connect(plan, hooks);
        if (!attempted.ok) return attempted.reason;
        connected = attempted.host;
        return null;
      },
    });
    if (outcome.kind === "fallback") return { ok: false, reason: outcome.reason };
    if (connected === null) return { ok: false, reason: t("download.cancelled") };
    return { ok: true, host: connected };
  };

  const connect = async (
    plan: ConnectPlan,
    hooks: Partial<HostLaunchHooks> = {},
  ): Promise<ConnectAttempt> => {
    try {
      return { ok: true, host: await open(openOptionsOf(deps.env, plan, hooks)) };
    } catch (error) {
      return { ok: false, reason: failureText(error) };
    }
  };

  const plan = await resolveConnectPlan(deps.env, deps.warn);
  let reason: string | undefined;
  const first = await attempt(plan);
  if (first.ok) return { kind: "connected", host: first.host };
  reason = first.reason;

  const stored = await readConnection(deps.env, deps.warn);
  while (true) {
    const outcome = await deps.showConnect({
      ...(reason === undefined ? {} : { reason }),
      initial: stored,
      connect: (chosen) => connect(chosen),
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
