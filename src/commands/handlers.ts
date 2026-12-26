import { AgentNS } from "@ai-zen/agents-core";
import type { SessionView, TitleOutcome } from "@ai-zen/agents-sdk";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentListOf, toDefinition } from "../agents-store.js";
import { checkAgentSwitch, listAgentChoices } from "../agent-switch.js";
import { type AgentDefinition, type AppConfig, type ModelDefinition } from "../config.js";
import { resolveCredential } from "../config-editor.js";
import { cliEnv } from "../env.js";
import { failureLines, failureText } from "../failure.js";
import { recentFailures } from "../failure-ledger.js";
import { readHostStatus, waitForHostReturn, type HostReturn } from "../host-status.js";
import { SUPPORTED_LOCALES, getLocale, normalizeLocale, t } from "../i18n/index.js";
import { persistLocale } from "../i18n/preferences.js";
import { parseMcpScope, pickStartScope } from "../mcp-command.js";
import { readDistTags, runNpm as defaultRunNpm, type RunNpm } from "../npm.js";
import {
  agentThinkingOf,
  effortLabel,
  effortLabelText,
  isAdjustable,
  modelParamsWithLevel,
  thinkingView,
} from "../reasoning-effort.js";
import type { ChatSession, WorkspaceReload } from "../session.js";
import { openInSystemEditor, systemEditorCommand } from "../system-editor.js";
import { readConfig } from "../settings.js";
import { displayWidth, truncate } from "../text.js";
import type { FormAnswerView, FormSchemaView, NoticeTone, ThinkingState } from "../types/index.js";
import { compareVersions, pickNewest } from "../version-compare.js";
import { CLI_VERSION } from "../version.js";
import {
  COMMAND_GROUPS,
  canonicalCommandName,
  commandNeedsIdle,
  getCommandHelp,
  parseCommandArgs,
  type CommandName,
} from "./registry.js";
import type {
  CommandClient,
  CommandLiveSession,
  PickOptions,
  SelectItem,
  WizardEntryStep,
} from "./types.js";
import type { MessageViewMode } from "../tui/screens/messages-view.js";

export interface ChatCommandHost {
  session: ChatSession;
  client: CommandClient;
  logger: (line: string) => void;
  notice: (text: string, tone?: NoticeTone) => void;
  clearTranscript: () => void;
  toggleViewMode: () => MessageViewMode;

  exit: (value?: CommandExitValue) => void;
  suspendTerminal: (fn: () => void | Promise<void>) => Promise<void>;
  openWizard: (step: WizardEntryStep) => Promise<void>;
  openKeyEditor: () => Promise<unknown>;
  ensureKey: (endpointId: string) => Promise<boolean>;
  doExit: () => void;
  pick: (
    title: string,
    items: SelectItem<string>[],
    options?: PickOptions,
  ) => Promise<string | null>;
  askForm: (title: string, schema: FormSchemaView) => Promise<FormAnswerView | null>;
  runNpm?: RunNpm;
  newSession: () => Promise<string>;
  dropSession: (sessionId: string) => void;
  liveSessions: readonly CommandLiveSession[];
  setInputText: (text: string) => void;
  refreshLocale: () => void;
  showDetail: (title: string, lines: readonly string[]) => Promise<void>;
  localHost: boolean;
  hostMode: "local" | "remote";
  hostLauncher?: boolean;
  waitHost?: (target: string) => Promise<HostReturn>;
  enterWorkspace: (workspaceId: string) => Promise<void>;
  modules?: readonly string[];
}

export interface CommandExitValue {
  restart?: boolean;
  load?: { sessionId?: string };
  sessionId?: string;
  initialInput?: string;
  initialAssetIds?: string[];
  notice?: string;
  backToConnect?: string;
}

interface CommandContext extends ChatCommandHost {
  name: CommandName;
  raw: string;
  args: string[];
  push: (text: string, tone?: NoticeTone) => void;
}

type CommandHandler = (ctx: CommandContext) => Promise<void>;

function textOf(content: AgentNS.MessageContent | undefined): string {
  if (content === undefined) return "";
  if (typeof content === "string") return content;
  const parts: string[] = [];
  for (const section of content) if (section.type === "text") parts.push(section.text);
  return parts.join("\n");
}

function rowOf(session: ChatSession): SessionView {
  const view = session.view;
  if (view === null) {
    throw new Error(t("cmd.sessionGone", { id: session.sessionId }));
  }
  return view;
}

const cmdNew: CommandHandler = async ({ newSession, exit }) => {
  const sessionId = await newSession();
  exit({ load: { sessionId }, notice: t("cmd.new.started") });
};

interface SessionWithWorkspace {
  session: SessionView;
  workspaceName: string;
}

async function sessionsWithWorkspace(client: CommandClient): Promise<SessionWithWorkspace[]> {
  const [{ sessions }, { workspaces }] = await Promise.all([
    client.session.list.query({}),
    client.workspace.list.query(),
  ]);
  const nameOf = new Map(workspaces.map((workspace) => [workspace.id, workspace.name]));
  return sessions.map((session) => ({
    session,
    workspaceName: nameOf.get(session.workspaceId) ?? session.workspaceId,
  }));
}

async function listSessionsEverywhere(client: CommandClient): Promise<SessionView[]> {
  return (await client.session.list.query({})).sessions;
}

type GoneHost = Pick<ChatCommandHost, "client" | "notice" | "exit">;

interface AfterGone {
  gone: readonly string[];
  scope: { workspaceId: string } | "anywhere";
  notice: string;
  emptyHint: string;
  whenEmpty: "connect" | "stay";
}

export async function moveAfterGone(host: GoneHost, after: AfterGone): Promise<void> {
  const rows =
    after.scope === "anywhere"
      ? await listSessionsEverywhere(host.client)
      : (await host.client.session.list.query({ workspaceId: after.scope.workspaceId })).sessions;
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
    load: { sessionId: next.id },
    notice: `${after.notice}\n${t("cmd.delete.switched", { name: sessionLabel(next) })}`,
  });
}

