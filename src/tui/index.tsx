import { render, useApp, type Instance } from "ink";
import type { LogSink } from "@ai-zen/agents-logger";
import { connectHost, readConnectPlan } from "../connection.js";
import type { CliEnv } from "../env.js";
import { agentListOf, toDefinition, topLevelAgents } from "../agents-store.js";
import type { AgentDefinition, AppConfig, McpEntry } from "../config.js";
import { resolveCredential } from "../config-editor.js";
import { failureText } from "../failure.js";
import type { ChatSessionLike, HostConnection, WorkspaceSnapshot } from "../session/types.js";
import type { ConnectionSettings } from "../server-client/index.js";
import {
  enterWorkspace,
  rememberWorkspace,
  workspaceHost,
  type WorkspaceHost,
} from "../workspace.js";
import { ConfigWizard, type WizardCloseResult } from "./config-wizard/index.js";
import { Chat } from "./screens/index.js";
import { ConnectScreen } from "./screens/connect.js";
import { WorkspacePickScreen, type WorkspacePickResult } from "./screens/workspace-pick.js";
import { HostDownloadScreen } from "./screens/host-download.js";
import type { HostDownloadScreenResult } from "./screens/host-download.js";
import { settleConnection, type ConnectScreenResult } from "./connection-gate.js";
import { keyDebugStart } from "./key-debug.js";
import { disableMouseTracking, enableMouseTracking } from "./mouse.js";
import { quietCursor } from "./cursor-quiet.js";
import { disableBracketedPaste, enableBracketedPaste } from "./paste.js";
import { initLocale, syncLocaleToHost } from "../i18n/preferences.js";
import { t } from "../i18n/index.js";
import { SessionRegistry } from "../sessions-registry.js";
import type { LogNotices } from "../log-notices.js";
import type { AgentNS } from "@ai-zen/agents-core";

const CLEAR_SCREEN = "\x1b[2J\x1b[H\x1b[?25h";

function farewell(): void {
  try {
    disableMouseTracking();
  } catch {}
  try {
    disableBracketedPaste();
  } catch {}
  try {
    (process.stdin as { setRawMode?: (v: boolean) => void }).setRawMode?.(false);
  } catch {}
  process.stdin.pause();
  const finish = () => process.exit(0);
  process.stdout.write(`\x1b[?25h${t("app.goodbye")}`, finish);
  setTimeout(finish, 250);
}

let activeInstance: Instance | null = null;

export const RENDER_OPTIONS = {
  exitOnCtrlC: false,
  alternateScreen: false,
  incrementalRendering: true,
  kittyKeyboard: { mode: "disabled" },
} as const;

function mount(
  node: Parameters<typeof render>[0],
  options: { clear?: boolean } = {},
): Promise<unknown> {
  if (options.clear !== false) process.stdout.write(CLEAR_SCREEN);
  enableMouseTracking();
  enableBracketedPaste();
  const instance = render(node, { ...RENDER_OPTIONS, stdout: quietCursor(process.stdout) });
  activeInstance = instance;
  return instance.waitUntilExit().finally(() => {
    disableMouseTracking();
    disableBracketedPaste();
    if (activeInstance === instance) activeInstance = null;
  });
}

async function openConnection(env: CliEnv, settings: ConnectionSettings): Promise<HostConnection> {
  const { client } = await connectHost({ env, settings });
  return client;
}

function CredentialGate({
  host,
  workspaceId,
  config,
  agents,
  servers,
}: {
  host: HostConnection;
  workspaceId: string;
  config: AppConfig;
  agents: AgentDefinition[];
  servers: McpEntry[];
}) {
  const { exit } = useApp();
  return (
    <ConfigWizard
      host={{ api: host.api }}
      workspaceId={workspaceId}
      config={config}
      agents={agents.map(toDefinition)}
      servers={servers}
      onboarding
      closeOnSave
      initialStep={{ kind: "onboarding" }}
      onClose={(result) => exit(result)}
    />
  );
}

