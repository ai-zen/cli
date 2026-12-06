import { AgentNS } from "@ai-zen/agents-core";
import type { LogSink } from "@ai-zen/agents-logger";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentListOf, toDefinition } from "../agents-store.js";
import { resolveCredential } from "../config-editor.js";
import { checkAgentSwitch, listAgentChoices } from "../agent-switch.js";
import { failureLines, failureText } from "../failure.js";
import { recentFailures } from "../failure-ledger.js";
import { STAGE_TEXT } from "../host-stage.js";
import { CLI_VERSION } from "../version.js";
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
import type { LiveSession } from "../sessions-registry.js";
import type {
  ChatSessionLike,
  FormAnswerView,
  FormSchemaView,
  HostConnection,
  MessageInput,
  NoticeTone,
  ScopeReloadReport,
  SessionSnapshot,
  WorkspaceSnapshot,
} from "../session/types.js";
import { openInSystemEditor, systemEditorCommand } from "../system-editor.js";
import { truncate } from "../text.js";
import { compareVersions, pickNewest } from "../version-compare.js";
import {
  listWorkspaces,
  rememberWorkspace,
  useOrRegisterWorkspace,
  workspaceHint,
  type WorkspaceHost,
} from "../workspace.js";
import {
  canonicalCommandName,
  commandNeedsIdle,
  getCommandHints,
  parseCommandArgs,
  type CommandName,
} from "./registry.js";
import { type SelectItem, type WizardEntryStep } from "./types.js";

export interface ChatCommandHost {
  session: ChatSessionLike;
  workspaceHost: WorkspaceHost;
  logger: LogSink;
  api: HostConnection["api"];
  notice: (text: string, tone?: NoticeTone) => void;
  clearTranscript: () => void;

  exit: (value?: CommandExitValue) => void;
  suspendTerminal: (fn: () => void | Promise<void>) => Promise<void>;
  openWizard: (step: WizardEntryStep) => Promise<void>;
  openKeyEditor: () => Promise<unknown>;
  ensureKey: (endpointId: string) => Promise<boolean>;
  doExit: () => void;
  pick: (title: string, items: SelectItem<string>[]) => Promise<string | null>;
  askForm: (title: string, schema: FormSchemaView) => Promise<FormAnswerView | null>;
  runNpm?: RunNpm;
  newSession: () => Promise<string>;
  dropSession: (sessionId: string) => void;
  expectOwnRemoval: () => () => void;
  liveSessions: readonly LiveSession[];
  setInputText: (text: string) => void;
  refreshLocale: () => void;
  showDetail: (title: string, lines: readonly string[]) => Promise<void>;
}

export interface CommandExitValue {
  restart?: boolean;
  load?: { sessionId?: string };
  messages?: AgentNS.Message[];
  sessionId?: string;
  initialInput?: string;
  initialAssetIds?: string[];
  notice?: string;
  backToConnect?: string;
}