const cmdLoad: CommandHandler = async ({ session, client, push, args, exit, pick }) => {
  const allWorkspaces = args.some((arg) => arg === "--all" || arg === "-a");
  const sessions = allWorkspaces
    ? await listSessionsEverywhere(client)
    : (await client.session.list.query({ workspaceId: rowOf(session).workspaceId })).sessions;
  if (sessions.length === 0) {
    push(t("cmd.load.none"), "error");
    return;
  }
  const allItems: SelectItem<string>[] = sessions.map((item) => ({
    label: `${sessionLabel(item)}${item.id === session.sessionId ? t("common.current") : ""}`,
    value: item.id,
    hint: allWorkspaces
      ? t("cmd.load.hintAll", { workspace: item.workspaceId, id: item.id })
      : item.id,
  }));
  const title = allWorkspaces ? t("cmd.load.titleAll") : t("cmd.load.titleReplacing");
  const choice = await pick(title, allItems, { initialValue: session.sessionId });
  if (choice == null) {
    push(t("cmd.load.cancelled"));
    return;
  }
  exit({ load: { sessionId: choice } });
};

interface SessionListRow {
  session: SessionView;
  workspaceName: string | null;
  live: CommandLiveSession | null;
}

const cmdSessions: CommandHandler = async ({
  session,
  client,
  liveSessions,
  push,
  pick,
  exit,
  args,
}) => {
  const currentId = session.sessionId;
  const currentWorkspaceId = rowOf(session).workspaceId;
  const allWorkspaces = args.some((arg) => arg === "--all" || arg === "-a");
  const live = new Map(liveSessions.map((item) => [item.sessionId, item]));
  const listed: SessionListRow[] = allWorkspaces
    ? (await sessionsWithWorkspace(client)).map((item) => ({
        session: item.session,
        workspaceName: item.workspaceName,
        live: live.get(item.session.id) ?? null,
      }))
    : (await client.session.list.query({ workspaceId: currentWorkspaceId })).sessions.map(
        (row) => ({
          session: row,
          workspaceName: null,
          live: live.get(row.id) ?? null,
        }),
      );

  if (listed.length === 0) {
    push(t(allWorkspaces ? "cmd.sessions.noneAll" : "cmd.sessions.none"));
    return;
  }
  if (listed.length === 1 && listed[0]!.session.id === currentId) {
    push(t("cmd.sessions.onlyOne"));
    return;
  }

  const items: SelectItem<string>[] = listed.map((row) => ({
    label: `${sessionLabel(row.session)}${row.session.id === currentId ? t("common.current") : ""}`,
    value: row.session.id,
    hint: sessionHint(row),
  }));
  const choice = await pick(t("cmd.sessions.title"), items, { initialValue: currentId });
  if (choice == null) {
    push(t("cmd.sessions.cancelled"));
    return;
  }
  if (choice === currentId) {
    push(t("cmd.sessions.already"));
    return;
  }
  exit({ load: { sessionId: choice } });
};

function sessionHint(row: SessionListRow): string {
  const parts: string[] = [];
  if (row.session.pinned) parts.push(t("cmd.sessions.pinned"));
  parts.push(...activityHint(row));
  parts.push(shortId(row.session.id));
  parts.push(
    row.session.modelId === null
      ? t("cmd.sessions.noModel")
      : t("cmd.sessions.model", { id: row.session.modelId }),
  );
  parts.push(t("cmd.sessions.updated", { time: clockOf(row.session.updatedAt) }));
  if (row.workspaceName !== null) {
    parts.push(t("cmd.sessions.workspace", { name: row.workspaceName }));
  }
  return parts.join(" · ");
}

function activityHint(row: SessionListRow): string[] {
  const parts: string[] = [];
  const { session, live } = row;
  if (!session.alive) parts.push(t("cmd.sessions.dead"));
  else if (session.state === "working") {
    parts.push(live?.phaseText ?? t("cmd.sessions.working"));
  } else if (session.state === "pending") parts.push(t("cmd.sessions.queued"));
  else if (session.state === "idle") parts.push(t("cmd.sessions.idle"));
  if (session.handingOff) parts.push(t("phase.handoff"));
  const pending = live !== null && live.inboxPending > 0 ? live.inboxPending : session.queued;
  if (pending > 0) parts.push(t("cmd.sessions.inboxPending", { n: pending }));
  return parts;
}

function sessionLabel(session: Pick<SessionView, "name" | "nameSource" | "createdAt">): string {
  if (session.nameSource === "default") {
    return t("cmd.sessions.untitled", { time: clockOf(session.createdAt) });
  }
  if (session.nameSource === "handoff") {
    return t("cmd.sessions.archived", { name: session.name });
  }
  return session.name;
}

function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}

function clockOf(at: number): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "-";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function enterWorkspaceBy(
  host: {
    enterWorkspace: ChatCommandHost["enterWorkspace"];
    push: CommandContext["push"];
  },
  workspace: { id: string; name: string; cwd: string },
): Promise<void> {
  await host.enterWorkspace(workspace.id);
  host.push(t("cmd.ws.switched", { name: workspace.name, path: workspace.cwd }));
}

async function cmdWsDelete(
  ctx: Pick<ChatCommandHost, "client" | "session" | "notice" | "pick" | "exit" | "dropSession"> & {
    typed: string;
  },
): Promise<void> {
  const { client, session, notice, pick, exit, dropSession, typed } = ctx;

  if (typed === "") {
    notice(t("cmd.ws.deleteUsage"), "error");
    return;
  }
  const { workspaces } = await client.workspace.list.query();
  const target =
    workspaces.find((workspace) => workspace.id === typed) ??
    workspaces.find((workspace) => workspace.name === typed);
  if (target === undefined) {
    notice(t("cmd.ws.deleteUnknown", { arg: typed }), "error");
    return;
  }

  const sessions = (await client.session.list.query({ workspaceId: target.id })).sessions;

  const choice = await pick(
    t("cmd.ws.deleteTitle", {
      name: target.name,
      path: target.cwd,
      sessions: sessions.length,
    }),
    [
      { label: t("cmd.ws.deleteConfirm"), value: "yes" },
      { label: t("cmd.ws.deleteCancel"), value: "no" },
    ],
  );
  if (choice !== "yes") {
    notice(t("cmd.ws.deleteCancelled"));
    return;
  }

  const removed = await client.workspace.remove.mutate({ workspaceId: target.id });

  for (const sessionId of removed.sessions) dropSession(sessionId);

  const done = t("cmd.ws.deleteDone", {
    name: target.name,
    sessions: removed.sessions.length,
    path: target.cwd,
  });

  if (rowOf(session).workspaceId !== target.id) {
    notice(done);
    return;
  }
  await moveAfterGone(
    { client, notice, exit },
    {
      gone: removed.sessions,
      scope: "anywhere",
      notice: done,
      emptyHint: t("cmd.ws.deleteNoSessionLeft"),
      whenEmpty: "connect",
    },
  );
}

