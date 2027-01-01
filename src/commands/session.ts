import { AgentNS } from "@ai-zen/agents-core";
import type { AutoHandoff, SessionView } from "@ai-zen/agents-sdk";

import { t } from "../i18n/index.js";
import type { ChatSession } from "../session.js";
import { contentText, truncate } from "../text.js";
import { isOwnUserMessage } from "../chat-history.js";
import { sessionStateTone } from "../theme.js";
import type { CommandName } from "./registry.js";
import {
  clockOf,
  confirmCommand,
  listSessionsEverywhere,
  moveAfterGone,
  rowOf,
  sessionLabel,
  type CommandHandler,
  type CommandSessionHost,
  type CommandUiHost,
} from "./context.js";
import type { CommandClient, CommandLiveSession, SelectItem } from "./types.js";

const cmdNew: CommandHandler = async ({ newSession, exit }) => {
  const session_id = await newSession();
  exit({ load: { session_id }, notice: t("cmd.new.started") });
};

interface SessionWithWorkspace {
  session: SessionView;
  workspace_name: string;
}

async function sessionsWithWorkspace(client: CommandClient): Promise<SessionWithWorkspace[]> {
  const [{ sessions }, { workspaces }] = await Promise.all([
    client.session.list.query({}),
    client.workspace.list.query(),
  ]);
  const nameOf = new Map(workspaces.map((workspace) => [workspace.id, workspace.name]));
  return sessions.map((session) => ({
    session,
    workspace_name: nameOf.get(session.workspace_id) ?? session.workspace_id,
  }));
}

interface SessionPickFilter {
  main: boolean;
  child: boolean;
  everywhere: boolean;
}

function sessionPickFilterOf(args: readonly string[]): SessionPickFilter | string {
  let main = false;
  let child = false;
  let everywhere = false;
  for (const arg of args) {
    if (!/^[msa]+$/i.test(arg)) return t("cmd.sessions.badArg", { arg });
    for (const letter of arg.toLowerCase()) {
      if (letter === "m") main = true;
      else if (letter === "s") child = true;
      else everywhere = true;
    }
  }
  if (!main && !child) main = true;
  return { main, child, everywhere };
}

function lineageWanted(row: SessionView, filter: SessionPickFilter): boolean {
  return row.lineage === null ? filter.main : filter.child;
}

const cmdLoad: CommandHandler = async ({ session, client, push, args, exit, pick }) => {
  const filter = sessionPickFilterOf(args);
  if (typeof filter === "string") {
    push(filter, "error");
    return;
  }
  const allWorkspaces = filter.everywhere;
  const sessions = (
    allWorkspaces
      ? await listSessionsEverywhere(client)
      : (await client.session.list.query({ workspace_id: rowOf(session).workspace_id })).sessions
  ).filter((row) => !row.alive && lineageWanted(row, filter));
  if (sessions.length === 0) {
    push(t("cmd.load.none"), "error");
    return;
  }
  const allItems: SelectItem<string>[] = sessions.map((item) => ({
    label: `${sessionLabel(item)}${item.id === session.session_id ? t("common.current") : ""}`,
    value: item.id,
    hint: allWorkspaces
      ? t("cmd.load.hintAll", { workspace: item.workspace_id, id: item.id })
      : item.id,
  }));
  const title = allWorkspaces ? t("cmd.load.titleAll") : t("cmd.load.titleReplacing");
  const choice = await pick(title, allItems, { initialValue: session.session_id });
  if (choice == null) {
    push(t("cmd.load.cancelled"));
    return;
  }
  exit({ load: { session_id: choice } });
};