export interface CommandContext extends ChatCommandHost {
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

const ASSET_ID_KEY = "__asset_id";

function referencedAssetCount(messages: readonly { content?: unknown }[]): number {
  const ids = new Set<string>();
  for (const message of messages) {
    const content = message.content;
    if (!Array.isArray(content)) continue;
    for (const section of content as Record<string, unknown>[]) {
      const assetId = section[ASSET_ID_KEY];
      if (typeof assetId === "string") ids.add(assetId);
    }
  }
  return ids.size;
}

const cmdNew: CommandHandler = async ({ newSession, exit }) => {
  const sessionId = await newSession();
  exit({ load: { sessionId }, notice: t("cmd.new.started") });
};

async function listSessionsEverywhere(api: HostConnection["api"]): Promise<SessionSnapshot[]> {
  return (await sessionsWithWorkspace(api)).map((item) => item.session);
}

interface SessionWithWorkspace {
  session: SessionSnapshot;
  workspaceName: string;
}

async function sessionsWithWorkspace(api: HostConnection["api"]): Promise<SessionWithWorkspace[]> {
  const workspaces = await api.workspace.list.query();
  const perWorkspace = await Promise.all(
    workspaces.map(async (workspace) => ({
      workspace,
      sessions: await api.session.list.query({ workspaceId: workspace.id }),
    })),
  );
  return perWorkspace
    .flatMap(({ workspace, sessions }) =>
      sessions.map((session) => ({ session, workspaceName: workspace.name })),
    )
    .sort(
      (a, b) =>
        Number(b.session.pinned) - Number(a.session.pinned) ||
        b.session.updatedAt - a.session.updatedAt,
    );
}

export type GoneHost = Pick<ChatCommandHost, "api" | "notice" | "exit">;

export interface AfterGone {
  gone: readonly string[];
  scope: { workspaceId: string } | "anywhere";
  notice: string;
  emptyHint: string;
  whenEmpty: "connect" | "stay";
}

export async function moveAfterGone(host: GoneHost, after: AfterGone): Promise<void> {
  const rows =
    after.scope === "anywhere"
      ? await listSessionsEverywhere(host.api)
      : await host.api.session.list.query({ workspaceId: after.scope.workspaceId });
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

const cmdLoad: CommandHandler = async ({ session, api, push, args, exit, pick }) => {
  const allWorkspaces = args.some((arg) => arg === "--all" || arg === "-a");
  const sessions = allWorkspaces
    ? await listSessionsEverywhere(api)
    : await api.session.list.query({ workspaceId: session.workspaceId });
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
  const choice = await pick(title, allItems);
  if (choice == null) {
    push(t("cmd.load.cancelled"));
    return;
  }
  exit({ load: { sessionId: choice } });
};

interface SessionListRow {
  session: SessionSnapshot;
  workspaceName: string | null;
  live: LiveSession | null;
}

const cmdSessions: CommandHandler = async ({
  session,
  api,
  liveSessions,
  push,
  pick,
  exit,
  args,
}) => {
  const currentId = session.sessionId;
  const allWorkspaces = args.some((arg) => arg === "--all" || arg === "-a");
  const live = new Map(liveSessions.map((item) => [item.sessionId, item]));
  const listed: SessionListRow[] = allWorkspaces
    ? (await sessionsWithWorkspace(api)).map((item) => ({
        session: item.session,
        workspaceName: item.workspaceName,
        live: live.get(item.session.id) ?? null,
      }))
    : (await api.session.list.query({ workspaceId: session.workspaceId })).map((row) => ({
        session: row,
        workspaceName: null,
        live: live.get(row.id) ?? null,
      }));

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
  const choice = await pick(t("cmd.sessions.title"), items);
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
  if (row.live !== null) parts.push(...activityHint(row.live));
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

function activityHint(live: LiveSession): string[] {
  const parts: string[] = [];
  if (live.alive === false) parts.push(t("cmd.sessions.dead"));
  else if (live.status === "working") parts.push(live.phaseText ?? t("cmd.sessions.working"));
  else if (live.status === "queued") parts.push(t("cmd.sessions.queued"));
  else if (live.status === "idle") parts.push(t("cmd.sessions.idle"));
  if (live.inboxPending > 0) parts.push(t("cmd.sessions.inboxPending", { n: live.inboxPending }));
  return parts;
}

function sessionLabel(session: Pick<SessionSnapshot, "name" | "nameSource" | "createdAt">): string {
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
  ctx: Pick<CommandContext, "session" | "workspaceHost" | "push" | "logger">,
  workspace: WorkspaceSnapshot,
): Promise<void> {
  ctx.session.selectWorkspace(workspace.id);
  await rememberWorkspace(ctx.workspaceHost, workspace.id, ctx.logger);
  ctx.push(t("cmd.ws.switched", { name: workspace.name, path: workspace.folder.cwd }));
}

async function cmdWsDelete(
  ctx: Pick<
    ChatCommandHost,
    "api" | "session" | "notice" | "pick" | "exit" | "dropSession" | "expectOwnRemoval"
  > & {
    typed: string;
  },
): Promise<void> {
  const { api, session, notice, pick, exit, dropSession, expectOwnRemoval, typed } = ctx;

  if (typed === "") {
    notice(t("cmd.ws.deleteUsage"), "error");
    return;
  }
  const workspaces = await listWorkspaces({ api });
  const target =
    workspaces.find((workspace) => workspace.id === typed) ??
    workspaces.find((workspace) => workspace.name === typed);
  if (target === undefined) {
    notice(t("cmd.ws.deleteUnknown", { arg: typed }), "error");
    return;
  }

  const sessions = await api.session.list.query({ workspaceId: target.id });

  const choice = await pick(
    t("cmd.ws.deleteTitle", {
      name: target.name,
      path: target.folder.cwd,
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

  const doneOwnRemoval = expectOwnRemoval();
  try {
    const removed = await api.workspace.delete.mutate({ workspaceId: target.id });

    for (const sessionId of removed.sessions) dropSession(sessionId);

    const done = t("cmd.ws.deleteDone", {
      name: target.name,
      sessions: removed.sessions.length,
      path: target.folder.cwd,
    });

    if (session.workspaceId !== target.id) {
      notice(done);
      return;
    }
    await moveAfterGone(
      { api, notice, exit },
      {
        gone: removed.sessions,
        scope: "anywhere",
        notice: done,
        emptyHint: t("cmd.ws.deleteNoSessionLeft"),
        whenEmpty: "connect",
      },
    );
  } finally {
    doneOwnRemoval();
  }
}

const cmdWs: CommandHandler = async ({
  session,
  workspaceHost,
  args,
  push,
  pick,
  logger,
  api,
  exit,
  dropSession,
  expectOwnRemoval,
}) => {
  const connection = { api };
  const sub = args[0]?.toLowerCase();

  if (sub === "delete") {
    await cmdWsDelete({
      api,
      session,
      notice: push,
      pick,
      exit,
      dropSession,
      expectOwnRemoval,
      typed: args.slice(1).join(" ").trim(),
    });
    return;
  }

  if (sub === "new") {
    const typed = args.slice(1).join(" ").trim();
    if (typed === "" && !workspaceHost.local) {
      push(t("cmd.ws.newNeedsPath"), "error");
      return;
    }
    const workspace = await useOrRegisterWorkspace(
      connection,
      typed === "" ? process.cwd() : typed,
    );
    await enterWorkspaceBy({ session, workspaceHost, push, logger }, workspace);
    return;
  }

  if (sub !== undefined) {
    push(t("cmd.ws.unknownArg", { arg: args[0]! }), "error");
    return;
  }

  const workspaces = await listWorkspaces(connection);
  if (workspaces.length === 0) {
    push(t("cmd.ws.none"), "error");
    push(t(workspaceHost.local ? "cmd.ws.newHintLocal" : "cmd.ws.newHintRemote"));
    return;
  }
  const items: SelectItem<string>[] = workspaces.map((workspace) => ({
    label: `${workspace.name}${workspace.id === session.currentWorkspaceId ? t("common.current") : ""}`,
    value: workspace.id,
    hint: workspaceHint(workspace),
  }));
  const title = t("cmd.ws.title");
  const choice = await pick(title, items);
  if (choice == null) {
    push(t("cmd.ws.cancelled"));
    return;
  }
  const chosen = workspaces.find((workspace) => workspace.id === choice);
  if (!chosen) return;
  await enterWorkspaceBy({ session, workspaceHost, push, logger }, chosen);
};

const cmdPin: CommandHandler = async ({ session, api, push, args }) => {
  const raw = args[0]?.toLowerCase();
  if (raw !== undefined && raw !== "on" && raw !== "off") {
    push(t("cmd.pin.unknown", { value: raw }), "error");
    return;
  }
  let pinned = raw === "on";
  if (raw === undefined) {
    const current = await api.session.open.query({ sessionId: session.sessionId });
    pinned = !current.session.pinned;
  }
  const { session: updated } = await api.session.pin.mutate({
    sessionId: session.sessionId,
    pinned,
  });
  push(t(updated.pinned ? "cmd.pin.done" : "cmd.pin.undone", { name: updated.name }));
};

const cmdBack: CommandHandler = async ({ session, push, exit, pick }) => {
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
  const before = session.messages.length;
  const restored: MessageInput = await session.rewind(choice);
  const removed = before - session.messages.length;
  exit({
    restart: true,
    sessionId: session.sessionId,
    messages: session.messages,
    initialInput: textOf(restored.content),
    initialAssetIds: restored.assetIds ?? [],
    notice: t("cmd.back.done", { n: removed }),
  });
};

const cmdRename: CommandHandler = async ({ session, args, push }) => {
  const name = args.join(" ").trim();
  if (!name) {
    push(t("cmd.rename.usage", { name: sessionLabel(session.view) }));
    return;
  }
  await session.rename(name);
  push(t("cmd.rename.done", { name }));
};

const cmdTitle: CommandHandler = async ({ session, api, push }) => {
  const { session: row, named } = await api.session.autoTitle.mutate({
    sessionId: session.sessionId,
  });
  push(named ? t("cmd.title.done", { name: row.name }) : t("cmd.title.unchanged"));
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

const cmdFree: CommandHandler = async ({ session, push }) => {
  const cleared = await session.clearInbox();
  if (cleared > 0) push(t("cmd.free.inboxCleared", { n: cleared }));
};

const cmdConfig: CommandHandler = async ({ openWizard }) => {
  await openWizard({ kind: "menu" });
};

export type ModelScope = "session" | "agent" | "global";

export interface ModelSelection {
  scope: ModelScope;
  modelId: string | undefined;
}

const MODEL_SCOPE_FLAGS: Record<string, ModelScope> = {
  "-a": "agent",
  "--agent": "agent",
  "-g": "global",
  "--global": "global",
};

function parseModelSelection(args: readonly string[]): ModelSelection {
  const flag = args[0]?.toLowerCase();
  const scope = flag ? MODEL_SCOPE_FLAGS[flag] : undefined;
  if (!scope) return { scope: "session", modelId: args[0] };
  return { scope, modelId: args[1] };
}

function modelSourceOf(ctx: Pick<CommandContext, "session">): ModelScope {
  return ctx.session.model.source === "session" ? "session" : "agent";
}

const cmdModel: CommandHandler = async ({ session, api, push, args, pick, ensureKey }) => {
  const { config } = await api.config.get.query();
  const models = config.models;
  if (models.length === 0) {
    push(t("cmd.model.noModels"), "error");
    return;
  }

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
    const level = t(`cmd.model.scope.${modelSourceOf({ session })}`);

    const current = models.find((model) => model.id === session.modelId);
    const byEndpoint = new Map<string, typeof models>();
    for (const model of models) {
      const bucket = byEndpoint.get(model.endpointId);
      if (bucket === undefined) byEndpoint.set(model.endpointId, [model]);
      else bucket.push(model);
    }
    const endpointIds = [
      ...config.endpoints.map((endpoint) => endpoint.id).filter((id) => byEndpoint.has(id)),
      ...[...byEndpoint.keys()].filter((id) => !config.endpoints.some((e) => e.id === id)),
    ];
    const endpointName = new Map(config.endpoints.map((endpoint) => [endpoint.id, endpoint.name]));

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

    const items: SelectItem<string>[] = (byEndpoint.get(pickedEndpoint) ?? []).map((model) => ({
      label: model.id === session.modelId ? `${model.name}${t("common.current")}` : model.name,
      value: model.id,
      hint: model.id,
    }));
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

  const currentOfScope = async (): Promise<string | null | undefined> => {
    if (selection.scope === "session") return session.modelId;
    if (selection.scope === "global") return config.defaultModel;
    const { definition } = await api.config.agents.get.query({ agentId: session.agentId });
    return definition.modelId;
  };
  if (chosen === (await currentOfScope())) {
    const alreadyScope =
      selection.scope === "session"
        ? t(`cmd.model.scope.${modelSourceOf({ session })}`)
        : scopeName;
    push(t("cmd.model.already", { scope: alreadyScope, id: chosen }));
    return;
  }

  const target = models.find((model) => model.id === chosen)!;
  const credential = resolveCredential(config, target.id);
  if (credential && !credential.configured) {
    push(t("cmd.model.keyMissing", { endpoint: credential.endpointName }));
    const ready = await ensureKey(credential.endpointId);
    if (!ready) {
      push(
        t("cmd.model.keyCancelled", {
          model: target.name || target.id,
          endpoint: credential.endpointName,
        }),
        "error",
      );
      return;
    }
  }
  if (selection.scope === "session") {
    await session.updateModel(chosen);
    push(t("cmd.model.done", { scope: scopeName, name: target.name, id: chosen }));
    return;
  }
  if (selection.scope === "agent") {
    await api.config.agents.update.mutate({
      agentId: session.agentId,
      change: { modelId: chosen },
    });
    await session.reload();
    push(
      t("modelSwitch.summary", {
        name: target.name,
        id: chosen,
        agent: session.agentId,
        hint: t("modelSwitch.resetHint"),
      }),
    );
    return;
  }
  await api.config.defaults.update.mutate({ defaultModel: chosen });
  await session.reload();
  push(t("cmd.model.done", { scope: scopeName, name: target.name, id: chosen }));
};

type ThinkScope = "session" | "agent";

const THINK_CLEAR = "__clear__";

const cmdThink: CommandHandler = async ({ session, api, push, args, pick }) => {
  const flag = args[0]?.toLowerCase();
  const scope: ThinkScope = flag === "-a" || flag === "--agent" ? "agent" : "session";
  const direct = scope === "agent" ? args[1] : args[0];

  const snapshot = scope === "agent" ? await api.config.get.query() : null;
  const definition =
    scope === "agent"
      ? toDefinition((await api.config.agents.get.query({ agentId: session.agentId })).definition)
      : null;
  const thinking =
    snapshot && definition ? agentThinkingOf(definition, snapshot.config) : session.thinking;
  const modelId =
    definition && snapshot
      ? (definition.modelId ?? snapshot.config.defaultModel ?? session.modelId)
      : session.modelId;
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
    await session.updateThinkingLevel(next);
    push(t("effort.summarySession", { label: effortLabelText(next), model: modelLabel }));
    return;
  }
  await api.config.agents.update.mutate({
    agentId: session.agentId,
    change: { modelParams: modelParamsWithLevel(definition?.modelParams, next) },
  });
  await session.reload();
  push(
    t("effort.summary", { label: effortLabelText(next), id: session.agentId, model: modelLabel }),
  );
};

const cmdAgent: CommandHandler = async ({ session, api, push, args, pick }) => {
  const [{ config }, definitions] = await Promise.all([
    api.config.get.query(),
    api.config.agents.list.query(),
  ]);
  const list = agentListOf(definitions, config);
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

  await api.config.defaults.update.mutate({ defaultAgent: chosen });
  push(
    chosen === session.agentId
      ? t("cmd.agent.alreadyOn", { summary: check.summary })
      : check.summary,
  );
};

const cmdReload: CommandHandler = async ({ session, push }) => {
  push(reloadReceipt(await session.reload()));
};

function reloadReceipt(report: ScopeReloadReport): string {
  if (report.total === 0) return t("cmd.reload.none");
  if (report.failed.length === 0) {
    return t("cmd.reload.done", { total: report.total, refreshed: report.refreshed });
  }
  return t("cmd.reload.doneSome", {
    total: report.total,
    refreshed: report.refreshed,
    failed: report.failed.length,
    cwds: report.failed.map((item) => item.cwd).join("、"),
  });
}

const cmdMcp: CommandHandler = async ({ session, push, args, openWizard, api }) => {
  const rawScope = args[0];
  const explicit = parseMcpScope(rawScope);
  if (rawScope && !explicit) {
    push(t("cmd.mcp.unknownScope", { scope: rawScope }), "error");
    return;
  }
  let scope = explicit;
  if (scope === null) {
    const { servers } = await api.config.mcp.list.query({ workspaceId: session.workspaceId });
    scope = pickStartScope(servers);
  }
  await openWizard({ kind: "mcp", scope });
};

const cmdLang: CommandHandler = async ({ push, args, refreshLocale, api, logger }) => {
  const wanted = args[0]?.toLowerCase();
  const picked = SUPPORTED_LOCALES.find((locale) => locale === wanted);
  if (wanted && !picked) {
    push(t("cmd.lang.unknown", { lang: wanted }), "error");
    return;
  }
  const target = picked ?? (getLocale() === "zh" ? "en" : "zh");
  const { config } = await api.config.update.mutate({ language: target });
  const applied = normalizeLocale(config.language);
  if (!applied) return;
  await persistLocale(applied, logger);
  refreshLocale();
  push(t("notice.languageChanged"));
};

const HOST_PACKAGE = "@ai-zen/agents-host";

const cmdUpgrade: CommandHandler = async ({ api, push, exit, runNpm, pick }) => {
  const npm = runNpm ?? defaultRunNpm;

  push(t(STAGE_TEXT.resolving));
  const tags = await readDistTags(npm, HOST_PACKAGE);
  const target = tags === undefined ? undefined : pickNewest(Object.values(tags));
  if (target === undefined) {
    push(t("cmd.upgrade.tagsFailed", { pkg: HOST_PACKAGE }), "error");
    return;
  }

  const current = (await api.host.version.query()).version;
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
      installing: t(STAGE_TEXT.installing),
      starting: t(STAGE_TEXT.starting),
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
    accepted = await api.host.upgrade.mutate({ version: target });
  } catch (error: unknown) {
    push(
      t("cmd.upgrade.rejected", { version: target, error: failureText(error), current }),
      "error",
    );
    return;
  }
  exit({ backToConnect: t("cmd.upgrade.backToConnect", { version: accepted.version }) });
};

const cmdKey: CommandHandler = async ({ openKeyEditor }) => {
  await openKeyEditor();
};

function handoffCommand(
  kind: "document" | "swap",
  texts: { empty: string; started: string },
): CommandHandler {
  return async ({ session, push, args }) => {
    const raw = args[0]?.toLowerCase();
    const mode = raw === "self" || raw === "summary" ? raw : undefined;
    if (raw !== undefined && mode === undefined) {
      push(t("cmd.handoff.unknownMode", { who: raw }), "error");
      return;
    }
    if (!session.messages.some((message) => message.role === AgentNS.Role.User)) {
      push(t(texts.empty), "error");
      return;
    }
    await session.handoff(mode === undefined ? { kind } : { kind, mode });
    if (mode !== undefined) push(t(texts.started));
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

const cmdVersion: CommandHandler = async ({ push, api }) => {
  const unknown = t("cmd.version.hostUnknown");
  let host = unknown;
  let sdk = unknown;
  let core = unknown;
  try {
    const reported = await api.host.version.query();
    host = reported.version;
    sdk = reported.deps.sdk;
    core = reported.deps.core;
  } catch {}
  push(
    t("cmd.version.line", {
      cli: CLI_VERSION,
      host,
      sdk,
      core,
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

const cmdHelp: CommandHandler = async ({ push }) => {
  const lines = [t("cmd.help.title")];
  for (const hint of getCommandHints()) {
    lines.push(`  ${hint.label}  ${hint.description}`);
  }
  push(lines.join("\n"));
};

const cmdExit: CommandHandler = async ({ doExit }) => {
  await doExit();
};

const cmdDelete: CommandHandler = async ({
  session,
  api,
  push,
  pick,
  exit,
  dropSession,
  expectOwnRemoval,
}) => {
  const snapshot = await api.session.open.query({ sessionId: session.sessionId });
  const messages = snapshot.messages.length;
  const assets = referencedAssetCount(snapshot.messages);

  const choice = await pick(
    t("cmd.delete.title", { name: sessionLabel(session.view), messages, assets }),
    [
      { label: t("cmd.delete.confirm"), value: "yes" },
      { label: t("cmd.delete.cancel"), value: "no" },
    ],
  );
  if (choice !== "yes") {
    push(t("cmd.delete.cancelled"));
    return;
  }

  const doneOwnRemoval = expectOwnRemoval();
  try {
    const removed = await api.session.delete.mutate({ sessionId: session.sessionId });
    const done = t("cmd.delete.done", { messages: removed.messages, assets: removed.assets });

    dropSession(session.sessionId);

    await moveAfterGone(
      { api, notice: push, exit },
      {
        gone: [session.sessionId],
        scope: { workspaceId: session.workspaceId },
        notice: done,
        emptyHint: t("cmd.delete.noOtherSession"),
        whenEmpty: "stay",
      },
    );
  } finally {
    doneOwnRemoval();
  }
};

const cmdKill: CommandHandler = async ({ session, api, liveSessions, push, args, pick }) => {
  const typed = args.join(" ").trim();
  let target: KillCandidate;
  if (typed === "") {
    target = { id: session.sessionId, name: sessionLabel(session.view) };
  } else {
    const matched = matchSession(await killCandidates({ session, api, liveSessions }), typed);
    if ("problem" in matched) {
      push(matched.problem, "error");
      return;
    }
    target = matched.session;
  }

  const facts = await killFacts({ session, api, liveSessions }, target.id);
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

  await api.runtime.agent.kill.mutate({ sessionId: target.id });
  push(t("cmd.kill.done", { name: target.name }));
};

type KillCtx = Pick<ChatCommandHost, "session" | "api" | "liveSessions">;

interface KillCandidate {
  id: string;
  name: string;
}

async function killCandidates(ctx: KillCtx): Promise<KillCandidate[]> {
  const rows = await ctx.api.session.list.query({ workspaceId: ctx.session.workspaceId });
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
  const snapshot = await ctx.api.session.open.query({ sessionId });
  return { alive: snapshot.live !== null, pending: snapshot.inbox.length };
}

const cmdShutdown: CommandHandler = async ({ api, push, pick, exit }) => {
  const choice = await pick(t("cmd.shutdown.title"), [
    { label: t("cmd.shutdown.confirm"), value: "yes" },
    { label: t("cmd.shutdown.cancel"), value: "no" },
  ]);
  if (choice !== "yes") {
    push(t("cmd.shutdown.cancelled"));
    return;
  }
  await api.host.shutdown.mutate();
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
  if (
    commandNeedsIdle(canonical) &&
    host.session.status !== "idle" &&
    host.session.status !== null
  ) {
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
