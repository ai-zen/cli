import { createRemoteChatSession } from "./session.js";
import type { LogSink } from "@ai-zen/agents-logger";
import { phaseLine } from "./session-phase.js";
import type { Unsubscribe } from "./server-client/index.js";
import type {
  ChatSessionLike,
  ChatSessionNotifier,
  ChatSessionOptions,
  CreateChatSession,
  HostConnection,
  NoticeOrigin,
  NoticeTone,
  RemovedSession,
  SessionActivity,
} from "./session/types.js";

const MAX_BACKGROUND_NOTICES = 20;

type FormHandler = NonNullable<ChatSessionOptions["onForm"]>;

interface FormSlot {
  handler: FormHandler | null;
}

interface QueuedNotice {
  text: string;
  tone: NoticeTone;
  origin?: NoticeOrigin;
}

interface Entry {
  session: ChatSessionLike;
  channel: Channel;
  formSlot: FormSlot;
}

interface Channel {
  sink: ChatSessionNotifier | null;
  notices: QueuedNotice[];
}

function announce(channel: Channel, text: string, tone: NoticeTone, origin?: NoticeOrigin): void {
  if (channel.sink) {
    channel.sink.onNotice(text, tone, origin);
    return;
  }
  channel.notices.push({ text, tone, origin });
  if (channel.notices.length > MAX_BACKGROUND_NOTICES) channel.notices.shift();
}

export interface LiveSession {
  sessionId: string;
  name: string;
  status: SessionActivity | null;
  alive: boolean | null;
  phaseText: string | null;
  inboxPending: number;
  createdAt: string;
}

export interface SessionHub {
  enter(
    options: Omit<ChatSessionOptions, "connection">,
    sink: ChatSessionNotifier,
  ): Promise<ChatSessionLike>;
  detach(sink: ChatSessionNotifier): void;
  newSegment(): Promise<string>;
  list(): readonly LiveSession[];
  drop(sessionId: string): void;
  expectOwnRemoval(): () => void;
}

export class SessionRegistry implements SessionHub {
  private readonly connection: HostConnection;
  private readonly factory: CreateChatSession;
  private readonly entries: Entry[] = [];
  private readonly opening = new Map<string, Promise<Entry>>();
  private current: Entry | null = null;
  private readonly offs: Unsubscribe[] = [];
  private ownRemovals = 0;

  constructor(
    connection: HostConnection,
    logger: LogSink,
    factory: CreateChatSession = (options, notifier) =>
      createRemoteChatSession(options, notifier, logger),
  ) {
    this.connection = connection;
    this.factory = factory;
    this.offs.push(
      connection.subscribe((event) => {
        if (event.type === "session.removed") this.onRemoved(event.sessionId);
      }),
    );
  }

  async open(options: Omit<ChatSessionOptions, "connection">): Promise<ChatSessionLike> {
    const entry = await this.openEntry(options);
    this.current = entry;
    return entry.session;
  }

  async enter(
    options: Omit<ChatSessionOptions, "connection">,
    sink: ChatSessionNotifier,
  ): Promise<ChatSessionLike> {
    const entry = await this.openEntry(options);
    if (options.onForm) entry.formSlot.handler = options.onForm;
    entry.channel.sink = sink;
    this.current = entry;
    for (const notice of entry.channel.notices.splice(0)) {
      sink.onNotice(notice.text, notice.tone, notice.origin);
    }
    return entry.session;
  }

  detach(sink: ChatSessionNotifier): void {
    for (const entry of this.entries) {
      if (entry.channel.sink !== sink) continue;
      entry.channel.sink = null;
      entry.formSlot.handler = null;
    }
  }

  async newSegment(): Promise<string> {
    const current = this.current;
    if (!current) {
      throw new Error("还没有会话：先进入一段会话再开新的");
    }
    const agentId = await this.defaultAgentIdFor(current.session.agentId, (text, tone) =>
      announce(current.channel, text, tone),
    );
    const { session } = await this.connection.api.session.create.mutate({
      workspaceId: current.session.currentWorkspaceId,
      agentId,
    });
    await this.openEntry({ sessionId: session.id });
    return session.id;
  }

  private async defaultAgentIdFor(
    fallback: string,
    tell: (text: string, tone: NoticeTone) => void,
  ): Promise<string> {
    try {
      const { config } = await this.connection.api.config.get.query();
      return config.defaultAgent ?? fallback;
    } catch (error) {
      tell(
        `默认助手问不到，这一段按当前用的助手开：${error instanceof Error ? error.message : String(error)}`,
        "warn",
      );
      return fallback;
    }
  }

  list(): readonly LiveSession[] {
    return this.entries.map((entry) => ({
      sessionId: entry.session.sessionId,
      name: entry.session.name,
      status: entry.session.status,
      alive: entry.session.alive,
      phaseText: phaseLine({
        status: entry.session.status,
        messages: entry.session.messages,
        openedMessageId: entry.session.openedMessageId,
        handingOff: entry.session.handoffSince !== null,
      }),
      inboxPending: entry.session.inboxPending,
      createdAt: new Date(entry.session.view.createdAt).toISOString(),
    }));
  }

  drop(sessionId: string): void {
    const index = this.entries.findIndex((entry) => entry.session.sessionId === sessionId);
    if (index < 0) return;
    const [entry] = this.entries.splice(index, 1);
    this.opening.delete(sessionId);
    if (entry !== undefined && this.current === entry) this.current = null;
    entry?.session.dispose();
  }

  private onRemoved(sessionId: string): void {
    const entry = this.entries.find((item) => item.session.sessionId === sessionId);
    if (entry === undefined) return;
    const wasCurrent = this.current === entry;
    const sink = entry.channel.sink;
    const removed: RemovedSession = {
      sessionId,
      workspaceId: entry.session.workspaceId,
    };
    this.drop(sessionId);
    if (!wasCurrent || this.ownRemovals > 0) return;
    sink?.onRemoved?.(removed);
  }

  expectOwnRemoval(): () => void {
    this.ownRemovals += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.ownRemovals -= 1;
    };
  }

  disposeAll(): void {
    for (const off of this.offs.splice(0)) off();
    for (const entry of this.entries.splice(0)) entry.session.dispose();
    this.current = null;
    this.opening.clear();
    this.ownRemovals = 0;
  }

  private async openEntry(options: Omit<ChatSessionOptions, "connection">): Promise<Entry> {
    const sessionId = options.sessionId;
    if (sessionId !== undefined) {
      const existing = this.entries.find((entry) => entry.session.sessionId === sessionId);
      if (existing) return existing;
      const inFlight = this.opening.get(sessionId);
      if (inFlight) return await inFlight;
    }

    const opening = this.createEntry(options);
    if (sessionId !== undefined) this.opening.set(sessionId, opening);
    try {
      return await opening;
    } finally {
      if (sessionId !== undefined) this.opening.delete(sessionId);
    }
  }

  private async createEntry(options: Omit<ChatSessionOptions, "connection">): Promise<Entry> {
    const channel: Channel = { sink: null, notices: [] };
    const notifier: ChatSessionNotifier = {
      onChange: (immediate) => channel.sink?.onChange(immediate),
      onNotice: (text, tone, origin) => announce(channel, text, tone, origin),
    };
    const formSlot: FormSlot = { handler: null };
    const session = await this.factory(
      {
        ...options,
        connection: this.connection,
        onForm: async (request) => (formSlot.handler ? await formSlot.handler(request) : null),
      },
      notifier,
    );
    const entry: Entry = { session, channel, formSlot };
    this.entries.push(entry);
    return entry;
  }
}