interface SessionListRow {
  session: SessionView;
  workspace_name: string | null;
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
  const currentId = session.session_id;
  const currentWorkspaceId = rowOf(session).workspace_id;
  const filter = sessionPickFilterOf(args);
  if (typeof filter === "string") {
    push(filter, "error");
    return;
  }
  const allWorkspaces = filter.everywhere;
  const live = new Map(liveSessions.map((item) => [item.session_id, item]));
  const listed: SessionListRow[] = (
    allWorkspaces
      ? (await sessionsWithWorkspace(client)).map((item) => ({
          session: item.session,
          workspace_name: item.workspace_name,
          live: live.get(item.session.id) ?? null,
        }))
      : (await client.session.list.query({ workspace_id: currentWorkspaceId })).sessions.map(
          (row) => ({
            session: row,
            workspace_name: null,
            live: live.get(row.id) ?? null,
          }),
        )
  ).filter((row) => row.session.alive && lineageWanted(row.session, filter));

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
    tone: sessionStateTone(row.session.state, row.session.alive, row.live?.errored === true),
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
  exit({ load: { session_id: choice } });
};

function sessionHint(row: SessionListRow): string {
  const parts: string[] = [];
  if (row.session.pinned) parts.push(t("cmd.sessions.pinned"));
  parts.push(...activityHint(row));
  parts.push(shortId(row.session.id));
  parts.push(
    row.session.model_id === null
      ? t("cmd.sessions.noModel")
      : t("cmd.sessions.model", { id: row.session.model_id }),
  );
  parts.push(t("cmd.sessions.updated", { time: clockOf(row.session.updated_at) }));
  if (row.workspace_name !== null) {
    parts.push(t("cmd.sessions.workspace", { name: row.workspace_name }));
  }
  return parts.join(" · ");
}

function activityHint(row: SessionListRow): string[] {
  const parts: string[] = [];
  const { session, live } = row;
  if (session.state === "working") {
    parts.push(live?.phaseText ?? t("cmd.sessions.working"));
  } else if (session.state === "pending") parts.push(t("cmd.sessions.queued"));
  else if (session.state === "idle") parts.push(t("cmd.sessions.idle"));
  if (session.handing_off) parts.push(t("phase.handoff"));
  const pending = live !== null && live.inboxPending > 0 ? live.inboxPending : session.queued;
  if (pending > 0) parts.push(t("cmd.sessions.inboxPending", { n: pending }));
  return parts;
}

function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}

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

const AUTO_HANDOFF_MODES = ["off", "on", "smart"] as const;

const cmdAutoHandoff: CommandHandler = async ({ session, push, pick, args }) => {
  const typed = args[0]?.toLowerCase();
  const current = rowOf(session).auto_handoff;
  let mode: AutoHandoff | null;
  if (typed === undefined) {
    mode = (await pick(
      t("cmd.autoHandoff.title"),
      [
        { label: t("cmd.autoHandoff.off"), value: "off", hint: t("cmd.autoHandoff.offHint") },
        { label: t("cmd.autoHandoff.on"), value: "on", hint: t("cmd.autoHandoff.onHint") },
        { label: t("cmd.autoHandoff.smart"), value: "smart", hint: t("cmd.autoHandoff.smartHint") },
      ],
      { initialValue: current },
    )) as AutoHandoff | null;
  } else if ((AUTO_HANDOFF_MODES as readonly string[]).includes(typed)) {
    mode = typed as AutoHandoff;
  } else {
    push(t("cmd.autoHandoff.unknown", { value: typed }), "error");
    return;
  }
  if (mode === null) {
    push(t("cmd.autoHandoff.cancelled"));
    return;
  }
  await session.setAutoHandoff(mode);
  push(t("cmd.autoHandoff.done", { mode: t(`cmd.autoHandoff.${mode}`) }));
};