const cmdWs: CommandHandler = async ({
  session,
  client,
  args,
  push,
  pick,
  exit,
  dropSession,
  localHost,
  enterWorkspace,
}) => {
  const sub = args[0]?.toLowerCase();

  if (sub === "delete") {
    await cmdWsDelete({
      client,
      session,
      notice: push,
      pick,
      exit,
      dropSession,
      typed: args.slice(1).join(" ").trim(),
    });
    return;
  }

  if (sub === "new") {
    const typed = args.slice(1).join(" ").trim();
    if (typed === "" && !localHost) {
      push(t("cmd.ws.newNeedsPath"), "error");
      return;
    }
    const { workspace } = await client.workspace.ensure.mutate({
      cwd: typed === "" ? process.cwd() : typed,
    });
    await enterWorkspaceBy({ enterWorkspace, push }, workspace);
    return;
  }

  if (sub !== undefined) {
    push(t("cmd.ws.unknownArg", { arg: args[0]! }), "error");
    return;
  }

  const current = rowOf(session).workspaceId;
  const { workspaces } = await client.workspace.list.query();
  if (workspaces.length === 0) {
    push(t("cmd.ws.none"), "error");
    push(t(localHost ? "cmd.ws.newHintLocal" : "cmd.ws.newHintRemote"));
    return;
  }
  const items: SelectItem<string>[] = workspaces.map((workspace) => ({
    label: `${workspace.name}${workspace.id === current ? t("common.current") : ""}`,
    value: workspace.id,
    hint: workspace.cwd,
  }));
  const title = t("cmd.ws.title");
  const choice = await pick(title, items);
  if (choice == null) {
    push(t("cmd.ws.cancelled"));
    return;
  }
  const chosen = workspaces.find((workspace) => workspace.id === choice);
  if (!chosen) return;
  await enterWorkspaceBy({ enterWorkspace, push }, chosen);
};

const cmdPin: CommandHandler = async ({ session, push, args }) => {
  const raw = args[0]?.toLowerCase();
  if (raw !== undefined && raw !== "on" && raw !== "off") {
    push(t("cmd.pin.unknown", { value: raw }), "error");
    return;
  }
  await session.pin(raw === undefined ? undefined : raw === "on");
  push(
    t(session.pinned === true ? "cmd.pin.done" : "cmd.pin.undone", { name: rowOf(session).name }),
  );
};

const cmdBack: CommandHandler = async ({ session, push, exit, pick }) => {
  rowOf(session);
  const users = session.messages.filter((message) => message.role === AgentNS.Role.User);
  if (users.length === 0) {
    push(t("cmd.back.empty"), "error");
    return;
  }
  const allItems: SelectItem<string>[] = users
    .map((message) => ({
      label: truncate(textOf(message.content), 60) || message.id,
      value: message.id,
    }))
    .reverse();
  const choice = await pick(t("cmd.back.title"), allItems);
  if (choice == null) {
    push(t("cmd.back.cancelled"));
    return;
  }
  const restored = await session.rewind(choice);
  exit({
    restart: true,
    sessionId: session.sessionId,
    initialInput: textOf(restored.content),
    initialAssetIds: [...restored.assetIds],
    notice: t("cmd.back.done", { n: restored.removed }),
  });
};

const cmdRename: CommandHandler = async ({ session, args, push }) => {
  const name = args.join(" ").trim();
  if (!name) {
    push(t("cmd.rename.usage", { name: sessionLabel(rowOf(session)) }));
    return;
  }
  await session.rename(name);
  push(t("cmd.rename.done", { name }));
};

const cmdTitle: CommandHandler = async ({ session, push }) => {
  const outcome: TitleOutcome = await session.retitle();
  if (outcome.name !== null) {
    push(t("cmd.title.done", { name: outcome.name }));
    return;
  }
  push(t(outcome.why === "row-changed" ? "cmd.title.rowChanged" : "cmd.title.unchanged"));
};

const cmdForm: CommandHandler = async ({ askForm, push }) => {
  const schema: FormSchemaView = {
    type: "object",
    properties: {
      title: {
        type: "string",
        title: t("cmd.form.fieldText"),
        description: t("cmd.form.fieldTextHint"),
        maxLength: 40,
      },
      mail: { type: "string", title: t("cmd.form.fieldEmail"), format: "email" },
      mode: {
        type: "string",
        title: t("cmd.form.fieldEnum"),
        enum: ["self", "summary", "no"],
        enumNames: [t("cmd.form.enumSelf"), t("cmd.form.enumSummary"), t("cmd.form.enumNo")],
      },
      count: { type: "number", title: t("cmd.form.fieldNumber"), minimum: 1, maximum: 10 },
      whole: { type: "integer", title: t("cmd.form.fieldInteger") },
      flag: { type: "boolean", title: t("cmd.form.fieldBoolean") },
      tags: {
        type: "array",
        title: t("cmd.form.fieldMulti"),
        items: { type: "string", enum: ["a", "b", "c"], enumNames: ["甲", "乙", "丙"] },
        maxItems: 2,
      },
    },
    required: ["title", "mode"],
  };

  const answer = await askForm(t("cmd.form.title"), schema);
  if (answer === null || answer.action !== "accept") {
    push(t("cmd.form.skipped"));
    return;
  }

  const content = answer.content ?? {};
  const parts = Object.keys(schema.properties)
    .filter((name) => name in content)
    .map((name) => {
      const value = content[name];
      const label = schema.properties[name]?.title ?? name;
      const shown = Array.isArray(value) ? value.join("/") : String(value);
      return `${label}=${shown === "" ? t("cmd.form.empty") : shown}`;
    });
  push(t("cmd.form.done", { fields: parts.join(" · ") }));
};

