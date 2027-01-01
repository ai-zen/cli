import type { SessionView } from "@ai-zen/agents-sdk";

import type { ViewMode } from "../config.js";
import type { HostReturn } from "../host-status.js";
import { t } from "../i18n/index.js";
import type { RunNpm } from "../npm.js";
import type { ChatSession } from "../session.js";
import type { NoticeTone } from "../types/index.js";
import type { CommandName } from "./registry.js";
import type {
  CommandClient,
  CommandLiveSession,
  PickOptions,
  SelectItem,
  WizardEntryStep,
} from "./types.js";

export interface CommandSessionHost {
  session: ChatSession | null;
  client: CommandClient;
  liveSessions: readonly CommandLiveSession[];
  newSession: () => Promise<string>;
  dropSession: (session_id: string) => void;
}

export interface CommandUiHost {
  logger: (line: string) => void;
  notice: (text: string, tone?: NoticeTone) => void;
  clearTranscript: () => void;
  toggleViewMode: () => ViewMode;
  suspendTerminal: (fn: () => void | Promise<void>) => Promise<void>;
  openWizard: (step: WizardEntryStep) => Promise<void>;
  openKeyEditor: () => Promise<unknown>;
  ensureKey: (endpoint_id: string) => Promise<boolean>;
  pick: (
    title: string,
    items: SelectItem<string>[],
    options?: PickOptions,
  ) => Promise<string | null>;
  setInputText: (text: string) => void;
  refreshLocale: () => void;
  refreshTheme: () => void;
  showDetail: (title: string, lines: readonly string[]) => Promise<void>;
}

export interface CommandFlowHost {
  exit: (value?: CommandExitValue) => void;
  doExit: () => void;
}

export interface CommandHostFacts {
  hostMode: "local" | "remote";
  hostLauncher?: boolean;
  waitHost?: (target: string) => Promise<HostReturn>;
  modules?: readonly string[];
  runNpm?: RunNpm;
  // 这一趟没连上宿主：宿主过程一个都叫不动，管本机宿主的事由 cli 自己做
}

export interface ChatCommandHost
  extends CommandSessionHost, CommandUiHost, CommandFlowHost, CommandHostFacts {}

export interface CommandExitValue {
  restart?: boolean;
  load?: { session_id?: string };
  session_id?: string;
  initialInput?: string;
  initialAssetIds?: string[];
  notice?: string;
  backToConnect?: string;
}

export interface CommandContext extends ChatCommandHost {
  session: ChatSession;
  name: CommandName;
  raw: string;
  args: string[];
  push: (text: string, tone?: NoticeTone) => void;
}

export type CommandHandler = (ctx: CommandContext) => Promise<void>;

export function rowOf(session: ChatSession): SessionView {
  const view = session.view;
  if (view === null) {
    throw new Error(t("cmd.sessionGone", { id: session.session_id }));
  }
  return view;
}

interface ConfirmPrompt {
  readonly title: string;
  readonly confirm: string;
  readonly cancel: string;
  readonly cancelled: string;
}

export async function confirmCommand(
  ui: { pick: CommandUiHost["pick"]; push: (text: string, tone?: NoticeTone) => void },
  prompt: ConfirmPrompt,
): Promise<boolean> {
  const choice = await ui.pick(prompt.title, [
    { label: prompt.confirm, value: "yes" },
    { label: prompt.cancel, value: "no" },
  ]);
  if (choice === "yes") return true;
  ui.push(prompt.cancelled);
  return false;
}

export async function listSessionsEverywhere(client: CommandClient): Promise<SessionView[]> {
  return (await client.session.list.query({})).sessions;
}

export type GoneHost = Pick<CommandSessionHost, "client"> &
  Pick<CommandUiHost, "notice"> &
  Pick<CommandFlowHost, "exit">;

export interface AfterGone {
  gone: readonly string[];
  scope: { workspace_id: string } | "anywhere";
  notice: string;
  emptyHint: string;
  whenEmpty: "connect" | "stay";
}

export async function moveAfterGone(host: GoneHost, after: AfterGone): Promise<void> {
  const rows =
    after.scope === "anywhere"
      ? await listSessionsEverywhere(host.client)
      : (await host.client.session.list.query({ workspace_id: after.scope.workspace_id })).sessions;
  const gone = new Set(after.gone);
  const next = rows.find((row) => !gone.has(row.id));

  if (next === undefined) {
    if (after.whenEmpty === "stay") {
      host.notice(after.notice);
      host.notice(after.emptyHint);
      return;
    }
    host.exit({ backToConnect: `${after.notice}\n${after.emptyHint}` });
    return;
  }
  host.exit({
    load: { session_id: next.id },
    notice: `${after.notice}\n${t("cmd.delete.switched", { name: sessionLabel(next) })}`,
  });
}

export function sessionLabel(
  session: Pick<SessionView, "name" | "name_source" | "created_at">,
): string {
  if (session.name_source === "default") {
    return t("cmd.sessions.untitled", { time: clockOf(session.created_at) });
  }
  if (session.name_source === "handoff") {
    return t("cmd.sessions.archived", { name: session.name });
  }
  return session.name;
}

export function clockOf(at: number): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "-";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
