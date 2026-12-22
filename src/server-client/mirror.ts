import type { SessionUpdate, SessionUpdateFrame, SessionWatchFrame } from "@ai-zen/agents-sdk";

type WholeMessage = Extract<SessionUpdate, { sessionUpdate: "user_message" }>["message"];

type SessionRowView = NonNullable<Extract<SessionUpdate, { sessionUpdate: "_session" }>["session"]>;

type InboxEntry = Extract<SessionUpdate, { sessionUpdate: "_inbox" }>["entries"][number];

type NoticeRow = Extract<SessionUpdate, { sessionUpdate: "_notice" }>["notice"];

type FormRow = Extract<SessionUpdate, { sessionUpdate: "_form" }>["forms"][number];

// unknown 不是第四档运行态，是「这条路上看不到它了」：别把它当空闲
export type MirrorState = Omit<
  Extract<SessionUpdate, { sessionUpdate: "state_update" }>,
  "sessionUpdate"
>;

export interface MessageStream {
  readonly text: string;
  readonly reasoning: string;
}

export type StreamEnd = { readonly kind: "lost" | "completed"; readonly cause?: unknown };

export interface SessionOpenView {
  readonly session: SessionRowView;
  readonly messages: readonly WholeMessage[];
  readonly inbox: readonly InboxEntry[];
  readonly forms?: readonly FormRow[];
}

export interface SessionMirrorSnapshot {
  readonly sessionId: string;
  readonly session: SessionRowView | null;
  readonly messages: readonly WholeMessage[];
  readonly status: MirrorState | null;
  readonly inputPaused: boolean | null;
  readonly outputPaused: boolean | null;
  readonly alive: boolean | null;
  readonly handingOff: boolean;
  readonly inbox: readonly InboxEntry[];
  readonly forms: readonly FormRow[];
  readonly notices: readonly NoticeRow[];
  readonly openRequest: string | null;
  readonly end: StreamEnd | null;
}

// 打开之前来的片先攒着、applyOpen 时按到达次序补上：不攒的话订阅与打开之间那几片就丢了
export class SessionMirror {
  private messagesValue: WholeMessage[] = [];
  private streamsValue = new Map<string, MessageStream>();
  private statusValue: MirrorState | null = null;
  private inputPausedValue: boolean | null = null;
  private outputPausedValue: boolean | null = null;
  private aliveValue: boolean | null = null;
  private handingOffValue = false;
  private inboxValue: InboxEntry[] = [];
  private formsValue: FormRow[] = [];
  private noticesValue: NoticeRow[] = [];
  private openRequestValue: string | null = null;
  private endValue: StreamEnd | null = null;
  private rowValue: SessionRowView | null = null;
  private opened = false;
  private readonly buffered: SessionUpdate[] = [];

  constructor(readonly sessionId: string) {}

  get session(): SessionRowView | null {
    return this.rowValue;
  }

  get messages(): readonly WholeMessage[] {
    return this.messagesValue;
  }

  get inbox(): readonly InboxEntry[] {
    return this.inboxValue;
  }

  get forms(): readonly FormRow[] {
    return this.formsValue;
  }

  get notices(): readonly NoticeRow[] {
    return this.noticesValue;
  }

  get status(): MirrorState | null {
    return this.statusValue;
  }

  get alive(): boolean | null {
    return this.aliveValue;
  }

  get handingOff(): boolean {
    return this.handingOffValue;
  }

  get inputPaused(): boolean | null {
    return this.inputPausedValue;
  }

  get outputPaused(): boolean | null {
    return this.outputPausedValue;
  }

  get openRequest(): string | null {
    return this.openRequestValue;
  }

  get ended(): StreamEnd | null {
    return this.endValue;
  }

  streamOf(messageId: string): MessageStream {
    return this.streamsValue.get(messageId) ?? EMPTY_STREAM;
  }

  applyOpen(view: SessionOpenView): void {
    this.messagesValue = [...view.messages];
    this.inboxValue = [...view.inbox];
    if (view.forms !== undefined) this.formsValue = [...view.forms];
    this.applyRow(view.session);
    if (this.opened) return;
    this.opened = true;
    for (const update of this.buffered.splice(0)) this.dispatch(update);
  }

  apply(frame: SessionUpdateFrame): void {
    if (frame.sessionId !== this.sessionId) return;
    if (!this.opened) {
      this.buffered.push(frame.update);
      return;
    }
    this.dispatch(frame.update);
  }

  // 流一收就要把 running 改成 unknown：不改界面会一直画「正在回答」
  end(kind: "lost" | "completed", cause?: unknown): void {
    if (this.endValue !== null) return;
    this.endValue = cause === undefined ? { kind } : { kind, cause };
    this.aliveValue = false;
    this.statusValue = kind === "lost" ? { state: "unknown" } : null;
  }