const cmdEditor: CommandHandler = async ({ suspendTerminal, setInputText }) => {
  const file = join(tmpdir(), `aizen-input-${Date.now()}.md`);
  try {
    await writeFile(file, "", "utf-8");
    await suspendTerminal(() => openInSystemEditor(systemEditorCommand(), file));
    const text = (await readFile(file, "utf-8")).trim();
    if (text) setInputText(text);
  } finally {
    await unlink(file).catch(() => {});
  }
};

const cmdClear: CommandHandler = async ({ clearTranscript }) => {
  clearTranscript();
};

const cmdBrief: CommandHandler = async ({ toggleViewMode, push, client }) => {
  const next = toggleViewMode();
  const mode = next === "brief" ? t("cmd.brief.brief") : t("cmd.brief.detailed");
  try {
    await client.settings.set.mutate({ key: "viewMode", value: next });
  } catch (error: unknown) {
    push(t("cmd.brief.saveFailed", { mode, error: failureText(error) }), "error");
    return;
  }
  push(mode);
};

const cmdFree: CommandHandler = async ({ session, push }) => {
  const cleared = await session.clearInbox();
  if (cleared > 0) push(t("cmd.free.inboxCleared", { n: cleared }));
};

const cmdLow: CommandHandler = async ({ session, push, args }) => {
  const body = args.join(" ").trim();
  if (!body) {
    push(t("cmd.low.empty"));
    return;
  }
  await session.send(body, { priority: "low" });
};

const cmdConfig: CommandHandler = async ({ openWizard }) => {
  await openWizard({ kind: "menu" });
};

type ModelScope = "session" | "agent" | "global";

type ModelTarget = ModelScope | "matching";

interface ModelSelection {
  scope: ModelTarget;
  modelId: string | undefined;
}

const MODEL_SCOPE_FLAGS: Record<string, ModelTarget> = {
  "-a": "agent",
  "--agent": "agent",
  "-g": "global",
  "--global": "global",
  "-r": "matching",
  "--replace": "matching",
};

// endpointId 缺了照宿主折成空串：不折的话这些模型各落一个 undefined 键，分组成谁也对不上的散条目
function endpointIdOf(model: ModelDefinition): string {
  return model.endpointId ?? "";
}

function parseModelSelection(args: readonly string[]): ModelSelection {
  const flag = args[0]?.toLowerCase();
  const scope = flag ? MODEL_SCOPE_FLAGS[flag] : undefined;
  if (!scope) return { scope: "session", modelId: args[0] };
  return { scope, modelId: args[1] };
}

async function modelSourceOf(client: CommandClient, session: ChatSession): Promise<ModelScope> {
  const view = rowOf(session);
  const { agent } = await client.agents.get.query({ agentId: view.agentId });
  const definitionModelId = toDefinition(agent).modelId ?? null;
  return session.modelId !== null && session.modelId === definitionModelId ? "agent" : "session";
}

const cmdModel: CommandHandler = async ({ session, client, push, args, pick, ensureKey }) => {
  const config = await readConfig(client);
  const models = config.models;
  if (models.length === 0) {
    push(t("cmd.model.noModels"), "error");
    return;
  }

  const view = rowOf(session);
  const selection = parseModelSelection(args);
  const scopeName = t(`cmd.model.scope.${selection.scope}`);
  let chosen = selection.modelId;
  if (chosen !== undefined && !models.some((model) => model.id === chosen)) {
    push(
      t("cmd.model.unknown", { id: chosen, options: models.map((model) => model.id).join(" / ") }),
      "error",
    );
    return;
  }
  if (chosen === undefined) {
    const level = t(`cmd.model.scope.${await modelSourceOf(client, session)}`);

    const current = models.find((model) => model.id === session.modelId);
    const byEndpoint = new Map<string, ModelDefinition[]>();
    for (const model of models) {
      const key = endpointIdOf(model);
      const bucket = byEndpoint.get(key);
      if (bucket === undefined) byEndpoint.set(key, [model]);
      else bucket.push(model);
    }
    const endpointIds = [
      ...config.endpoints.map((endpoint) => endpoint.id).filter((id) => byEndpoint.has(id)),
      ...[...byEndpoint.keys()].filter((id) => !config.endpoints.some((e) => e.id === id)),
    ];
    const endpointName = new Map(
      config.endpoints.map((endpoint) => [endpoint.id, endpoint.name ?? endpoint.id] as const),
    );

    const endpointItems: SelectItem<string>[] = endpointIds.map((id) => ({
      label:
        id === current?.endpointId
          ? `${endpointName.get(id) ?? id}${t("common.current")}`
          : (endpointName.get(id) ?? id),
      value: id,
      hint: t("cmd.model.endpointHint", { count: byEndpoint.get(id)?.length ?? 0 }),
    }));
    const pickedEndpoint = await pick(
      t("cmd.model.endpointTitle", { scope: scopeName, level }),
      endpointItems,
    );
    if (pickedEndpoint == null) {
      push(t("cmd.model.cancelled"));
      return;
    }

    const items: SelectItem<string>[] = (byEndpoint.get(pickedEndpoint) ?? []).map((model) => {
      const label = model.name || model.id;
      return {
        label: model.id === session.modelId ? `${label}${t("common.current")}` : label,
        value: model.id,
        hint: model.id,
      };
    });
    const picked = await pick(
      t("cmd.model.title", {
        scope: scopeName,
        level,
        endpoint: endpointName.get(pickedEndpoint) ?? pickedEndpoint,
      }),
      items,
    );
    if (picked == null) {
      push(t("cmd.model.cancelled"));
      return;
    }
    chosen = picked;
  }

  const scope = selection.scope;
  const target = models.find((model) => model.id === chosen)!;
  const targetName = target.name || target.id;
  const ensureTargetKey = async (): Promise<boolean> => {
    const credential = resolveCredential(config, target.id);
    if (credential === undefined || credential.configured) return true;
    push(t("cmd.model.keyMissing", { endpoint: credential.endpointName }));
    const ready = await ensureKey(credential.endpointId);
    if (ready) return true;
    push(
      t("cmd.model.keyCancelled", {
        model: targetName,
        endpoint: credential.endpointName,
      }),
      "error",
    );
    return false;
  };

  const currentOfScope = async (): Promise<string | null | undefined> => {
    if (scope === "session") return session.modelId;
    if (scope === "global") return config.defaultModel;
    const { agent } = await client.agents.get.query({ agentId: view.agentId });
    return toDefinition(agent).modelId;
  };
  if (scope === "matching") {
    const sourceModelId = view.modelId;
    if (chosen === sourceModelId) {
      push(t("cmd.model.allAlready", { name: targetName, id: chosen }));
      return;
    }
    const { sessions } = await client.session.list.query({});
    const matches = sessions.filter((one) => one.modelId === sourceModelId);
    if (!(await ensureTargetKey())) return;
    let updated = 0;
    let skipped = 0;
    for (const one of matches) {
      if (one.alive && one.state !== "idle") {
        skipped += 1;
        continue;
      }
      if (one.id === session.sessionId) await session.setModel({ modelId: chosen });
      else await client.session.setModel.mutate({ sessionId: one.id, modelId: chosen });
      updated += 1;
    }
    push(
      skipped > 0
        ? t("cmd.model.replacedSkipped", { n: updated, skipped, name: targetName, id: chosen })
        : t("cmd.model.replaced", { n: updated, name: targetName, id: chosen }),
    );
    return;
  }
  if (chosen === (await currentOfScope())) {
    const alreadyScope =
      scope === "session"
        ? t(`cmd.model.scope.${await modelSourceOf(client, session)}`)
        : scopeName;
    push(t("cmd.model.already", { scope: alreadyScope, id: chosen }));
    return;
  }

  if (!(await ensureTargetKey())) return;
  if (scope === "session") {
    await session.setModel({ modelId: chosen });
    push(t("cmd.model.done", { scope: scopeName, name: targetName, id: chosen }));
    return;
  }
  if (scope === "agent") {
    await client.agents.update.mutate({
      agentId: view.agentId,
      change: { modelId: chosen },
    });
    push(
      t("modelSwitch.summary", {
        name: targetName,
        id: chosen,
        agent: view.agentId,
        hint: t("modelSwitch.resetHint"),
      }),
    );
    return;
  }
  await client.settings.set.mutate({ key: "defaultModel", value: chosen });
  push(t("cmd.model.done", { scope: scopeName, name: targetName, id: chosen }));
};