const cmdRevert: CommandHandler = async ({ session, push, exit, pick }) => {
  rowOf(session);
  const users = session.messages.filter(isOwnUserMessage);
  if (users.length === 0) {
    push(t("cmd.revert.empty"), "error");
    return;
  }
  const allItems: SelectItem<string>[] = users
    .map((message) => ({
      label: truncate(contentText(message.content), 60) || message.id,
      value: message.id,
    }))
    .reverse();
  const choice = await pick(t("cmd.revert.title"), allItems);
  if (choice == null) {
    push(t("cmd.revert.cancelled"));
    return;
  }
  const restored = await session.rewind(choice);
  exit({
    restart: true,
    session_id: session.session_id,
    initialInput: contentText(restored.content),
    initialAssetIds: [...restored.asset_ids],
    notice: t("cmd.revert.done", { n: restored.removed }),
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
  const outcome = await session.retitle();
  if (outcome.name !== null) {
    push(t("cmd.title.done", { name: outcome.name }));
    return;
  }
  push(t(outcome.why === "row-changed" ? "cmd.title.rowChanged" : "cmd.title.unchanged"));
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

type HandoffMode = "self" | "summary";

async function pickHandoffMode(pick: CommandUiHost["pick"]): Promise<HandoffMode | null> {
  const picked = await pick(t("cmd.handoff.modeTitle"), [
    { label: t("cmd.handoff.modeSelf"), value: "self" },
    { label: t("cmd.handoff.modeSummary"), value: "summary" },
  ]);
  return picked === "self" || picked === "summary" ? picked : null;
}

const cmdHandoff: CommandHandler = async ({ session, push, args, pick }) => {
  let mode: HandoffMode | undefined;
  for (const arg of args) {
    const token = arg.toLowerCase();
    if (token === "self" || token === "summary") {
      mode = token;
      continue;
    }
    push(t("cmd.handoff.badArg", { arg }), "error");
    return;
  }
  if (!session.messages.some((message) => message.role === AgentNS.Role.User)) {
    push(t("cmd.handoff.empty"), "error");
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
  await session.handoffStart({ mode });
  push(t("cmd.handoff.started"));
};

type KillCtx = Pick<CommandSessionHost, "client" | "liveSessions"> & { session: ChatSession };

interface KillCandidate {
  id: string;
  name: string;
}

async function killCandidates(ctx: KillCtx): Promise<KillCandidate[]> {
  const rows = (
    await ctx.client.session.list.query({ workspace_id: rowOf(ctx.session).workspace_id })
  ).sessions;
  const found = new Map<string, KillCandidate>(
    rows.map((row) => [row.id, { id: row.id, name: row.name }]),
  );
  for (const live of ctx.liveSessions) {
    if (!found.has(live.session_id))
      found.set(live.session_id, { id: live.session_id, name: live.name });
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

async function killFacts(ctx: KillCtx, session_id: string): Promise<KillFacts> {
  if (session_id === ctx.session.session_id) {
    return { alive: ctx.session.alive, pending: ctx.session.inboxPending };
  }
  const live = ctx.liveSessions.find((row) => row.session_id === session_id);
  if (live !== undefined) return { alive: live.alive, pending: live.inboxPending };
  const snapshot = await ctx.client.session.open.query({ session_id });
  return { alive: snapshot.session.alive, pending: snapshot.inbox.length };
}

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
    target = { id: session.session_id, name: sessionLabel(view) };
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

  const confirmed = await confirmCommand(
    { pick, push },
    {
      title: t("cmd.kill.title", { name: target.name, pending: facts.pending }),
      confirm: t("cmd.kill.confirm"),
      cancel: t("cmd.kill.cancel"),
      cancelled: t("cmd.kill.cancelled"),
    },
  );
  if (!confirmed) return;

  await client.session.close.mutate({ session_id: target.id });
  // 关掉的会话不再由本客户端看着：留着订阅会在流报 session-missing 时被重连自动唤醒
  dropSession(target.id);
  push(t("cmd.kill.done", { name: target.name }));
};

const DAY_MS = 86_400_000;

interface PurgeChoice {
  readonly days: number;
  readonly main: boolean;
  readonly child: boolean;
}

function deleteHistoryChoiceOf(args: readonly string[]): PurgeChoice | string {
  let days = 3;
  let main = false;
  let child = false;
  let flagged = false;
  for (const arg of args) {
    if (/^\d+$/.test(arg)) {
      const count = Number(arg);
      if (count < 1) return t("cmd.deleteHistory.badArg", { arg });
      days = count;
      continue;
    }
    if (/^[smSM]+$/.test(arg)) {
      for (const letter of arg.toLowerCase()) {
        if (letter === "s") child = true;
        else main = true;
      }
      flagged = true;
      continue;
    }
    return t("cmd.deleteHistory.badArg", { arg });
  }
  if (!flagged) child = true;
  return { days, main, child };
}

const cmdDeleteHistory: CommandHandler = async ({
  session,
  client,
  args,
  push,
  pick,
  exit,
  dropSession,
}) => {
  const choice = deleteHistoryChoiceOf(args);
  if (typeof choice === "string") {
    push(choice, "error");
    return;
  }
  const { days, main, child } = choice;
  const cutoff = Date.now() - days * DAY_MS;
  const rows = await listSessionsEverywhere(client);
  const targets = rows.filter(
    (row) =>
      row.updated_at < cutoff &&
      !row.alive &&
      lineageWanted(row, { main, child, everywhere: true }),
  );
  if (targets.length === 0) {
    push(t("cmd.deleteHistory.nothing", { days }));
    return;
  }

  const confirmed = await confirmCommand(
    { pick, push },
    {
      title: t("cmd.deleteHistory.title", { days, count: targets.length }),
      confirm: t("cmd.deleteHistory.confirm", { count: targets.length }),
      cancel: t("cmd.deleteHistory.cancel"),
      cancelled: t("cmd.deleteHistory.cancelled"),
    },
  );
  if (!confirmed) return;

  let sessions = 0;
  let messages = 0;
  let assets = 0;
  let skipped = 0;
  const gone: string[] = [];
  for (const row of targets) {
    try {
      const removed = await client.session.delete.mutate({ session_id: row.id });
      sessions += removed.session_count;
      messages += removed.message_count;
      assets += removed.asset_count;
      gone.push(row.id);
      dropSession(row.id);
    } catch {
      skipped += 1;
    }
  }

  const done = `${t("cmd.deleteHistory.done", { sessions, messages, assets })}${skipped === 0 ? "" : `\n${t("cmd.deleteHistory.skipped", { count: skipped })}`}`;
  if (!gone.includes(session.session_id)) {
    push(done);
    return;
  }
  await moveAfterGone(
    { client, notice: push, exit },
    {
      gone,
      scope: "anywhere",
      notice: done,
      emptyHint: t("cmd.deleteHistory.noOther"),
      whenEmpty: "stay",
    },
  );
};

const cmdGc: CommandHandler = async ({ client, push, args }) => {
  if (args.length > 0) {
    push(t("cmd.gc.usage"), "error");
    return;
  }
  const { reclaimed } = await client.session.gc.mutate();
  push(reclaimed > 0 ? t("cmd.gc.done", { count: reclaimed }) : t("cmd.gc.none"));
};

const cmdDelete: CommandHandler = async ({ session, client, push, pick, exit, dropSession }) => {
  const view = rowOf(session);
  const cost = await session.cost();

  const confirmed = await confirmCommand(
    { pick, push },
    {
      title: t("cmd.delete.title", {
        name: sessionLabel(view),
        messages: cost.message_count,
        assets: cost.asset_count,
      }),
      confirm: t("cmd.delete.confirm"),
      cancel: t("cmd.delete.cancel"),
      cancelled: t("cmd.delete.cancelled"),
    },
  );
  if (!confirmed) return;

  const removed = await session.remove();
  const done = t("cmd.delete.done", {
    messages: removed.message_count,
    assets: removed.asset_count,
  });

  dropSession(session.session_id);

  await moveAfterGone(
    { client, notice: push, exit },
    {
      gone: [session.session_id],
      scope: { workspace_id: view.workspace_id },
      notice: done,
      emptyHint: t("cmd.delete.noOtherSession"),
      whenEmpty: "stay",
    },
  );
};

export const sessionCommands = {
  new: cmdNew,
  load: cmdLoad,
  sessions: cmdSessions,
  pin: cmdPin,
  revert: cmdRevert,
  rename: cmdRename,
  title: cmdTitle,
  free: cmdFree,
  low: cmdLow,
  "auto-handoff": cmdAutoHandoff,
  handoff: cmdHandoff,
  kill: cmdKill,
  "delete-history": cmdDeleteHistory,
  gc: cmdGc,
  delete: cmdDelete,
} satisfies Partial<Record<CommandName, CommandHandler>>;
