import { render, type Instance } from "ink";

import { preferencesOf, readViewMode } from "../settings.js";
import type { CliEnv } from "../env.js";
import { failureLogText, failureText } from "../failure.js";
import { initPreferences, syncLocaleToHost } from "../i18n/preferences.js";
import { t } from "../i18n/index.js";
import { SessionRegistry } from "../sessions-registry.js";
import { enterWorkspace, rememberWorkspace, workspaceHost } from "../workspace.js";
import type { WorkspaceHost, WorkspaceSnapshot } from "../workspace.js";
import type { HostHandles } from "../server-client/index.js";
import { planTarget, type ChatTarget } from "./boot.js";
import { publishFatalNotice } from "./fatal-notices.js";
import { ensureBootCredential, type BootCredential } from "./boot-credential.js";
import { reconnectLocalHost, settleConnection } from "./connection-gate.js";
import { keyDebugStart } from "./key-debug.js";
import { disableMouseTracking, enableMouseTracking } from "./mouse.js";
import { quietCursor } from "./cursor-quiet.js";
import {
  detectTerminalTheme,
  installTerminalReplyFilter,
  TerminalReplyFilter,
} from "./terminal-background.js";
import { applyThemePreference, setDetectedTheme } from "./theme.js";
import { disableBracketedPaste, enableBracketedPaste } from "./paste.js";
import { Chat, RENDER_OPTIONS } from "./screens/index.js";
import type { ChatExitValue } from "./screens/chat.js";
import type { MessageViewMode } from "./screens/index.js";
import { ConnectScreen } from "./screens/connect.js";
import type { ConnectScreenResult } from "./screens/connect.js";
import { HostDiagnoseScreen } from "./screens/host-diagnose.js";
import type { HostDiagnoseResult } from "./screens/host-diagnose.js";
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