async function ensureCredential(
  connection: HostConnection,
  workspaceId: string,
  session: ChatSessionLike,
): Promise<boolean> {
  const { config } = await connection.api.config.get.query();
  const credential = resolveCredential(config, session.modelId ?? undefined);
  if (!credential || credential.configured) return true;

  const [agents, { servers }] = await Promise.all([
    connection.api.config.agents.list.query(),
    connection.api.config.mcp.list.query({ workspaceId }),
  ]);

  const result = (await mount(
    <CredentialGate
      host={connection}
      workspaceId={workspaceId}
      config={config}
      agents={agents.map(toDefinition)}
      servers={servers}
    />,
  )) as WizardCloseResult | undefined;

  const onboarded = result?.onboardedModelId;
  if (onboarded && onboarded !== session.modelId) {
    try {
      await session.updateModel(onboarded);
    } catch (error: any) {
      process.stderr.write(`\n${t("app.modelSwitchFailed", { error: error?.message ?? error })}\n`);
    }
  }
  return Boolean(result?.dirty);
}

interface ChatTarget {
  agentId?: string;
  workspaceId: string;
  messages?: AgentNS.Message[];
  sessionId?: string;
  resume?: boolean;
}

async function resolveTarget(connection: HostConnection, workspaceId: string): Promise<ChatTarget> {
  const [{ config }, definitions] = await Promise.all([
    connection.api.config.get.query(),
    connection.api.config.agents.list.query(),
  ]);
  const list = agentListOf(definitions, config);
  const agentId = list.defaultAgentId;
  if (agentId === null) {
    throw new Error(
      topLevelAgents(list).length === 0 ? t("app.noAgents") : t("app.noDefaultAgent"),
    );
  }
  return { agentId, workspaceId };
}

async function openTargetSession(
  sessions: SessionRegistry,
  target: ChatTarget,
): Promise<{ session: ChatSessionLike } | { bootError: string }> {
  try {
    const session = await sessions.open({
      agentId: target.agentId,
      workspaceId: target.workspaceId,
      resume: target.resume,
    });
    return { session };
  } catch (error: unknown) {
    return { bootError: failureText(error) };
  }
}

async function enterInitialWorkspace(
  connection: HostConnection,
  host: WorkspaceHost,
  logger: LogSink,
): Promise<WorkspaceSnapshot | null> {
  const entered = await enterWorkspace({ connection, host, cwd: process.cwd(), logger });
  if (entered) return entered;
  const result = (await mount(<WorkspacePickScreen connection={connection} />)) as
    WorkspacePickResult | undefined;
  if (!result || result.kind !== "chosen") return null;
  await rememberWorkspace(host, result.workspace.id, logger);
  return result.workspace;
}

function resumeLastSession(target: ChatTarget): ChatTarget {
  return { ...target, resume: true };
}

type ChatRunOptions = Pick<RunTuiOptions, "initialPrompt" | "newSession" | "logger" | "logNotices">;

type ChatOutcome = { kind: "done" } | { kind: "host-closed"; reason: string };

async function runChat(
  connection: HostConnection,
  host: WorkspaceHost,
  sessions: SessionRegistry,
  target: ChatTarget,
  options: ChatRunOptions,
  bootError?: string,
): Promise<ChatOutcome> {
  let current = target;
  let messages = target.messages;
  let initialInput: string | undefined;
  let initialAssetIds: string[] | undefined;
  let initialNotice: string | undefined;
  let initialPrompt = options.initialPrompt;
  let resume = target.resume;

  while (true) {
    const result = await mount(
      <Chat
        agentId={current.agentId}
        workspaceId={current.workspaceId}
        workspaceHost={host}
        messages={messages}
        sessionId={current.sessionId}
        resume={resume}
        bootError={bootError}
        deps={{ connection, sessions, logger: options.logger, logNotices: options.logNotices }}
        initialInput={initialInput}
        initialAssetIds={initialAssetIds}
        initialNotice={initialNotice}
        initialPrompt={initialPrompt}
      />,
    );
    initialPrompt = undefined;
    resume = false;
    bootError = undefined;

    if (result && typeof result === "object") {
      const value = result as {
        restart?: boolean;
        load?: {
          agentId?: string;
          messages?: AgentNS.Message[];
          sessionId?: string;
        };
        messages?: AgentNS.Message[];
        initialInput?: string;
        initialAssetIds?: string[];
        sessionId?: string;
        notice?: string;
        backToConnect?: string;
      };
      if (value.backToConnect !== undefined) {
        return { kind: "host-closed", reason: value.backToConnect };
      }
      if (value.load) {
        current = {
          ...current,
          agentId: value.load.agentId,
          sessionId: value.load.sessionId,
        };
        messages = value.load.messages;
        initialInput = undefined;
        initialAssetIds = undefined;
        initialNotice = value.notice;
        continue;
      }
      if (value.restart) {
        messages = value.messages ?? messages;
        initialInput = value.initialInput;
        initialAssetIds = value.initialAssetIds;
        initialNotice = value.notice;
        if (value.sessionId) {
          current = {
            ...current,
            sessionId: value.sessionId,
          };
        }
        continue;
      }
    }
    return { kind: "done" };
  }
}

