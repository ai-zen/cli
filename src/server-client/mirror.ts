/**
 * 一条 `session.update` 流折成界面要读的那份状态：这一段会话此刻长什么样。
 *
 * 为什么需要这一层：流上的十四个变体各自说一件小事（来了一句话、正文又多了两个字、闸翻了一下），
 * 而界面每次重画要的是**一整份**状态。让每个组件自己去攒那几份副本，就会有五处各自记着「哪几条
 * 消息」「谁在跑」，其中一处漏掉一片之后没人查得出来 —— 界面只是少了一行。
 *
 * 这一层的读法只有一条铁律：**片说的是事实，不是补丁**。凡是整份来的（整条消息、整份排队区、
 * 整张表、整段会话行），就整份换掉，不按「哪几格动过」去猜；凡是增量来的（正文与推理那两路片段），
 * 就照次序拼起来。弄反了两种读法，症状都是「界面上的东西比宿主少一点」，而且不报错。
 *
 * 十四个变体各改哪一格，逐条写在 {@link SessionMirror.apply} 那个分派里 —— 那张表就是这一册契约
 * （`packages/sdk/src/session/updates.ts` 是变体的唯一声明）落在客户端的那一份。
 *
 * 两条流、两个镜像：
 * - `session.update` 是「订了这一段的人」那一条，一份 {@link SessionMirror} 折一段；
 * - `session.watch` 是「看着整张表的人」那一条（列表页），一份 {@link SessionListMirror} 折整张表。
 * 两条流不互相派生（SDK 那边写着为什么），所以这里也是两份读法。
 */
import type { SessionUpdate, SessionUpdateFrame, SessionWatchFrame } from "@ai-zen/agents-sdk";

/**
 * 线上那一条整消息：`user_message` 与 `agent_message` 的载荷，也是 `session.open` / `session.history`
 * 里的一行。
 *
 * 从变体上取类型而不是从内核取（`AgentNS.Message`）：这一层读到的、要交出去的，就是线上那一份 ——
 * 另抄一份「消息长什么样」，内核给那一格加个字段时这里就悄悄少一格。
 */
type WholeMessage = Extract<SessionUpdate, { sessionUpdate: "user_message" }>["message"];

/** 会话行的整份视图（`session.list` / `_session` 那一片逐格同形），形状从变体上取，同上 */
type SessionRowView = NonNullable<Extract<SessionUpdate, { sessionUpdate: "_session" }>["session"]>;

/** 排队区里的一条（`session.inbox` 与 `_inbox` 那一片逐格同形） */
type InboxEntry = Extract<SessionUpdate, { sessionUpdate: "_inbox" }>["entries"][number];

/** 一条通知（`notice.list` 那一行） */
type NoticeRow = Extract<SessionUpdate, { sessionUpdate: "_notice" }>["notice"];

/** 一张等人填的表（`form.list` 与 `_form` 那一片逐格同形） */
type FormRow = Extract<SessionUpdate, { sessionUpdate: "_form" }>["forms"][number];

/**
 * 这一段此刻在干什么：`state_update` 那一片去掉变体名之后的那两格。
 *
 * 运行态三档（`running` / `pending` / `idle`）之外还有一个 `unknown`，它**不是一种运行态**：它是
 * 「这条路上看不到它了」（挂着的流收场了、这一段被删了、宿主没了）。所以这一格按半个联合型照样存着，
 * 读的一方要自己分：「`running` / `pending` / `idle` 是它的事实，`unknown` 是我看不见」—— 把它
 * 当第四档画出来，界面上就会出现一个叫「不知道」的状态灯。
 */
export type MirrorState = Omit<
  Extract<SessionUpdate, { sessionUpdate: "state_update" }>,
  "sessionUpdate"
>;