type ThinkScope = "session" | "agent";

const THINK_CLEAR = "__clear__";

function sessionThinkingOf(
  session: ChatSession,
  definition: AgentDefinition,
  config: AppConfig,
): ThinkingState {
  return agentThinkingOf(
    {
      ...definition,
      modelId: session.modelId ?? definition.modelId,
      modelParams: modelParamsWithLevel(definition.modelParams, session.thinkingLevel),
    },
    config,
  );
}

const cmdThink: CommandHandler = async ({ session, client, push, args, pick }) => {
  const view = rowOf(session);
  const flag = args[0]?.toLowerCase();
  const scope: ThinkScope = flag === "-a" || flag === "--agent" ? "agent" : "session";
  const direct = scope === "agent" ? args[1] : args[0];

  const config = await readConfig(client);
  const definition = toDefinition((await client.agents.get.query({ agentId: view.agentId })).agent);
  const thinking =
    scope === "agent"
      ? agentThinkingOf(definition, config)
      : sessionThinkingOf(session, definition, config);
  const modelId =
    scope === "agent"
      ? (definition.modelId ?? config.defaultModel ?? session.modelId)
      : (session.modelId ?? definition.modelId ?? config.defaultModel);
  const modelLabel = modelId ?? t("status.noModel");

  if (!isAdjustable(thinking)) {
    push(t("cmd.think.notAdjustable", { id: modelLabel }), "error");
    return;
  }
  const unknownLevel =
    direct !== undefined &&
    !thinking.levels.includes(direct) &&
    !(scope === "session" && direct === "default");
  if (unknownLevel) {
    push(t("cmd.think.unknown", { level: direct, options: thinking.levels.join(" / ") }), "error");
    return;
  }

  const current = thinking.source === "manual" ? thinking.selected : null;
  const cleared = scope === "session" ? current === null : thinking.source === "following_default";
  let answer = direct;
  if (answer === undefined) {
    const items: SelectItem<string>[] = [
      {
        label: `${t("cmd.think.followDefault")}${cleared ? t("common.current") : ""}`,
        value: scope === "session" ? "default" : THINK_CLEAR,
        hint: scope === "session" ? t("cmd.think.clearHintSession") : t("cmd.think.clearHintAgent"),
      },
      ...thinking.levels.map((value) => ({
        label: `${effortLabel(value)}${value === current ? t("common.current") : ""}`,
        value,
        hint: value,
      })),
    ];
    const levelText = thinkingView(thinking).text;
    const title =
      scope === "agent"
        ? t("cmd.think.titleAgent", { level: levelText })
        : t("cmd.think.titleSession", { level: levelText });
    const picked = await pick(title, items);
    if (picked == null) {
      push(t("cmd.think.cancelled"));
      return;
    }
    answer = picked;
  }

  const next = answer === "default" || answer === THINK_CLEAR ? null : answer;
  if (next === null ? cleared : current === next) {
    push(t("cmd.think.unchanged"));
    return;
  }

  if (scope === "session") {
    // null 有明确意思（跟随助手定义上那个档位），必须照发，不能省掉
    await session.setModel({ thinkingLevel: next });
    push(t("effort.summarySession", { label: effortLabelText(next), model: modelLabel }));
    return;
  }
  await client.agents.update.mutate({
    agentId: view.agentId,
    change: { modelParams: modelParamsWithLevel(definition.modelParams, next) },
  });
  push(t("effort.summary", { label: effortLabelText(next), id: view.agentId, model: modelLabel }));
};

