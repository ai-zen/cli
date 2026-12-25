import { render, type Instance } from "ink";

import { agentListOf } from "../agents-store.js";
import { preferencesOf, readConfig as readSettingsConfig, readViewMode } from "../settings.js";
import type { CliEnv } from "../env.js";
import { failureText } from "../failure.js";
import { initLocale, syncLocaleToHost } from "../i18n/preferences.js";
import { t } from "../i18n/index.js";
import { SessionRegistry } from "../sessions-registry.js";
import { enterWorkspace, rememberWorkspace, workspaceHost } from "../workspace.js";
import type { WorkspaceHost, WorkspaceSnapshot } from "../workspace.js";
import type { HostHandles } from "../server-client/index.js";
import type { AgentNS } from "@ai-zen/agents-core";
import { ensureBootCredential, type BootCredential } from "./boot-credential.js";
import { reconnectLocalHost, settleConnection } from "./connection-gate.js";
import { keyDebugStart } from "./key-debug.js";
import { disableMouseTracking, enableMouseTracking } from "./mouse.js";
import { quietCursor } from "./cursor-quiet.js";
import { queryTerminalBackground } from "./terminal-background.js";
import { applyTerminalBackground } from "./theme.js";
import { disableBracketedPaste, enableBracketedPaste } from "./paste.js";
import { Chat, RENDER_OPTIONS } from "./screens/index.js";
import type { ChatExitValue } from "./screens/chat.js";
import type { MessageViewMode } from "./screens/index.js";
import { ConnectScreen } from "./screens/connect.js";
import type { ConnectScreenResult } from "./screens/connect.js";
import { HostDownloadScreen } from "./screens/host-download.js";
import type { HostDownloadScreenResult } from "./screens/host-download.js";
import { WorkspacePickScreen } from "./screens/workspace-pick.js";
import type { WorkspacePickResult } from "./screens/workspace-pick.js";
import type { CommandClient } from "../commands/types.js";

export { RENDER_OPTIONS };

export interface RunTuiOptions {
  readonly initialPrompt?: string;
  readonly newSession?: boolean;
  readonly env: CliEnv;
}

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

interface ChatTarget {
  agentId?: string;
  workspaceId: string;
  messages?: readonly AgentNS.Message[];
  sessionId?: string;
  resume?: boolean;
}

async function resolveTarget(host: HostHandles, workspaceId: string): Promise<ChatTarget> {
  const [config, { agents }] = await Promise.all([
    readSettingsConfig(host.client),
    host.client.agents.list.query(),
  ]);
  const list = agentListOf(agents, config);
  const agentId = list.defaultAgentId;
  if (agentId === null) {
    throw new Error(list.agents.length === 0 ? t("app.noAgents") : t("app.noDefaultAgent"));
  }
  return { agentId, workspaceId };
}

async function openTargetSession(
  sessions: SessionRegistry,
  target: ChatTarget,
): Promise<{ session: Awaited<ReturnType<SessionRegistry["open"]>> } | { bootError: string }> {
  try {
    const session = await sessions.open({
      ...(target.agentId === undefined ? {} : { agentId: target.agentId }),
      workspaceId: target.workspaceId,
      ...(target.resume === undefined ? {} : { resume: target.resume }),
    });
    return { session };
  } catch (error: unknown) {
    return { bootError: failureText(error) };
  }
}

type ChatRunOptions = Pick<RunTuiOptions, "initialPrompt"> & {
  readonly initialViewMode?: MessageViewMode;
  readonly initialNotice?: string;
};

type ChatOutcome =
  | { kind: "done" }
  | { kind: "host-closed"; reason: string }
  | { kind: "host-lost"; sessionId?: string; viewMode?: MessageViewMode };