export interface RunTuiOptions {
  initialPrompt?: string;
  newSession?: boolean;
  env: CliEnv;
  logger: LogSink;
  logNotices: LogNotices;
}

export async function runTui(options: RunTuiOptions): Promise<void> {
  const uninstallSignals = installSignalSafety();
  await initLocale(options.logger);
  keyDebugStart();

  let closeConnection: (() => void) | null = null;

  let gateReason: string | undefined;
  let chatOptions: ChatRunOptions = options;

  try {
    for (;;) {
      const gate = await settleConnection({
        initial: await readConnectPlan(options.env),
        env: options.env,
        ...(gateReason === undefined ? {} : { openWith: { reason: gateReason } }),
        showConnectScreen: (input) =>
          mount(
            <ConnectScreen initial={input.initial} reason={input.reason} connect={input.connect} />,
          ).then((result) => (result as ConnectScreenResult | undefined) ?? { kind: "exit" }),
        showHostDownloadScreen: (input) =>
          mount(<HostDownloadScreen connect={input.connect} />, { clear: false }).then(
            (result) =>
              (result as HostDownloadScreenResult | undefined) ?? {
                kind: "fallback",
                reason: t("download.cancelled"),
              },
          ),
      });
      if (!gate.ok) {
        farewell();
        return;
      }
      const connection = await openConnection(options.env, gate.settings);
      closeConnection = () => void connection.close();
      await syncLocaleToHost(
        {
          read: async () => (await connection.api.config.get.query()).config.language,
          write: async (locale) => {
            await connection.api.config.update.mutate({ language: locale });
          },
        },
        options.logger,
      );
      const sessions = new SessionRegistry(connection, options.logger);
      try {
        const host = workspaceHost(gate.settings);
        let workspace: WorkspaceSnapshot | null = null;
        try {
          workspace = await enterInitialWorkspace(connection, host, options.logger);
        } catch (error: any) {
          process.stderr.write(`\n${t("app.bootFailed", { error: error?.message ?? error })}\n`);
        }
        if (!workspace) {
          farewell();
          return;
        }

        let target: ChatTarget | null = null;
        try {
          target = await resolveTarget(connection, workspace.id);
        } catch (error: any) {
          process.stderr.write(`\n${t("app.bootFailed", { error: error?.message ?? error })}\n`);
        }
        if (!target) {
          farewell();
          return;
        }
        if (!options.newSession) target = resumeLastSession(target);

        const opened = await openTargetSession(sessions, target);
        let bootError: string | undefined;
        if ("bootError" in opened) {
          bootError = opened.bootError;
        } else {
          if (!(await ensureCredential(connection, workspace.id, opened.session))) {
            farewell();
            return;
          }
          target = { ...target, sessionId: opened.session.sessionId, resume: undefined };
        }

        const outcome = await runChat(connection, host, sessions, target, chatOptions, bootError);
        chatOptions = { ...chatOptions, initialPrompt: undefined };
        if (outcome.kind === "done") break;

        closeConnection?.();
        closeConnection = null;
        gateReason = outcome.reason;
      } finally {
        sessions.disposeAll();
      }
    }
    farewell();
  } finally {
    uninstallSignals();
    activeInstance = null;
    closeConnection?.();
  }
}

function installSignalSafety(): () => void {
  const restore = () => {
    try {
      activeInstance?.unmount();
    } catch {}
    try {
      disableMouseTracking();
    } catch {}
    try {
      disableBracketedPaste();
    } catch {}
    try {
      process.stdout.write("\x1b[?25h");
    } catch {}
    activeInstance = null;
  };
  const onSigint = () => {
    restore();
    process.exit(130);
  };
  const onSigterm = () => {
    restore();
    process.exit(143);
  };
  const onFatal = (error: unknown) => {
    restore();
    process.stderr.write(`\n${t("app.unexpected", { error: (error as any)?.message ?? error })}\n`);
    process.exit(1);
  };

  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
  process.on("uncaughtException", onFatal);
  process.on("unhandledRejection", onFatal);

  return () => {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
    process.off("uncaughtException", onFatal);
    process.off("unhandledRejection", onFatal);
  };
}