const cmdAgent: CommandHandler = async ({ session, client, push, args, pick }) => {
  const config = await readConfig(client);
  const { agents } = await client.agents.list.query();
  const list = agentListOf(agents, config);
  const choices = listAgentChoices(config, list);
  if (choices.length === 0) {
    push(t("cmd.agent.noAgents"), "error");
    return;
  }

  let chosen = args[0];
  if (chosen !== undefined && !choices.some((choice) => choice.id === chosen)) {
    push(
      t("cmd.agent.unknown", {
        id: chosen,
        options: choices.map((choice) => choice.id).join(" / "),
      }),
      "error",
    );
    return;
  }
  if (chosen === undefined) {
    const items: SelectItem<string>[] = choices.map((choice) => ({
      label: `${choice.name}${choice.id === session.agentId ? t("common.current") : ""}`,
      value: choice.id,
      hint: choice.modelName,
    }));
    const picked = await pick(t("cmd.agent.title"), items);
    if (picked == null) {
      push(t("cmd.agent.cancelled"));
      return;
    }
    chosen = picked;
  }

  const check = checkAgentSwitch({ config, list, targetAgentId: chosen });
  if (!check.ok) {
    push(
      t("cmd.agent.unavailableReason", { name: check.name, reason: check.reason ?? "" }),
      "error",
    );
    return;
  }

  await client.settings.set.mutate({ key: "defaultAgent", value: chosen });
  push(
    chosen === session.agentId
      ? t("cmd.agent.alreadyOn", { summary: check.summary })
      : check.summary,
  );
};

const cmdReload: CommandHandler = async ({ session, push }) => {
  const report = await session.reload();
  push(reloadLines(report).join("\n"));
};

function reloadLines(report: WorkspaceReload): string[] {
  const lines = [report.live ? t("cmd.reload.done") : t("cmd.reload.idle")];
  const stale = report.notRefreshed.filter((one) => one.live).map((one) => one.cwd);
  if (stale.length > 0) {
    lines.push(t("cmd.reload.stale", { cwds: stale.join(t("common.listSeparator")) }));
  }
  if (report.errors.length > 0) {
    lines.push(
      t("cmd.reload.errors", { reasons: report.errors.map((item) => item.reason).join("；") }),
    );
  }
  return lines;
}

const cmdMcp: CommandHandler = async ({ session, client, push, args, openWizard }) => {
  const rawScope = args[0];
  const explicit = parseMcpScope(rawScope);
  if (rawScope && !explicit) {
    push(t("cmd.mcp.unknownScope", { scope: rawScope }), "error");
    return;
  }
  let scope = explicit;
  if (scope === null) {
    const { servers } = await client.mcp.servers.list.query({
      workspaceId: rowOf(session).workspaceId,
    });
    scope = pickStartScope(servers);
  }
  await openWizard({ kind: "mcp", scope });
};

const cmdLang: CommandHandler = async ({ push, args, refreshLocale, client, logger }) => {
  const wanted = args[0]?.toLowerCase();
  const picked = SUPPORTED_LOCALES.find((locale) => locale === wanted);
  if (wanted && !picked) {
    push(t("cmd.lang.unknown", { lang: wanted }), "error");
    return;
  }
  const target = picked ?? (getLocale() === "zh" ? "en" : "zh");
  const { setting } = await client.settings.set.mutate({ key: "language", value: target });
  const applied = normalizeLocale(typeof setting.value === "string" ? setting.value : undefined);
  if (!applied) return;
  await persistLocale(applied, logger);
  refreshLocale();
  push(t("notice.languageChanged"));
};

const HOST_PACKAGE = "@ai-zen/agents-host";

const cmdUpgrade: CommandHandler = async ({
  client,
  push,
  exit,
  runNpm,
  pick,
  hostMode,
  hostLauncher,
  waitHost,
}) => {
  const npm = runNpm ?? defaultRunNpm;

  if (hostMode !== "local" && hostLauncher !== true) {
    push(t("cmd.upgrade.remoteHost"), "error");
    return;
  }

  push(t("download.stage.resolving"));
  const tags = await readDistTags(npm, HOST_PACKAGE);
  const target = tags === undefined ? undefined : pickNewest(Object.values(tags));
  if (target === undefined) {
    push(t("cmd.upgrade.tagsFailed", { pkg: HOST_PACKAGE }), "error");
    return;
  }

  const status = await readHostStatus(cliEnv());
  if (!status.running) {
    push(status.reason, "error");
    return;
  }
  const current = status.host.version;
  const order = compareVersions(target, current);
  if (order !== null && order <= 0) {
    push(t("cmd.upgrade.newest", { version: current }));
    return;
  }
  push(t("cmd.upgrade.found", { current, target }));

  const choice = await pick(
    t("cmd.upgrade.confirmTitle", {
      current,
      target,
      installing: t("download.stage.installing"),
      starting: t("download.stage.starting"),
    }),
    [
      { label: t("cmd.upgrade.confirm"), value: "yes" },
      { label: t("cmd.upgrade.cancel"), value: "no" },
    ],
  );
  if (choice !== "yes") {
    push(t("cmd.upgrade.cancelled", { current }));
    return;
  }

  push(t("cmd.upgrade.handoff", { version: target }));
  let accepted: { version: string };
  try {
    accepted = await client.upgrades.upgrade.mutate({ version: target });
  } catch (error: unknown) {
    push(
      t("cmd.upgrade.rejected", { version: target, error: failureText(error), current }),
      "error",
    );
    return;
  }
  if (hostMode === "local") {
    exit({ backToConnect: t("cmd.upgrade.backToConnect", { version: accepted.version }) });
    return;
  }
  push(t("cmd.upgrade.waiting", { version: accepted.version }));
  const wait = waitHost ?? ((wanted: string) => waitForHostReturn(cliEnv(), wanted));
  const outcome = await wait(accepted.version);
  if (outcome.kind === "returned") {
    exit({ backToConnect: t("cmd.upgrade.remoteDone", { version: outcome.version }) });
    return;
  }
  if (outcome.kind === "wrong-version") {
    exit({
      backToConnect: t("cmd.upgrade.remoteWrongVersion", {
        version: accepted.version,
        actual: outcome.version,
      }),
    });
    return;
  }
  exit({
    backToConnect: t("cmd.upgrade.remoteNotBack", {
      version: accepted.version,
      seconds: Math.max(1, Math.round(outcome.waitedMs / 1000)),
    }),
  });
};