async function runChat(
  host: HostHandles,
  commandApi: CommandClient,
  sessions: SessionRegistry,
  target: ChatTarget,
  options: ChatRunOptions,
  warn: (line: string) => void,
  bootError?: string,
): Promise<ChatOutcome> {
  let current = target;
  let messages = target.messages;
  let initialInput: string | undefined;
  let initialAssetIds: string[] | undefined;
  let initialNotice: string | undefined = options.initialNotice;
  let initialPrompt = options.initialPrompt;
  let resume = target.resume;
  let initialViewMode: MessageViewMode = options.initialViewMode ?? "detailed";

  while (true) {
    const result = await mount(
      <Chat
        agentId={current.agentId}
        workspaceId={current.workspaceId}
        messages={messages}
        sessionId={current.sessionId}
        resume={resume}
        bootError={bootError}
        deps={{ connection: host, commandApi, sessions, logger: warn }}
        initialInput={initialInput}
        initialAssetIds={initialAssetIds}
        initialNotice={initialNotice}
        initialPrompt={initialPrompt}
        initialViewMode={initialViewMode}
      />,
    );
    initialPrompt = undefined;
    resume = false;
    bootError = undefined;

    const value = (result ?? null) as ChatExitValue | "done" | null;
    if (value === null || value === "done" || typeof value !== "object") {
      return { kind: "done" };
    }
    if (value.reconnectHost !== undefined) {
      return {
        kind: "host-lost",
        ...(value.sessionId === undefined ? {} : { sessionId: value.sessionId }),
        ...(value.viewMode === undefined ? {} : { viewMode: value.viewMode }),
      };
    }
    if (value.backToConnect !== undefined)
      return { kind: "host-closed", reason: value.backToConnect };
    if (value.load !== undefined) {
      current = {
        ...current,
        ...(value.load.sessionId === undefined ? {} : { sessionId: value.load.sessionId }),
      };
      messages = value.messages;
      initialInput = undefined;
      initialAssetIds = undefined;
      initialNotice = value.notice;
      if (value.viewMode !== undefined) initialViewMode = value.viewMode;
      continue;
    }
    if (value.restart === true) {
      messages = value.messages ?? messages;
      initialInput = value.initialInput;
      initialAssetIds = value.initialAssetIds;
      initialNotice = value.notice;
      if (value.sessionId !== undefined) {
        current = { ...current, sessionId: value.sessionId };
      }
      if (value.viewMode !== undefined) initialViewMode = value.viewMode;
      continue;
    }
    return { kind: "done" };
  }
}

async function pickWorkspace(
  host: HostHandles,
  hostKey: WorkspaceHost,
  warn: (line: string) => void,
): Promise<WorkspaceSnapshot | null> {
  const result = (await mount(<WorkspacePickScreen connection={host} />)) as
    WorkspacePickResult | undefined;
  if (result === undefined || result.kind !== "chosen") return null;
  await rememberWorkspace(hostKey, result.workspace.id, warn);
  return result.workspace;
}