/** 子代理那一栏：挂在哪一次委派上，以及它手上那几条消息 */
export interface SubAgentColumn {
  /** 那次工具调用的 id（界面按它在输入框上方分页） */
  readonly toolCallId: string;
  /**
   * 委派那一次工具调用的名字（`tool_calls[].function.name`）：界面拿它当那一页的标题。
   *
   * 这一格由镜像从主那一份消息里认出来，而不是自己存一份：那一次调用与这一栏是同一件事的两头，
   * 各自存一份，撤销（`_message_removed` 把那一次调用摘掉）之后名字还挂在栏上，界面就给一条已经
   * 不在的调用画标题。认不出那一次（历史里没有它，或者那一次没有名字）就是 `null` —— 不编一个。
   */
  readonly name: string | null;
  /** 这一栏里的消息，按 `message.id` 覆盖（同一条会来好几片：出生、还在写、定稿） */
  readonly messages: readonly WholeMessage[];
  /**
   * 这一栏此刻写完了没有：最后一片 `_subagent` 带来的 `done`。
   * 一栏通常一次只写一条消息，所以这一格按栏记；一栏里先后两条的情形（委派之后再委派）这一格
   * 说的是最后那一条的状态。
   */
  readonly done: boolean;
}

/** 一栏里真正存着的那几格：`name` 不在里面，它是读的时候从消息上认出来的（见 {@link SubAgentColumn.name}） */
type StoredColumn = Omit<SubAgentColumn, "name">;

/** 正文与推理两路已经拼起来的那一段：两条增量流各拼各的，不合成一格（合成之后分不出「想完了开始说」） */
export interface MessageStream {
  /** `agent_message_chunk` 拼起来的那一段正文 */
  readonly text: string;
  /** `agent_thought_chunk` 拼起来的那一段推理 */
  readonly reasoning: string;
}

/** 这一段流是怎么收的场（`SessionMirror.end` 收到的那一格，原样留着给界面说一句话） */
export type StreamEnd = { readonly kind: "lost" | "completed"; readonly cause?: unknown };

/** `session.open` 那一次答复里本层用得上的几格 */
export interface SessionOpenView {
  /** 这一段的整行（`sessionViewSchema`） */
  readonly session: SessionRowView;
  /** 这一段的消息，整条整条的，按库里的次序 */
  readonly messages: readonly WholeMessage[];
  /** 排队区，入队次序 */
  readonly inbox: readonly InboxEntry[];
  /**
   * 这一刻挂着哪几张表（`form.list` 那一条读来的）。
   * 不给就是「还没读过」—— 与空数组不是同一件事：空数组是「读过了，没有表在等」。
   */
  readonly forms?: readonly FormRow[];
}

/** 一份快照：界面重画时读的就是它 */
export interface SessionMirrorSnapshot {
  readonly sessionId: string;
  /** 这一段的整行；`null` 是这一行已经没了（`session.delete`） */
  readonly session: SessionRowView | null;
  readonly messages: readonly WholeMessage[];
  readonly subAgents: readonly SubAgentColumn[];
  readonly status: MirrorState | null;
  /** 输入闸关着没有；`null` = 没有活物，这一格没有可答的（不是「没关」） */
  readonly inputPaused: boolean | null;
  /** 输出闸关着没有；`null` 同上 */
  readonly outputPaused: boolean | null;
  /** 这一段有没有活物；`null` = 还没人说过 */
  readonly alive: boolean | null;
  readonly handingOff: boolean;
  readonly inbox: readonly InboxEntry[];
  readonly forms: readonly FormRow[];
  readonly notices: readonly NoticeRow[];
  /**
   * 此刻已受理、等第一个字的那条回话消息的 id；`null` 是「没有在等的那一条」。
   * 与 {@link SessionMirror.streamOf} 合起来读才完整：这一格说是哪一条，那一格说吐了几个字 ——
   * 两个都空是「还在建连」，这一格有而那一格空是「受理了，等第一个 token」。
   */
  readonly openRequest: string | null;
  /** 这条流怎么收的场；`null` 是还挂着 */
  readonly end: StreamEnd | null;
}

/**
 * 一段会话的镜像：从 `session.open` 那一份起手，之后吃每一条 `session.update` 的片。
 *
 * 打开之前来的片会先攒着（订阅通常比 `session.open` 先返回：两条请求是并发发出去的，谁先回来不一定），
 * `applyOpen` 那一刻按到达次序补上 —— 不攒的话，「订阅挂上」与「打开读回」之间那几片就丢了，而丢的
 * 往往正是用户自己刚发的那一句。
 *
 * 这里会出什么错：`applyOpen` 之前就 `apply` 一堆片而没人调用 `applyOpen`，镜像会一直是空的 ——
 * 那是这一层唯一一个「什么都对、就是不显示」的坑，所以 `opened` 那一格是显式的。
 */