const cmdKey: CommandHandler = async ({ openKeyEditor }) => {
  await openKeyEditor();
};

type HandoffMode = "self" | "summary";

async function pickHandoffMode(pick: ChatCommandHost["pick"]): Promise<HandoffMode | null> {
  const picked = await pick(t("cmd.handoff.modeTitle"), [
    { label: t("cmd.handoff.modeSelf"), value: "self" },
    { label: t("cmd.handoff.modeSummary"), value: "summary" },
  ]);
  return picked === "self" || picked === "summary" ? picked : null;
}

function handoffCommand(
  kind: "document" | "swap",
  texts: { empty: string; started: string },
): CommandHandler {
  return async ({ session, push, args, pick }) => {
    const raw = args[0]?.toLowerCase();
    let mode: HandoffMode | undefined = raw === "self" || raw === "summary" ? raw : undefined;
    if (raw !== undefined && mode === undefined) {
      push(t("cmd.handoff.unknownMode", { who: raw }), "error");
      return;
    }
    if (!session.messages.some((message) => message.role === AgentNS.Role.User)) {
      push(t(texts.empty), "error");
      return;
    }
    if (mode === undefined) {
      const picked = await pickHandoffMode(pick);
      if (picked === null) {
        push(t("cmd.handoff.cancelled"));
        return;
      }
      mode = picked;
    }
    await session.handoffStart({ kind, mode });
    push(t(texts.started));
  };
}

const cmdHandoff = handoffCommand("document", {
  empty: "cmd.handoff.empty",
  started: "cmd.handoff.started",
});

const cmdMigrate = handoffCommand("swap", {
  empty: "cmd.migrate.empty",
  started: "cmd.migrate.started",
});

const cmdVersion: CommandHandler = async ({ push }) => {
  const unknown = t("cmd.version.hostUnknown");
  const status = await readHostStatus(cliEnv());
  push(
    t("cmd.version.line", {
      cli: CLI_VERSION,
      host: status.running ? status.host.version : unknown,
      sdk: status.running ? status.host.sdk : unknown,
      core: status.running ? status.host.core : unknown,
    }),
  );
};

const cmdError: CommandHandler = async ({ push, args, showDetail }) => {
  const failures = recentFailures();
  if (failures.length === 0) {
    push(t("cmd.error.none"));
    return;
  }
  const wanted = args[0];
  const index = wanted === undefined ? 1 : Number(wanted);
  if (!Number.isInteger(index) || index < 1 || index > failures.length) {
    push(t("cmd.error.range", { n: failures.length }), "error");
    return;
  }
  const failure = failures[index - 1]!;
  await showDetail(t("cmd.error.title", { index, total: failures.length }), failureLines(failure));
};

function commandLine(label: string, usage: string | undefined): string {
  return usage === undefined ? label : `${label} ${usage}`;
}

function helpDetail(entry: ReturnType<typeof getCommandHelp>[number]): string {
  const lines = [
    t("cmd.help.usage", { usage: commandLine(entry.label, entry.usage) }),
    `  ${entry.description}`,
  ];
  if (entry.aliases.length > 0) {
    lines.push(
      t("cmd.help.aliases", { list: entry.aliases.map((name) => `/${name}`).join(" / ") }),
    );
  }
  if (entry.help !== undefined) {
    for (const line of entry.help.split("\n")) lines.push(`  ${line}`);
  }
  if (entry.needsIdle === true) lines.push(`  ${t("cmd.help.needsIdle")}`);
  if (entry.blocksInput === true) lines.push(`  ${t("cmd.help.blocksInput")}`);
  return lines.join("\n");
}

