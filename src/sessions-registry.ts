import { ChatSession } from "./session.js";
import type { SessionState } from "./session.js";
import type { SessionView } from "@ai-zen/agents-sdk";
import { failureLogText } from "./failure.js";
import { t } from "./i18n/index.js";
import { phaseLine } from "./session-phase.js";
import type { HostHandles, SessionMirrorSnapshot } from "./server-client/index.js";
import { recallSession, rememberSession } from "./workspace.js";
import type { Warn } from "./workspace.js";

export type SessionSink = (snapshot: SessionMirrorSnapshot) => void;

export interface LiveSession {
  readonly session_id: string;
  readonly name: string | null;
  readonly state: SessionState | null;
  readonly alive: boolean | null;
  readonly errored: boolean;
  readonly phaseText: string | null;
  readonly inboxPending: number;
  readonly created_at: number | null;
}

interface EnterSessionRequest {
  readonly session_id?: string;
  readonly workspace_id?: string;
  readonly agent_id?: string;
  readonly resume?: boolean;
  readonly remember?: boolean;
}

interface Channel {
  sink: SessionSink | null;
}

interface Entry {
  readonly chat: ChatSession;
  readonly channel: Channel;
}

export class SessionRegistry {
  private readonly entries: Entry[] = [];
  private readonly opening = new Map<string, Promise<Entry>>();
  private current: Entry | null = null;
  private nextWorkspaceId: string | null = null;

  constructor(
    private readonly host: HostHandles,
    private readonly warn: Warn,
  ) {}

  async open(request: EnterSessionRequest): Promise<ChatSession> {
    const entry = await this.openEntry(request);
    this.select(entry);
    return entry.chat;
  }

  async enter(request: EnterSessionRequest, sink: SessionSink): Promise<ChatSession> {
    const entry = await this.openEntry(request);
    entry.channel.sink = sink;
    this.select(entry);
    sink(entry.chat.snapshot);
    return entry.chat;
  }

  detach(sink: SessionSink): void {
    for (const entry of this.entries) {
      if (entry.channel.sink === sink) entry.channel.sink = null;
    }
  }

  async newSegment(): Promise<string> {
    const current = this.current;
    if (current === null) {
      throw new Error(t("sessions.noCurrent"));
    }
    const workspace_id = this.currentWorkspaceId;
    if (workspace_id === null) {
      throw new Error(t("sessions.noWorkspaceOnSession", { id: current.chat.session_id }));
    }
    const { session } = await this.host.client.session.create.mutate({ workspace_id });
    await this.openEntry({ session_id: session.id });
    return session.id;
  }

  selectWorkspace(workspace_id: string): void {
    this.nextWorkspaceId = workspace_id;
  }

  get currentWorkspaceId(): string | null {
    return this.nextWorkspaceId ?? this.current?.chat.workspace_id ?? null;
  }

  list(): readonly LiveSession[] {
    return this.entries.map((entry) => {
      const chat = entry.chat;
      return {
        session_id: chat.session_id,
        name: chat.name,
        state: chat.state,
        alive: chat.alive,
        errored: chat.errored,
        phaseText: phaseLine({
          status: chat.state,
          messages: chat.messages,
          opened_message_id: chat.opened_message_id,
          handing_off: chat.handing_off,
          streamOf: (message_id) => chat.streamOf(message_id),
        }),
        inboxPending: chat.inboxPending,
        created_at: chat.created_at,
      };
    });
  }

  drop(session_id: string): void {
    const index = this.entries.findIndex((entry) => entry.chat.session_id === session_id);
    if (index < 0) return;
    const [entry] = this.entries.splice(index, 1);
    this.opening.delete(session_id);
    if (entry !== undefined && this.current === entry) this.current = null;
    entry?.chat.setAttended(false);
    entry?.chat.dispose();
  }

  disposeAll(): void {
    for (const entry of this.entries.splice(0)) entry.chat.dispose();
    this.current = null;
    this.opening.clear();
  }

  private select(entry: Entry): void {
    if (this.current === entry) return;
    this.current?.chat.setAttended(false);
    this.current = entry;
    entry.chat.setAttended(true);
  }

  private async openEntry(request: EnterSessionRequest): Promise<Entry> {
    const session_id = request.session_id;
    if (session_id !== undefined) {
      const existing = this.entries.find((entry) => entry.chat.session_id === session_id);
      if (existing !== undefined) return existing;
      const inFlight = this.opening.get(session_id);
      if (inFlight !== undefined) return await inFlight;
    }
    const opening = this.createEntry(request);
    if (session_id !== undefined) this.opening.set(session_id, opening);
    try {
      return await opening;
    } finally {
      if (session_id !== undefined) this.opening.delete(session_id);
    }
  }

  private async createEntry(request: EnterSessionRequest): Promise<Entry> {
    const channel: Channel = { sink: null };
    const chat = await this.openChat(request, channel);
    const entry: Entry = { chat, channel };
    this.entries.push(entry);
    if (chat.view === null) this.drop(chat.session_id);
    if (request.remember !== false) {
      const workspace_id = chat.workspace_id;
      if (workspace_id !== null) await rememberSession(workspace_id, chat.session_id, this.warn);
    }
    return entry;
  }

  private async openChat(request: EnterSessionRequest, channel: Channel): Promise<ChatSession> {
    if (request.session_id !== undefined) return await this.openOne(request.session_id, channel);

    const workspace_id = request.workspace_id;
    if (workspace_id === undefined) {
      throw new Error(t("sessions.noWorkspaceChosen"));
    }
    if (request.resume === true) {
      const remembered = await recallSession(workspace_id, this.warn);
      if (remembered !== null) {
        const target = await this.resumeTargetOf(workspace_id, remembered);
        if (target !== null) {
          try {
            return await this.openOne(target, channel);
          } catch (error) {
            this.warn(
              `无法续接上一次的会话（${target}）：${failureLogText(error)}（将改为新建会话）`,
            );
          }
        }
      }
    }
    const { session } = await this.host.client.session.create.mutate({
      workspace_id,
      ...(request.agent_id === undefined ? {} : { agent_id: request.agent_id }),
    });
    return await this.openOne(session.id, channel);
  }

  private async resumeTargetOf(workspace_id: string, remembered: string): Promise<string | null> {
    let rows: readonly SessionView[];
    try {
      rows = (await this.host.client.session.list.query({ workspace_id })).sessions;
    } catch (error) {
      this.warn(
        `无法获取该工作区的会话列表（${failureLogText(error)}）：将改为按已记录的会话续接（${remembered}）`,
      );
      return remembered;
    }
    return resumeTarget(rows, remembered);
  }

  private async openOne(session_id: string, channel: Channel): Promise<ChatSession> {
    return await ChatSession.open(this.host, session_id, (snapshot) => {
      channel.sink?.(snapshot);
      if (snapshot.session === null) this.drop(session_id);
    });
  }
}

function resumeTarget(rows: readonly SessionView[], remembered: string): string | null {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const own = byId.get(remembered);
  if (own === undefined) return remembered;
  if (own.lineage === null) return own.id;
  const seen = new Set<string>([own.id]);
  let cursor: string | null = own.lineage;
  while (cursor !== null) {
    if (seen.has(cursor)) break;
    seen.add(cursor);
    const row = byId.get(cursor);
    if (row === undefined) break;
    if (row.lineage === null) return row.id;
    cursor = row.lineage;
  }
  return rows.find((row) => row.lineage === null)?.id ?? null;
}