  snapshot(): SessionMirrorSnapshot {
    return {
      sessionId: this.sessionId,
      session: this.rowValue,
      messages: this.messagesValue,
      status: this.statusValue,
      inputPaused: this.inputPausedValue,
      outputPaused: this.outputPausedValue,
      alive: this.aliveValue,
      handingOff: this.handingOffValue,
      inbox: this.inboxValue,
      forms: this.formsValue,
      notices: this.noticesValue,
      openRequest: this.openRequestValue,
      end: this.endValue,
    };
  }

  private dispatch(update: SessionUpdate): void {
    switch (update.sessionUpdate) {
      case "user_message":
      case "agent_message":
        this.putMessage(update.message);
        return;
      case "agent_message_chunk":
        this.appendStream(update.messageId, "text", update.content.text);
        return;
      case "agent_thought_chunk":
        this.appendStream(update.messageId, "reasoning", update.content.text);
        return;
      case "state_update": {
        const next: MirrorState = { state: update.state };
        if (update.stopReason !== undefined) next.stopReason = update.stopReason;
        if (update.error !== undefined) next.error = update.error;
        this.statusValue = next;
        return;
      }
      case "_message_removed":
        this.removeSpan(update.messageId, update.removed);
        return;
      case "_notice":
        this.putNotice(update.notice);
        return;
      case "_handoff":
        this.handingOffValue = update.handingOff;
        return;
      case "_request_open":
        this.openRequestValue = update.messageId;
        return;
      case "_inbox":
        this.inboxValue = [...update.entries];
        return;
      case "_paused":
        if (update.side === "input") this.inputPausedValue = update.paused;
        else this.outputPausedValue = update.paused;
        return;
      case "_session":
        this.applyRow(update.session);
        return;
      case "_form":
        this.formsValue = [...update.forms];
        return;
      default: {
        // 分派表要与变体一起长：漏一个变体类型上不报错，界面只是少点东西
        const unhandled: never = update;
        throw new Error(`the mirror did not handle this event: ${JSON.stringify(unhandled)}`);
      }
    }
  }

  private putMessage(message: WholeMessage): void {
    const id = message.id;
    if (id === undefined) {
      this.messagesValue = [...this.messagesValue, message];
      return;
    }
    const index = this.messagesValue.findIndex((item) => item.id === id);
    if (index < 0) {
      this.messagesValue = [...this.messagesValue, message];
      return;
    }
    const next = [...this.messagesValue];
    next[index] = message;
    this.messagesValue = next;
  }

  private appendStream(messageId: string, side: "text" | "reasoning", text: string): void {
    const current = this.streamsValue.get(messageId) ?? EMPTY_STREAM;
    this.streamsValue.set(messageId, {
      text: side === "text" ? current.text + text : current.text,
      reasoning: side === "reasoning" ? current.reasoning + text : current.reasoning,
    });
  }

  private removeSpan(messageId: string, removed: number): void {
    const index = this.messagesValue.findIndex((item) => item.id === messageId);
    if (index < 0) return;
    const dropped = this.messagesValue.slice(index, index + removed);
    for (const message of dropped) {
      if (message.id !== undefined) this.streamsValue.delete(message.id);
    }
    this.messagesValue = [
      ...this.messagesValue.slice(0, index),
      ...this.messagesValue.slice(index + removed),
    ];
  }

  private putNotice(notice: NoticeRow): void {
    const index = this.noticesValue.findIndex((item) => item.id === notice.id);
    if (index < 0) {
      this.noticesValue = [...this.noticesValue, notice];
      return;
    }
    const next = [...this.noticesValue];
    next[index] = notice;
    this.noticesValue = next;
  }

  private applyRow(view: SessionRowView | null): void {
    if (view === null) {
      this.rowValue = null;
      this.aliveValue = false;
      this.statusValue = null;
      this.inputPausedValue = null;
      this.outputPausedValue = null;
      this.handingOffValue = false;
      this.messagesValue = [];
      this.streamsValue.clear();
      this.inboxValue = [];
      this.formsValue = [];
      this.openRequestValue = null;
      return;
    }
    this.rowValue = view;
    this.aliveValue = view.alive;
    this.handingOffValue = view.handingOff;
    this.inputPausedValue = view.inputPaused ?? null;
    this.outputPausedValue = view.outputPaused ?? null;
  }
}

const EMPTY_STREAM: MessageStream = { text: "", reasoning: "" };

export class SessionListMirror {
  private rowsValue = new Map<string, SessionRowView>();

  constructor(seed: readonly SessionRowView[] = []) {
    for (const row of seed) this.rowsValue.set(row.id, row);
  }

  get rows(): readonly SessionRowView[] {
    return [...this.rowsValue.values()];
  }

  row(sessionId: string): SessionRowView | undefined {
    return this.rowsValue.get(sessionId);
  }

  apply(frame: SessionWatchFrame): void {
    switch (frame.kind) {
      case "snapshot":
        this.rowsValue = new Map(frame.sessions.map((row) => [row.id, row]));
        return;
      case "changed":
        this.rowsValue.set(frame.session.id, frame.session);
        return;
      case "removed":
        this.rowsValue.delete(frame.sessionId);
        return;
    }
  }
}