const cmdHelp: CommandHandler = async ({ push, modules, args }) => {
  const help = getCommandHelp(modules);
  const wanted = args[0];
  if (wanted !== undefined) {
    const canonical = canonicalCommandName(wanted.replace(/^\//, ""));
    const one =
      canonical === undefined ? undefined : help.find((entry) => entry.name === canonical);
    if (one === undefined) {
      push(t("cmd.unknown", { cmd: wanted }), "error");
      return;
    }
    push(helpDetail(one));
    return;
  }

  const rows = help.map((entry) => commandLine(entry.label, entry.usage));
  const width = rows.reduce((max, row) => Math.max(max, displayWidth(row)), 0);
  const lines = [t("cmd.help.title")];
  for (const group of COMMAND_GROUPS) {
    const entries = help.filter((entry) => entry.group === group);
    if (entries.length === 0) continue;
    lines.push("", entries[0]!.groupLabel);
    for (const entry of entries) {
      const row = commandLine(entry.label, entry.usage);
      const pad = " ".repeat(width - displayWidth(row) + 2);
      lines.push(`  ${row}${pad}${entry.description}`);
    }
  }
  lines.push("", t("cmd.help.footer"));
  push(lines.join("\n"));
};

const cmdExit: CommandHandler = async ({ doExit }) => {
  await doExit();
};

const cmdDelete: CommandHandler = async ({ session, client, push, pick, exit, dropSession }) => {
  const view = rowOf(session);
  const cost = await session.cost();

  const choice = await pick(
    t("cmd.delete.title", {
      name: sessionLabel(view),
      messages: cost.messages,
      assets: cost.assets,
    }),
    [
      { label: t("cmd.delete.confirm"), value: "yes" },
      { label: t("cmd.delete.cancel"), value: "no" },
    ],
  );
  if (choice !== "yes") {
    push(t("cmd.delete.cancelled"));
    return;
  }

  const removed = await session.remove();
  const done = t("cmd.delete.done", { messages: removed.messages, assets: removed.assets });

  dropSession(session.sessionId);

  await moveAfterGone(
    { client, notice: push, exit },
    {
      gone: [session.sessionId],
      scope: { workspaceId: view.workspaceId },
      notice: done,
      emptyHint: t("cmd.delete.noOtherSession"),
      whenEmpty: "stay",
    },
  );
};

const cmdKill: CommandHandler = async ({
  session,
  client,
  liveSessions,
  push,
  args,
  pick,
  dropSession,
}) => {
  const typed = args.join(" ").trim();
  let target: KillCandidate;
  if (typed === "") {
    const view = rowOf(session);
    target = { id: session.sessionId, name: sessionLabel(view) };
  } else {
    const matched = matchSession(await killCandidates({ session, client, liveSessions }), typed);
    if ("problem" in matched) {
      push(matched.problem, "error");
      return;
    }
    target = matched.session;
  }

  const facts = await killFacts({ session, client, liveSessions }, target.id);
  if (facts.alive === false) {
    push(t("cmd.kill.alreadyDead", { name: target.name }));
    return;
  }

  const choice = await pick(t("cmd.kill.title", { name: target.name, pending: facts.pending }), [
    { label: t("cmd.kill.confirm"), value: "yes" },
    { label: t("cmd.kill.cancel"), value: "no" },
  ]);
  if (choice !== "yes") {
    push(t("cmd.kill.cancelled"));
    return;
  }

  await client.session.close.mutate({ sessionId: target.id });
  // 关掉的会话不再由本客户端看着：留着订阅会在流报 session-missing 时被重连自动唤醒
  dropSession(target.id);
  push(t("cmd.kill.done", { name: target.name }));
};

type KillCtx = Pick<ChatCommandHost, "session" | "client" | "liveSessions">;

interface KillCandidate {
  id: string;
  name: string;
}

async function killCandidates(ctx: KillCtx): Promise<KillCandidate[]> {
  const rows = (
    await ctx.client.session.list.query({ workspaceId: rowOf(ctx.session).workspaceId })
  ).sessions;
  const found = new Map<string, KillCandidate>(
    rows.map((row) => [row.id, { id: row.id, name: row.name }]),
  );
  for (const live of ctx.liveSessions) {
    if (!found.has(live.sessionId))
      found.set(live.sessionId, { id: live.sessionId, name: live.name });
  }
  return [...found.values()];
}

function matchSession(
  candidates: readonly KillCandidate[],
  typed: string,
): { session: KillCandidate } | { problem: string } {
  const exact = candidates.filter((item) => item.id === typed);
  if (exact.length === 1) return { session: exact[0]! };
  const prefixed = candidates.filter((item) => item.id.startsWith(typed));
  if (prefixed.length === 1) return { session: prefixed[0]! };
  const named = candidates.filter((item) => item.name === typed);
  if (named.length === 1) return { session: named[0]! };

  const many = prefixed.length > 1 ? prefixed : named.length > 1 ? named : null;
  if (many !== null) {
    return {
      problem: t("cmd.kill.ambiguous", {
        arg: typed,
        n: many.length,
        ids: many.map((item) => shortId(item.id)).join(t("common.listSeparator")),
      }),
    };
  }
  return { problem: t("cmd.kill.unknown", { arg: typed }) };
}

interface KillFacts {
  alive: boolean | null;
  pending: number;
}

async function killFacts(ctx: KillCtx, sessionId: string): Promise<KillFacts> {
  if (sessionId === ctx.session.sessionId) {
    return { alive: ctx.session.alive, pending: ctx.session.inboxPending };
  }
  const live = ctx.liveSessions.find((row) => row.sessionId === sessionId);
  if (live !== undefined) return { alive: live.alive, pending: live.inboxPending };
  const snapshot = await ctx.client.session.open.query({ sessionId });
  return { alive: snapshot.session.alive, pending: snapshot.inbox.length };
}

const cmdShutdown: CommandHandler = async ({ client, push, pick, exit }) => {
  const choice = await pick(t("cmd.shutdown.title"), [
    { label: t("cmd.shutdown.confirm"), value: "yes" },
    { label: t("cmd.shutdown.cancel"), value: "no" },
  ]);
  if (choice !== "yes") {
    push(t("cmd.shutdown.cancelled"));
    return;
  }
  await client.host.shutdown.mutate();
  exit({ backToConnect: t("cmd.shutdown.done") });
};

const HANDLERS: Record<CommandName, CommandHandler> = {
  new: cmdNew,
  load: cmdLoad,
  sessions: cmdSessions,
  ws: cmdWs,
  pin: cmdPin,
  back: cmdBack,
  rename: cmdRename,
  title: cmdTitle,
  form: cmdForm,
  editor: cmdEditor,
  clear: cmdClear,
  free: cmdFree,
  low: cmdLow,
  brief: cmdBrief,
  config: cmdConfig,
  model: cmdModel,
  think: cmdThink,
  agent: cmdAgent,
  mcp: cmdMcp,
  key: cmdKey,
  reload: cmdReload,
  upgrade: cmdUpgrade,
  lang: cmdLang,
  handoff: cmdHandoff,
  migrate: cmdMigrate,
  version: cmdVersion,
  error: cmdError,
  help: cmdHelp,
  kill: cmdKill,
  delete: cmdDelete,
  shutdown: cmdShutdown,
  exit: cmdExit,
};

export async function runCommand(name: string, raw: string, host: ChatCommandHost): Promise<void> {
  const canonical = canonicalCommandName(name);
  if (!canonical) {
    host.notice(t("cmd.unknown", { cmd: raw }), "error");
    return;
  }
  // 忙闲读 state，不读 status：status 的 unknown 不是「闲」，拿它判会把看不见的会话放行、然后被宿主拒
  const state = host.session.state;
  if (commandNeedsIdle(canonical) && state !== "idle" && state !== null) {
    host.notice(t("cmd.needsIdle", { name: `/${canonical}` }), "error");
    return;
  }
  const context: CommandContext = {
    ...host,
    name: canonical,
    raw,
    args: parseCommandArgs(raw),
    push: (text, tone = "info") => host.notice(text, tone),
  };
  try {
    await HANDLERS[canonical](context);
  } catch (error: unknown) {
    host.notice(t("cmd.failed", { name: canonical, error: failureText(error) }), "error");
  }
}