export async function runTui(options: RunTuiOptions): Promise<number> {
  const uninstallSignals = installSignalSafety();
  const warn = (line: string): void => void process.stderr.write(`${line}\n`);
  await initLocale(warn);
  keyDebugStart();
  applyTerminalBackground(await queryTerminalBackground());

  let closeConnection: (() => void) | null = null;

  try {
    const gate = await settleConnection({
      env: options.env,
      warn,
      showConnect: (input) =>
        mount(
          <ConnectScreen
            initial={input.initial}
            {...(input.reason === undefined ? {} : { reason: input.reason })}
            connect={input.connect}
          />,
        ).then((result) => (result as ConnectScreenResult | undefined) ?? { kind: "exit" }),
      showHostDownload: (input) =>
        mount(<HostDownloadScreen connect={input.connect} />, { clear: false }).then(
          (result) =>
            (result as HostDownloadScreenResult | undefined) ?? {
              kind: "fallback",
              reason: t("download.cancelled"),
            },
        ),
    });
    if (gate.kind === "exited") {
      farewell();
      return 0;
    }
    if (gate.kind === "failed") {
      process.stderr.write(`ai: ${gate.reason}\n`);
      return 1;
    }
    let host = gate.host;
    closeConnection = () => void host.close();

    await syncLocaleToHost(
      {
        read: async () => preferencesOf((await host.client.settings.get.query()).settings).language,
        write: async (locale) => {
          await host.client.settings.set.mutate({ key: "language", value: locale });
        },
      },
      warn,
    );
    const initialViewMode = await readViewMode(host.client, warn);

    let sessions = new SessionRegistry(host, warn);
    try {
      const hostKey = workspaceHost(host);
      let workspace: WorkspaceSnapshot | null = null;
      try {
        workspace = await enterWorkspace({
          host,
          workspaceHost: hostKey,
          cwd: process.cwd(),
          warn,
        });
      } catch (error) {
        process.stderr.write(`\n${t("app.bootFailed", { error: failureText(error) })}\n`);
      }
      if (workspace === null) {
        workspace = await pickWorkspace(host, hostKey, warn);
        if (workspace === null) {
          farewell();
          return 0;
        }
      }

      let target: ChatTarget | null = null;
      try {
        target = await resolveTarget(host, workspace.id);
      } catch (error) {
        process.stderr.write(`\n${t("app.bootFailed", { error: failureText(error) })}\n`);
      }
      if (target === null) return 1;
      if (options.newSession !== true) target = { ...target, resume: true };

      let credential: BootCredential;
      try {
        credential = await ensureBootCredential({
          host,
          workspaceId: workspace.id,
          ...(target.agentId === undefined ? {} : { agentId: target.agentId }),
          mount,
        });
      } catch (error) {
        process.stderr.write(`\n${t("app.bootFailed", { error: failureText(error) })}\n`);
        return 1;
      }
      if (credential.kind === "cancelled") {
        farewell();
        return 0;
      }

      const opened = await openTargetSession(sessions, target);
      let bootError: string | undefined;
      if ("bootError" in opened) {
        bootError = opened.bootError;
      } else {
        const onboarded = credential.kind === "onboarded" ? credential.modelId : undefined;
        if (onboarded !== undefined && onboarded !== opened.session.modelId) {
          try {
            await opened.session.setModel({ modelId: onboarded });
          } catch (error) {
            process.stderr.write(
              `\n${t("app.modelSwitchFailed", { error: failureText(error) })}\n`,
            );
          }
        }
        target = { ...target, sessionId: opened.session.sessionId, resume: undefined };
      }

      let initialPrompt = options.initialPrompt;
      let viewModeNow = initialViewMode;
      let initialNotice: string | undefined;
      let outcome: ChatOutcome;
      for (;;) {
        outcome = await runChat(
          host,
          host.client,
          sessions,
          target,
          {
            ...(initialPrompt === undefined ? {} : { initialPrompt }),
            ...(initialNotice === undefined ? {} : { initialNotice }),
            initialViewMode: viewModeNow,
          },
          warn,
          bootError,
        );
        initialPrompt = undefined;
        initialNotice = undefined;
        bootError = undefined;
        if (outcome.kind !== "host-lost") break;

        sessions.disposeAll();
        await host.close().catch(() => {});
        try {
          host = await reconnectLocalHost({ env: options.env, host });
        } catch (error) {
          process.stderr.write(`\n${t("host.reconnect.failed", { error: failureText(error) })}\n`);
          return 1;
        }
        sessions = new SessionRegistry(host, warn);
        if (outcome.sessionId !== undefined) target = { ...target, sessionId: outcome.sessionId };
        if (outcome.viewMode !== undefined) viewModeNow = outcome.viewMode;
        initialNotice = t("host.reconnected");
      }
      if (outcome.kind === "host-closed") {
        process.stderr.write(`\n${outcome.reason}\n`);
      }
    } finally {
      sessions.disposeAll();
    }
    farewell();
  } finally {
    uninstallSignals();
    activeInstance = null;
    closeConnection?.();
  }

  return 0;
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
    process.stderr.write(`\n${t("app.unexpected", { error: failureText(error) })}\n`);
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