export class SessionMirror {
  /**
   * 这一段的消息，按门内的次序。
   * 每次改都是整份换一个新数组（不是 `push`）：界面那边按引用判「变没变」，
   * 原地改一个数组会让它看起来没变过。
   */
  private messagesValue: WholeMessage[] = [];
  private subAgentsValue = new Map<string, StoredColumn>();
  /** 正文与推理两路已经拼起来的那两段，按消息 id 存 */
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
  /** 打开过没有：没有就把片攒着（见类注释） */
  private opened = false;
  private readonly buffered: SessionUpdate[] = [];

  constructor(readonly sessionId: string) {}

  get session(): SessionRowView | null {
    return this.rowValue;
  }

  get messages(): readonly WholeMessage[] {
    return this.messagesValue;
  }

  get subAgents(): readonly SubAgentColumn[] {
    if (this.subAgentsValue.size === 0) return [];
    const names = this.delegationNames();
    return [...this.subAgentsValue.values()].map((column) => ({
      ...column,
      name: names.get(column.toolCallId) ?? null,
    }));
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

  /** 某一栏子代理此刻有哪几条消息；没这一栏就是空数组（不是 `undefined`：界面上「没有」与「空」是一回事） */
  subAgent(toolCallId: string): readonly WholeMessage[] {
    return this.subAgentsValue.get(toolCallId)?.messages ?? [];
  }

  /**
   * 某条消息已经拼起来的那一段正文与推理。没有片来过就是两格空串 ——
   * 「没有片段」与「片段是空的」在界面上是同一件事（都还不显示），所以这里不给 `undefined`。
   */
  streamOf(messageId: string): MessageStream {
    return this.streamsValue.get(messageId) ?? EMPTY_STREAM;
  }

  /**
   * 打开这一段：拿 `session.open` 那一份把整份状态换掉，再把打开之前攒下的片按次序补上。
   *
   * 为什么整份换而不是「合并进去」：打开那一次是宿主那一刻的真相（消息、排队区、活物那几格一次
   * 答完），合并等于让打开之前那些片压过它 —— 而那几片本来就比它旧。
   *
   * `forms` 不给就是「还没读过表」（`session.open` 那三格不带表），此时不清空手上那几份：
   * 那不是「没有表」的证据。
   */
  applyOpen(view: SessionOpenView): void {
    this.messagesValue = [...view.messages];
    this.inboxValue = [...view.inbox];
    if (view.forms !== undefined) this.formsValue = [...view.forms];
    this.applyRow(view.session);
    if (this.opened) return;
    this.opened = true;
    // 攒着的那几片按到达次序补上：次序就是事实（消息的先后、闸翻的先后都在里面）
    for (const update of this.buffered.splice(0)) this.dispatch(update);
  }

  /**
   * 吃一片 `session.update`。不是这一段的片直接丢掉（调用方通常把一条流上的片广播给手上的每一份
   * 镜像，过滤这一道就落在这里，别让每个调用方各写一次）。
   */
  apply(frame: SessionUpdateFrame): void {
    if (frame.sessionId !== this.sessionId) return;
    if (!this.opened) {
      this.buffered.push(frame.update);
      return;
    }
    this.dispatch(frame.update);
  }

  /**
   * 这条流收场了：对端报错、对端跑完、宿主没了、或者我们自己松的手（自己松手那一次调用方不必叫 ——
   * 那一次什么都不用知道）。
   *
   * 为什么这一层要记一件事：流一收，`status` 上那个 `running` 此后不再能读成「此刻正在发生」。
   * 不改成 `unknown`（`lost` 那一支）的话，界面会一直画着「正在回答」，而那条路上一片都不会再来 ——
   * 这正是 SDK 那一侧发 `state_update: unknown` 要避免的那句话，只不过那一片要靠 ACP 入口发，
   * 命令行这一侧得自己记。
   *
   * `completed` 那一支按「没有活物」记（`status` 清空）：对端把流跑完在这套代码里只意味着这一段被
   * 关掉或删掉了，`_session` 那一片一般已经先到、把行与 `alive` 说过了；没到就是没有活物。
   */
  end(kind: "lost" | "completed", cause?: unknown): void {
    if (this.endValue !== null) return;
    this.endValue = cause === undefined ? { kind } : { kind, cause };
    this.aliveValue = false;
    this.statusValue = kind === "lost" ? { state: "unknown" } : null;
  }

  /** 整份快照：界面重画读这一份，而不是逐个 getter 读十来格（那样读到的是十几个不同的时刻） */
  snapshot(): SessionMirrorSnapshot {
    return {
      sessionId: this.sessionId,
      session: this.rowValue,
      messages: this.messagesValue,
      subAgents: this.subAgents,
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

  /**
   * 十四个变体各改哪一格。这张表就是这一层与流之间的全部契约：
   *
   * | 片 | 改哪一格 |
   * |---|---|
   * | `user_message` | `messages` 按 `message.id` 整份覆盖 |
   * | `agent_message` | 同上（同一条一轮会来好几帧：出生、还在写、定稿、改判） |
   * | `agent_message_chunk` | 那条消息的 `streams[id].text` 追加 |
   * | `agent_thought_chunk` | 那条消息的 `streams[id].reasoning` 追加 |
   * | `state_update` | `status`；`unknown` 是「看不到了」，不是第三档运行态 |
   * | `_message_removed` | `messages` 从这一条起摘 `removed` 条（跨度） |
   * | `_notice` | `notices` 按 id 覆盖（同一条通知改写也走这一片） |
   * | `_handoff` | `handingOff` |
   * | `_request_open` | `openRequest` |
   * | `_subagent` | `subAgents[toolCallId]` 里按 `message.id` 覆盖，`done` 按片记 |
   * | `_inbox` | `inbox` 整份换 |
   * | `_paused` | `inputPaused` / `outputPaused` 按 `side` |
   * | `_session` | 行整份换（`null` 是行没了），顺带那几格活物事实 |
   * | `_form` | `forms` 整份换 |
   */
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
      case "_subagent":
        this.putSubAgent(update.toolCallId, update.message, update.done);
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
        // 流上多了一个变体而这里没接：上面那个类型在这条路上退化成 `never`，这一行就编不过 ——
        // 分派表与变体必须一起长（不然症状是「界面上少了点东西」，而哪儿都不报错）
        const unhandled: never = update;
        throw new Error(`镜像没有接这一片：${JSON.stringify(unhandled)}`);
      }
    }
  }

