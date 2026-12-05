import { probeConnection, saveConnectPlan } from "../connection.js";
import type { ConnectHostOptions, ProbeResult } from "../connection.js";
import type { ConnectionSettings } from "../server-client/index.js";
import type { CliEnv } from "../env.js";
import type { ConnectScreenResult } from "./screens/connect.js";
import type { HostDownloadScreenResult, HostLaunchHooks } from "./screens/host-download.js";

export type { ConnectScreenResult, HostDownloadScreenResult };

export type ShowConnectScreen = (input: {
  reason?: string;
  initial: ConnectionSettings | null;
  connect: (settings: ConnectionSettings) => Promise<string | null>;
}) => Promise<ConnectScreenResult>;

export type ShowHostDownloadScreen = (input: {
  connect: (hooks: HostLaunchHooks) => Promise<string | null>;
}) => Promise<HostDownloadScreenResult>;

export interface ConnectionGateDeps {
  initial: ConnectionSettings | null;
  env: CliEnv;
  showConnectScreen: ShowConnectScreen;
  showHostDownloadScreen: ShowHostDownloadScreen;
  probe?: (options: ConnectHostOptions) => Promise<ProbeResult>;
  save?: (env: CliEnv, settings: ConnectionSettings) => Promise<void>;
  openWith?: { reason: string };
}

export type ConnectionGateResult = { ok: true; settings: ConnectionSettings } | { ok: false };

type Attempted = { ok: true } | { ok: false; reason: string };

export async function settleConnection(deps: ConnectionGateDeps): Promise<ConnectionGateResult> {
  const probe = deps.probe ?? probeConnection;
  const save = deps.save ?? saveConnectPlan;

  const attempt = async (settings: ConnectionSettings): Promise<Attempted> => {
    if (settings.mode !== "local") {
      const result = await probe({ env: deps.env, settings });
      return result.ok ? { ok: true } : { ok: false, reason: result.message };
    }
    const outcome = await deps.showHostDownloadScreen({
      connect: (hooks) => probe({ env: deps.env, settings, ...hooks }).then(toReason),
    });
    return outcome.kind === "connected" ? { ok: true } : { ok: false, reason: outcome.reason };
  };

  let reason: string | undefined = deps.openWith?.reason;
  if (deps.initial && deps.openWith === undefined) {
    const attempted = await attempt(deps.initial);
    if (attempted.ok) return { ok: true, settings: deps.initial };
    reason = attempted.reason;
  }

  let prefill = deps.initial;
  while (true) {
    const outcome = await deps.showConnectScreen({
      ...(reason === undefined ? {} : { reason }),
      initial: prefill,
      connect: async (settings) => toReason(await probe({ env: deps.env, settings })),
    });
    if (outcome.kind === "exit") return { ok: false };

    if (outcome.kind === "connected") {
      await save(deps.env, outcome.settings);
      return { ok: true, settings: outcome.settings };
    }

    const attempted = await attempt(outcome.settings);
    if (attempted.ok) {
      await save(deps.env, outcome.settings);
      return { ok: true, settings: outcome.settings };
    }
    reason = attempted.reason;
    prefill = outcome.settings;
  }
}

function toReason(result: ProbeResult): string | null {
  return result.ok ? null : result.message;
}