async function openTargetSession(
  sessions: SessionRegistry,
  target: ChatTarget,
): Promise<{ session: Awaited<ReturnType<SessionRegistry["open"]>> } | { bootError: string }> {
  try {
    const session = await sessions.open({
      ...(target.agent_id === undefined ? {} : { agent_id: target.agent_id }),
      workspace_id: target.workspace_id,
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
  | { kind: "host-lost"; session_id?: string; view_mode?: MessageViewMode };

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
        agent_id={current.agent_id}
        workspace_id={current.workspace_id}
        messages={messages}
        session_id={current.session_id}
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
        ...(value.session_id === undefined ? {} : { session_id: value.session_id }),
        ...(value.view_mode === undefined ? {} : { view_mode: value.view_mode }),
      };
    }
    if (value.backToConnect !== undefined)
      return { kind: "host-closed", reason: value.backToConnect };
    if (value.load !== undefined) {
      current = {
        ...current,
        ...(value.load.session_id === undefined ? {} : { session_id: value.load.session_id }),
      };
      messages = value.messages;
      initialInput = undefined;
      initialAssetIds = undefined;
      initialNotice = value.notice;
      if (value.view_mode !== undefined) initialViewMode = value.view_mode;
      continue;
    }
    if (value.restart === true) {
      messages = value.messages ?? messages;
      initialInput = value.initialInput;
      initialAssetIds = value.initialAssetIds;
      initialNotice = value.notice;
      if (value.session_id !== undefined) {
        current = { ...current, session_id: value.session_id };
      }
      if (value.view_mode !== undefined) initialViewMode = value.view_mode;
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
  const preferences = await initPreferences(warn);
  keyDebugStart();
  const terminalFilter = new TerminalReplyFilter();
  const restoreInput =
    process.stdin.isTTY === true && process.stdout.isTTY === true
      ? installTerminalReplyFilter(process.stdin, terminalFilter)
      : () => {};

  let closeConnection: (() => void) | null = null;

  try {
    const detection = await detectTerminalTheme({ filter: terminalFilter });
    setDetectedTheme(detection);
    applyThemePreference(preferences.theme);
    let pending: { readonly reason: string } | undefined;
    for (;;) {
      const gate = await settleConnection({
        env: options.env,
        warn,
        ...(pending === undefined ? {} : { pending }),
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
        showDiagnose: (input) =>
          mount(
            <HostDiagnoseScreen
              reason={input.reason}
              facts={input.facts}
              connect={input.connect}
              stop={input.stop}
              upgrade={input.upgrade}
            />,
          ).then((result) => (result as HostDiagnoseResult | undefined) ?? { kind: "exit" }),
      });
      if (gate.kind === "exited") break;

      const host = gate.host;
      closeConnection = () => void host.close();
      const outcome = await runWithHost(host, options, warn);
      await host.close().catch((error: unknown) => {
        warn(`关闭宿主连接失败：${failureLogText(error)}`);
      });
      closeConnection = null;
      if (outcome.kind === "host-lost") continue;
      if (outcome.kind === "host-closed") {
        // 用户刚把宿主关掉或换掉：回连接屏且不自动再拉，下一步由他在屏上选
        pending = { reason: outcome.reason };
        continue;
      }
      break;
    }
    farewell();
  } finally {
    restoreInput();
    uninstallSignals();
    activeInstance = null;
    closeConnection?.();
  }

  return 0;
}

type HostOutcome =
  { kind: "done" } | { kind: "host-closed"; reason: string } | { kind: "host-lost" };

interface HostBoot {
  readonly target: ChatTarget;
  readonly bootError?: string;
  readonly cancelled: boolean;
}

// 连上之后的那一程：工作区、助手、凭据、会话。哪一步不成都是「一句提示 + 空态」，不拦界面
async function bootForHost(
  host: HostHandles,
  options: RunTuiOptions,
  sessions: SessionRegistry,
  warn: (line: string) => void,
): Promise<HostBoot> {
  const hostKey = workspaceHost(host);
  let workspace: WorkspaceSnapshot | null = null;
  try {
    workspace = await enterWorkspace({ host, workspaceHost: hostKey, cwd: process.cwd(), warn });
  } catch (error) {
    warn(t("app.bootFailed", { error: failureText(error) }));
  }
  if (workspace === null) {
    workspace = await pickWorkspace(host, hostKey, warn);
    if (workspace === null) return { target: { workspace_id: "" }, cancelled: true };
  }

  const planned = await planTarget({
    host,
    workspace_id: workspace.id,
    resume: options.newSession !== true,
  });
  const target = planned.target;
  if (planned.bootError !== undefined) {
    return { target, bootError: planned.bootError, cancelled: false };
  }

  let credential: BootCredential = { kind: "ready" };
  try {
    credential = await ensureBootCredential({
      host,
      workspace_id: workspace.id,
      ...(target.agent_id === undefined ? {} : { agent_id: target.agent_id }),
      mount,
    });
  } catch (error) {
    return { target, bootError: failureText(error), cancelled: false };
  }
  if (credential.kind === "cancelled") return { target, cancelled: true };

  const opened = await openTargetSession(sessions, target);
  if ("bootError" in opened) return { target, bootError: opened.bootError, cancelled: false };

  const onboarded = credential.kind === "onboarded" ? credential.model_id : undefined;
  let switchNotice: string | undefined;
  if (onboarded !== undefined && onboarded !== opened.session.model_id) {
    try {
      await opened.session.setModel({ model_id: onboarded });
    } catch (error) {
      switchNotice = t("app.modelSwitchFailed", { error: failureText(error) });
    }
  }
  return {
    target: { ...target, session_id: opened.session.session_id, resume: undefined },
    ...(switchNotice === undefined ? {} : { bootError: switchNotice }),
    cancelled: false,
  };
}

// 宿主在不在、能不能用都只影响这一程：起不来的东西当缺省/空态摆出来，界面与命令照旧
async function runWithHost(
  initial: HostHandles,
  options: RunTuiOptions,
  warn: (line: string) => void,
): Promise<HostOutcome> {
  let host = initial;
  let initialViewMode: MessageViewMode = "detailed";
  let handshakeNotice: string | undefined;
  await syncLocaleToHost(
    {
      read: async () => preferencesOf((await host.client.settings.get.query()).settings).language,
      write: async (locale) => {
        await host.client.settings.set.mutate({ key: "language", value: locale });
      },
    },
    warn,
  );
  initialViewMode = await readViewMode(host.client, warn);
  handshakeNotice =
    host.handshakeError === undefined
      ? undefined
      : t("host.handshakeFailed", { error: host.handshakeError });

  let sessions = new SessionRegistry(host, warn);
  try {
    const booted: HostBoot = await bootForHost(host, options, sessions, warn);
    if (booted.cancelled) return { kind: "done" };
    let target: ChatTarget = booted.target;
    let bootError: string | undefined = booted.bootError;

    let initialPrompt = options.initialPrompt;
    let viewModeNow = initialViewMode;
    let initialNotice: string | undefined = handshakeNotice;
    for (;;) {
      const outcome = await runChat(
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
      if (outcome.kind === "host-closed") return { kind: "host-closed", reason: outcome.reason };
      if (outcome.kind !== "host-lost") return { kind: "done" };

      sessions.disposeAll();
      await host.close().catch((error: unknown) => {
        warn(`关闭宿主连接失败：${failureLogText(error)}`);
      });
      try {
        host = await reconnectLocalHost({ env: options.env, host });
      } catch (error) {
        warn(t("host.reconnect.failed", { error: failureText(error) }));
        return { kind: "host-lost" };
      }
      sessions = new SessionRegistry(host, warn);
      if (outcome.session_id !== undefined) target = { ...target, session_id: outcome.session_id };
      if (outcome.view_mode !== undefined) viewModeNow = outcome.view_mode;
      initialNotice = t("host.reconnected");
    }
  } finally {
    sessions.disposeAll();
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
    publishFatalNotice(t("app.unexpected", { error: failureText(error) }));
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