  /**
   * 一条整消息按 `id` 整份覆盖：在就换掉那一行，不在就接到末尾。**这是 `user_message` /
   * `agent_message` 唯一正确的读法** —— 同一条消息一轮里会来好几帧（出生那一帧还没正文，定稿那一帧
   * 才有 `finish_reason` 与 `usage`，改判还会再来一帧），按到达次序追加就会把同一条消息画成四行。
   *
   * 没有 `id` 的消息（`session.history` 里那条 system 提示词就是）只能各占一行：没有身份就没法判
   * 「这一条是不是刚才那一条」，按 `undefined === undefined` 去覆盖会把两条不同的系统话压成一条。
   *
   * 这里会出什么错：把「同一帧重发」也当成一条新消息 —— 会多出一行；反过来按内容判重，两条一模一样
   * 的短回复（「好」）会被并成一条。
   */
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

  /** 增量那两路：各自往后接，不覆盖（覆盖的话画面上永远只有最后那两个 token） */
  private appendStream(messageId: string, side: "text" | "reasoning", text: string): void {
    const current = this.streamsValue.get(messageId) ?? EMPTY_STREAM;
    this.streamsValue.set(messageId, {
      text: side === "text" ? current.text + text : current.text,
      reasoning: side === "reasoning" ? current.reasoning + text : current.reasoning,
    });
  }

  /**
   * 撤回是按**跨度**来的：`messageId` 那一条起、往后 `removed` 条一起没了（一次撤回一片，被撤那条
   * 与它之后的全部都算）。
   *
   * 认不出头一条就什么都不做：那说明手里这一份根本没有那一段（比如镜像刚打开、消息还没读完），
   * 猜着摘几行只会摘掉不该摘的那几条。此时真正的修法是重新打开一次会话 —— 那是调用方的事。
   */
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

  /** 通知按 id 覆盖：同一条通知被改写（升级、追加正文）走的还是这一片 */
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

