import { ChatSession } from "./session.js";
import type { SessionState } from "./session.js";
import type { SessionView } from "@ai-zen/agents-sdk";
import { failureLogText } from "./failure.js";
import { phaseLine } from "./session-phase.js";
import type { HostHandles, SessionMirrorSnapshot } from "./server-client/index.js";
import { recallSession, rememberSession } from "./workspace.js";
import type { Warn } from "./workspace.js";

export type SessionSink = (snapshot: SessionMirrorSnapshot) => void;

export interface LiveSession {
  readonly sessionId: string;
  readonly name: string | null;
  readonly state: SessionState | null;
  readonly alive: boolean | null;
  readonly phaseText: string | null;
  readonly inboxPending: number;
  readonly createdAt: number | null;
}

interface EnterSessionRequest {
  readonly sessionId?: string;
  readonly workspaceId?: string;
  readonly agentId?: string;
  readonly resume?: boolean;
  readonly remember?: boolean;
}

export interface SessionHub {
  enter(request: EnterSessionRequest, sink: SessionSink): Promise<ChatSession>;
  detach(sink: SessionSink): void;
  newSegment(): Promise<string>;
  list(): readonly LiveSession[];
  drop(sessionId: string): void;
  selectWorkspace(workspaceId: string): void;
}

interface Channel {
  sink: SessionSink | null;
}

interface Entry {
  readonly chat: ChatSession;
  readonly channel: Channel;
}

export class SessionRegistry implements SessionHub {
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
    this.current = entry;
    return entry.chat;
  }

  async enter(request: EnterSessionRequest, sink: SessionSink): Promise<ChatSession> {
    const entry = await this.openEntry(request);
    entry.channel.sink = sink;
    this.current = entry;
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
      throw new Error("当前没有会话：新建会话前需要先进入一个会话");
    }
    const workspaceId = this.currentWorkspaceId;
    if (workspaceId === null) {
      throw new Error(
        `会话「${current.chat.sessionId}」没有关联工作区（该字段为空），无法新建会话`,
      );
    }
    const { session } = await this.host.api["session.create"].mutate({ workspaceId });
    await this.openEntry({ sessionId: session.id });
    return session.id;
  }

  selectWorkspace(workspaceId: string): void {
    this.nextWorkspaceId = workspaceId;
  }

  get currentWorkspaceId(): string | null {
    return this.nextWorkspaceId ?? this.current?.chat.workspaceId ?? null;
  }

  list(): readonly LiveSession[] {
    return this.entries.map((entry) => {
      const chat = entry.chat;
      return {
        sessionId: chat.sessionId,
        name: chat.name,
        state: chat.state,
        alive: chat.alive,
        phaseText: phaseLine({
          status: chat.state,
          messages: chat.messages,
          openedMessageId: chat.openedMessageId,
          handingOff: chat.handingOff,
        }),
        inboxPending: chat.inboxPending,
        createdAt: chat.createdAt,
      };
    });
  }

  drop(sessionId: string): void {
    const index = this.entries.findIndex((entry) => entry.chat.sessionId === sessionId);
    if (index < 0) return;
    const [entry] = this.entries.splice(index, 1);
    this.opening.delete(sessionId);
    if (entry !== undefined && this.current === entry) this.current = null;
    entry?.chat.dispose();
  }

  disposeAll(): void {
    for (const entry of this.entries.splice(0)) entry.chat.dispose();
    this.current = null;
    this.opening.clear();
  }

  private async openEntry(request: EnterSessionRequest): Promise<Entry> {
    const sessionId = request.sessionId;
    if (sessionId !== undefined) {
      const existing = this.entries.find((entry) => entry.chat.sessionId === sessionId);
      if (existing !== undefined) return existing;
      const inFlight = this.opening.get(sessionId);
      if (inFlight !== undefined) return await inFlight;
    }
    const opening = this.createEntry(request);
    if (sessionId !== undefined) this.opening.set(sessionId, opening);
    try {
      return await opening;
    } finally {
      if (sessionId !== undefined) this.opening.delete(sessionId);
    }
  }

  private async createEntry(request: EnterSessionRequest): Promise<Entry> {
    const channel: Channel = { sink: null };
    const chat = await this.openChat(request, channel);
    const entry: Entry = { chat, channel };
    this.entries.push(entry);
    if (chat.view === null) this.drop(chat.sessionId);
    if (request.remember !== false) {
      const workspaceId = chat.workspaceId;
      if (workspaceId !== null) await rememberSession(workspaceId, chat.sessionId, this.warn);
    }
    return entry;
  }

  private async openChat(request: EnterSessionRequest, channel: Channel): Promise<ChatSession> {
    if (request.sessionId !== undefined) return await this.openOne(request.sessionId, channel);

    const workspaceId = request.workspaceId;
    if (workspaceId === undefined) {
      throw new Error("尚未进入工作区：请先使用 /ws 选择工作区（无法从本机推断远端宿主上的目录）");
    }
    if (request.resume === true) {
      const remembered = await recallSession(workspaceId, this.warn);
      if (remembered !== null) {
        const target = await this.resumeTargetOf(workspaceId, remembered);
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
    const { session } = await this.host.api["session.create"].mutate({
      workspaceId,
      ...(request.agentId === undefined ? {} : { agentId: request.agentId }),
    });
    return await this.openOne(session.id, channel);
  }

  private async resumeTargetOf(workspaceId: string, remembered: string): Promise<string | null> {
    let rows: readonly SessionView[];
    try {
      rows = (await this.host.api["session.list"].query({ workspaceId })).sessions;
    } catch (error) {
      this.warn(
        `无法获取该工作区的会话列表（${failureLogText(error)}）：将改为按已记录的会话续接（${remembered}）`,
      );
      return remembered;
    }
    return resumeTarget(rows, remembered);
  }

  private async openOne(sessionId: string, channel: Channel): Promise<ChatSession> {
    return await ChatSession.open(this.host, sessionId, (snapshot) => {
      channel.sink?.(snapshot);
      if (snapshot.session === null) this.drop(sessionId);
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