  /** 子代理那一栏：按 `toolCallId` 分栏、栏里按 `message.id` 覆盖 */
  private putSubAgent(toolCallId: string, message: WholeMessage, done: boolean): void {
    const column = this.subAgentsValue.get(toolCallId);
    const messages = column === undefined ? [] : [...column.messages];
    const index =
      message.id === undefined ? -1 : messages.findIndex((item) => item.id === message.id);
    if (index < 0) messages.push(message);
    else messages[index] = message;
    this.subAgentsValue.set(toolCallId, { toolCallId, messages, done });
  }

  /**
   * 这一次委派是哪一把工具（`tool_calls[].function.name`）：主那一份消息里认出来的。
   *
   * 认的是**手上这份消息**，不是某一片里带过的东西：同一条调用会来好几帧（出生、还在写、定稿），
   * 而撤销那一片会把它整条摘掉 —— 读的时候现认，两条都自动成立。
   */
  private delegationNames(): Map<string, string> {
    const names = new Map<string, string>();
    for (const message of this.messagesValue) {
      for (const call of message.tool_calls ?? []) {
        if (call.id === undefined || call.function?.name === undefined) continue;
        names.set(call.id, call.function.name);
      }
    }
    return names;
  }

  /**
   * 会话的整行（`_session` 那一片，与 `session.open` 的 `session` 那一格同形）：整份换，不按哪几格
   * 动过 —— 宿主那一侧一共十来处写入口（改名、置顶、换模型、换档位、开关自动交接、两条阈值、自动
   * 起名），一处一处对下来迟早漏。
   *
   * 顺带把行上那几格活物事实搬进各自的格子（`alive` / 两道闸 / `handingOff`）：它们与行是同一件事，
   * 两处各存一份，界面就会看到「行说闲着了、状态栏还在转」。
   *
   * `null` 是**这一行已经没了**（`session.delete`）：那一段的记忆也跟着作废 —— 库里没有它了，
   * 手上这几行再画出来就是把删掉的东西又摆回屏上。
   */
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
      this.subAgentsValue.clear();
      this.inboxValue = [];
      this.formsValue = [];
      this.openRequestValue = null;
      return;
    }
    this.rowValue = view;
    this.aliveValue = view.alive;
    this.handingOffValue = view.handingOff;
    // 没有活物时那两格在线上不出现：这正是「没有可答的」，不能读成「闸开着」
    this.inputPausedValue = view.inputPaused ?? null;
    this.outputPausedValue = view.outputPaused ?? null;
  }
}

/** 一片都没有过的消息那两格：常量一份，免得每次 `streamOf` 都造一个对象（界面按引用比会更频繁地重画） */
const EMPTY_STREAM: MessageStream = { text: "", reasoning: "" };

/**
 * 整张表那份镜像：`session.watch` 的三片折成「一行一条会话」。
 *
 * 三片的读法各一句：`snapshot` 整份换（订阅那一刻的全表，次序照 `session.list`）；`changed` 按
 * `sessionId` 覆盖那一行（新来的接在末尾，已有的原地换 —— 列表页的次序不该因为改个名就跳）；
 * `removed` 摘掉那一行。
 *
 * 这一条流上的 `alive` / `queued` 是「只讲行」的形状（没活物时 `alive: false`、`queued: 0`），
 * 要真话得读那一段自己的 `session.update`（SDK 的 `session/watch.ts` 头一段写着）。所以这里只当
 * 它是「列表页那一眼」，不拿它去判某一段在不在跑。
 */
export class SessionListMirror {
  private rowsValue = new Map<string, SessionRowView>();

  constructor(seed: readonly SessionRowView[] = []) {
    for (const row of seed) this.rowsValue.set(row.id, row);
  }

  /** 此刻这张表，按到达次序（快照那一份的次序，之后新来的接在末尾） */
  get rows(): readonly SessionRowView[] {
    return [...this.rowsValue.values()];
  }

  /** 某一行；不在就是 `undefined`（删掉了，或者还没来） */
  row(sessionId: string): SessionRowView | undefined {
    return this.rowsValue.get(sessionId);
  }

  apply(frame: SessionWatchFrame): void {
    switch (frame.kind) {
      case "snapshot":
        this.rowsValue = new Map(frame.sessions.map((row) => [row.id, row]));
        return;
      case "changed":
        // `Map` 的 `set` 对已有的键保留它原来的位置：改名、置顶不该让这一行跳到表尾
        this.rowsValue.set(frame.session.id, frame.session);
        return;
      case "removed":
        this.rowsValue.delete(frame.sessionId);
        return;
    }
  }
}
