/**
 * 同一个宿主上开着好几段会话：谁开着、谁在跑、谁没了，一份登记。
 *
 * 为什么要有这一层：一段会话归**进程**所有，一屏只是借它来看。切到别的一段之后旧那一段还在跑
 * （流还挂着、镜像还在折），进程收摊时每一段都要被 dispose 一次；而「这一段被别处删掉了」要当场摘
 * 登记 —— 不摘的话下一次切回去就指向一段已经不存在的东西，它那一条流也会留着继续推。
 *
 * 保证三件：
 *
 * 1. **一段会话只开一次**：同一个 `sessionId` 再借一次拿回同一段（不重开、不丢那一条流）。
 *    两个屏先后借同一段时听众换成后来的那一个，旧屏的 `detach` 摘不掉新屏的；
 * 2. **切走的那一段继续跑**：`detach` 只摘听众，不 dispose、也不停那一条流；
 * 3. **清单里每一行都是活值**：忙闲、死活、在忙什么、排队条数、几点开的，读的时候从会话那一面
 *    现取（{@link LiveSession} 不缓存任何一格）。
 *
 * 从不：自己存一份会话状态（一份都没有 —— 镜像在 `ChatSession` 那一侧）、替屏决定「那一段被删之后
 * 去哪儿」（交出去的只有一份 `session: null` 的快照，去哪一段是屏与命令层的事）、替宿主决定
 * 「新会话用哪个助手」（`session.create` 不指名时由宿主取 `config.defaultAgent`，见
 * `agents/packages/sdk/src/session/Sessions.ts` 的 `agentOf`：两个客户端各写一份迟早不一致）。
 *
 * ## 今天没有那条全局流
 *
 * 旧版这一层挂的是连接上那一条全局事件流（`session.removed` 从那里来，`expectOwnRemoval` 用来压住
 * 「本进程自己删的那一下」）。今天没有这条过程：一段会话一条 `session.update`，而「这一段被删掉了」
 * 就落在那条流最后一片 `_session { session: null }` 上。所以摘登记按片判
 *（见 {@link SessionRegistry.openOne}），不再有「全局流上听见一声」那一路，也不再有
 * `expectOwnRemoval` —— 本进程自己删的那一下与别处删的那一下在这一层是同一件事：行没了。
 */
import { ChatSession } from "./session.js";
import type { SessionState } from "./session.js";
import type { SessionView } from "@ai-zen/agents-sdk";
import { failureLogText } from "./failure.js";
import { phaseLine } from "./session-phase.js";
import type { HostHandles, SessionMirrorSnapshot } from "./server-client/index.js";
import { recallSession, rememberSession } from "./workspace.js";
import type { Warn } from "./workspace.js";

/**
 * 一屏要的那一路：这一段变了（每来一片、每一次动作回执之后都叫一次）。
 *
 * 就是 `ChatSession.open` 的第三个参数原样递进来 —— 那一层不会同时给两个听众，所以「这一屏在不在
 * 听」只由这一层决定（{@link SessionRegistry.detach}）。
 */
export type SessionSink = (snapshot: SessionMirrorSnapshot) => void;

/** 一段会话在清单里的那一行（`/sessions` 那一列与命令层的活动提示读的就是它） */
export interface LiveSession {
  readonly sessionId: string;
  readonly name: string | null;
  /**
   * 这一段此刻在干什么：`working` / `pending` / `idle`（旧版那一档叫 `queued`）。
   *
   * `null` 是「没有活物」或者「这一行没了」。`state_update` 的 `unknown` 也落在这一格里（见
   * `ChatSession.state`）：它是「这条路上看不到它了」，不是第三种运行态 —— 让它落进 `idle` 那一支，
   * 界面上就会画出一个叫「闲」的灯，而实际是已经看不到了。
   */
  readonly state: SessionState | null;
  readonly alive: boolean | null;
  /** 「在忙什么」那一句（`session-phase.ts` 的六阶段）；没有可说的就是 `null` */
  readonly phaseText: string | null;
  readonly inboxPending: number;
  /** 这一段建行的时刻（epoch 毫秒；旧版这一格是 ISO 串） */
  readonly createdAt: number | null;
}

/**
 * 借一段会话时说的那几格。三档三种来源，其余各格只对其中一档有意义：
 *
 * - 给了 `sessionId`：按 id 打开那一段（`session.open`），余下那几格不看；
 * - 没给 `sessionId`：在 `workspaceId` 里开一段新的（`session.create`）—— 给了 `resume` 就先试
 *   「这个项目上次打开的那一段」（读 `last-session.json`），续接不上就新开一段并说一句。
 */
export interface EnterSessionRequest {
  readonly sessionId?: string;
  readonly workspaceId?: string;
  /** 新那一段用哪个助手；不给就由宿主取配置里的默认助手 */
  readonly agentId?: string;
  /**
   * 接着这个项目上次打开的那一段聊（续接不上就新开一段，并往 `warn` 上说一句）。
   *
   * 「上次那一段」是子会话时往上走到它那个人类建的那一段（见 {@link resumeTarget}）：
   * 下一次启动落在根上，不把人扔进宿主自己另起的子会话里。
   */
  readonly resume?: boolean;
  /**
   * 打开之后写不写「上次打开的是哪一段」（`last-session.json`）。
   * `false` 是给一次性调用那一趟留的（`--save`：脚本不该挪动交互界面的续接位置，行为账 10.8）。
   */
  readonly remember?: boolean;
}

/**
 * 屏那一侧读的那六个动作（`tui/screens/chat.tsx` 的 deps 只用到这些）。
 *
 * `selectWorkspace` 也在这一份里：屏不自己记「下一段开在哪个项目」，它只把 `/ws` 选的那一格递给
 * 登记表（`nextWorkspaceId`，新会话那一层读的就是它）。屏上再写一个局部接口多要这一格，就是同一件事
 * 两处形状 —— 谁先写了谁以为自己是判据。
 */
export interface SessionHub {
  enter(request: EnterSessionRequest, sink: SessionSink): Promise<ChatSession>;
  detach(sink: SessionSink): void;
  newSegment(): Promise<string>;
  list(): readonly LiveSession[];
  drop(sessionId: string): void;
  /** `/ws` 选过别的项目之后，下一段新会话开在它里面；这一段会话自己不动（行上那一格建行之后不改） */
  selectWorkspace(workspaceId: string): void;
}

/** 一段的听众那一格：可变，因为开局那一次 `ChatSession.open` 要给一个回调而这个对象还没建出来 */
interface Channel {
  sink: SessionSink | null;
}

interface Entry {
  readonly chat: ChatSession;
  readonly channel: Channel;
}

export class SessionRegistry implements SessionHub {
  private readonly entries: Entry[] = [];
  /** 正在开的那几段（按 `sessionId`）：两屏同时 `enter` 同一段只开一次、只挂一条流 */
  private readonly opening = new Map<string, Promise<Entry>>();
  private current: Entry | null = null;
  /** `/ws` 选过别的项目之后，下一段新会话落在它里面（这一段会话自己不动） */
  private nextWorkspaceId: string | null = null;

  constructor(
    private readonly host: HostHandles,
    private readonly warn: Warn,
  ) {}

  /**
   * 启动期先把一段开好（那会儿还没哪儿在看它）：`/sessions` 与「切过去」都要它已经在登记里。
   * 屏幕后来 `enter` 同一段时拿回的是同一个对象（不重开、也不重挂流）。
   */
  async open(request: EnterSessionRequest): Promise<ChatSession> {
    const entry = await this.openEntry(request);
    this.current = entry;
    return entry.chat;
  }

  /** 一屏挂上这一段：开（或者取现成的那一段）、把听众换成它、先给它一份此刻的快照 */
  async enter(request: EnterSessionRequest, sink: SessionSink): Promise<ChatSession> {
    const entry = await this.openEntry(request);
    entry.channel.sink = sink;
    this.current = entry;
    // 屏挂上来的这一刻先给它一份：它在此之前什么都没收到过 —— 后台那些片与通知都攒在镜像里，这一份里全在
    sink(entry.chat.snapshot);
    return entry.chat;
  }

  /** 一屏走了：只摘听众（那一段照旧开着、照旧收片） */
  detach(sink: SessionSink): void {
    for (const entry of this.entries) {
      if (entry.channel.sink === sink) entry.channel.sink = null;
    }
  }

  /**
   * 开一段新的（`/new`）：在哪一个项目里由 {@link SessionRegistry.currentWorkspaceId} 说，用哪个助手
   * 由宿主定。建行之后当场把它开出来（挂上流、进登记表），切过去只是接成它的听众。
   *
   * 旧版这一句在 `alive !== true` 时先叫醒、在 `config.get` 里读默认助手再退回当前那一段的助手 ——
   * 两件都不在这里了：叫醒是 `ChatSession.open` 的事（它订不上流时会先 wake），助手由宿主定。
   */
  async newSegment(): Promise<string> {
    const current = this.current;
    if (current === null) {
      throw new Error("当前没有会话：新建会话前需要先进入一段会话");
    }
    const workspaceId = this.currentWorkspaceId;
    if (workspaceId === null) {
      throw new Error(`会话「${current.chat.sessionId}」上没有项目（那一格是空的）：新建不了会话`);
    }
    const { session } = await this.host.api["session.create"].mutate({ workspaceId });
    await this.openEntry({ sessionId: session.id });
    return session.id;
  }

  selectWorkspace(workspaceId: string): void {
    this.nextWorkspaceId = workspaceId;
  }

  /** 下一段新会话开在哪个项目：`/ws` 选过就是它，否则是当前这一段那一格；两样都没有是 `null` */
  get currentWorkspaceId(): string | null {
    return this.nextWorkspaceId ?? this.current?.chat.workspaceId ?? null;
  }

  /** 清单：每一行都是活值（读的时候现取，不缓存） */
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

  /** 摘一段（`/delete` 之后、或者那一段缺了之后）：摘登记并松手，那一条流跟着停 */
  drop(sessionId: string): void {
    const index = this.entries.findIndex((entry) => entry.chat.sessionId === sessionId);
    if (index < 0) return;
    const [entry] = this.entries.splice(index, 1);
    this.opening.delete(sessionId);
    if (entry !== undefined && this.current === entry) this.current = null;
    entry?.chat.dispose();
  }

  /** 进程收摊：每一段各 dispose 一次（收两遍也不会重复关 —— 清过之后清单是空的） */
  disposeAll(): void {
    for (const entry of this.entries.splice(0)) entry.chat.dispose();
    this.current = null;
    this.opening.clear();
  }

  /** 同一段只开一次：已经在登记里就取现成的，正在开就等那一趟 */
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
    // 开的过程里那一段就没了（`_session { session: null }` 落在 `open()` 还没返回的那一段）：这一下
    // 补摘一次 —— 上面那个回调跑到那一刻时登记里还没有这一格，`drop` 是一次空操作
    if (chat.view === null) this.drop(chat.sessionId);
    if (request.remember !== false) {
      const workspaceId = chat.workspaceId;
      if (workspaceId !== null) await rememberSession(workspaceId, chat.sessionId, this.warn);
    }
    return entry;
  }

  /** 开哪一段：按 id，或者在这个项目里新开一段（`resume` 时先试上次那一段） */
  private async openChat(request: EnterSessionRequest, channel: Channel): Promise<ChatSession> {
    if (request.sessionId !== undefined) return await this.openOne(request.sessionId, channel);

    const workspaceId = request.workspaceId;
    if (workspaceId === undefined) {
      throw new Error("尚未进入工作区：先用 /ws 选择一个工作区（远端宿主上的目录无法从本机推断）");
    }
    if (request.resume === true) {
      const remembered = await recallSession(workspaceId, this.warn);
      if (remembered !== null) {
        const target = await this.resumeTargetOf(workspaceId, remembered);
        if (target !== null) {
          try {
            return await this.openOne(target, channel);
          } catch (error) {
            // 续接不上不拦启动（照旧开一段新的），但「旧消息不见了」不能没有解释：记一句，带上原话
            this.warn(
              `没能续接上一次那一段（${target}）：${failureLogText(error)}（这次开一段新的）`,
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

  /**
   * 这一次续接该开哪一段：先问一份这个项目的行，再按 {@link resumeTarget} 判。
   *
   * 那一次问话抛了不拦启动：照旧按 `remembered` 试（试不成还是原来那条「warn + 新开」的路）。
   * 这一层不为了一格判断把启动打崩 —— 那条路本来开得了。
   */
  private async resumeTargetOf(workspaceId: string, remembered: string): Promise<string | null> {
    let rows: readonly SessionView[];
    try {
      rows = (await this.host.api["session.list"].query({ workspaceId })).sessions;
    } catch (error) {
      this.warn(
        `没能问到这个项目的会话列表（${failureLogText(error)}）：这次按记着的那一段续接（${remembered}）`,
      );
      return remembered;
    }
    return resumeTarget(rows, remembered);
  }

  private async openOne(sessionId: string, channel: Channel): Promise<ChatSession> {
    return await ChatSession.open(this.host, sessionId, (snapshot) => {
      channel.sink?.(snapshot);
      // 这一行没了（`session.delete`，别的客户端删的也算）：摘登记。交给屏的那一份快照已经出去了 ——
      // 屏按 `session === null` 收场，这一处只负责不再把它挂在登记里
      if (snapshot.session === null) this.drop(sessionId);
    });
  }
}

/**
 * 这一次「接着上次那一句聊」该开哪一段（`resume` 那一支的判据）。
 *
 * 依据是行上现成的那一格 `lineage`（`session.list` 每一行都带着，不用求宿主再加格）：`null` 是
 * 人类建的那一段，非 `null` 是那一段的子会话（值就是开它的那段会话 id）。子会话是宿主自己另起
 * 的（交接那一类），把下一次启动丢进去等于开局少看一段上下文 —— 所以向上走到根。
 *
 * 三条规则，次序就是它们的次序：
 *
 * 1. `remembered` 那一行在、且 `lineage === null` → 就开它（旧行为，一字不改）；
 * 2. 那一行在、且 `lineage !== null` → 顺着 `lineage` 往上走，走到第一个 `lineage === null` 的
 *    祖先就开它（两层以上一样走：孙 → 子 → 根）。**防环**：走过的 id 记一份，回到走过的、或者
 *    中途那一段不在这一份列表里（根被删了、或者在别的项目里）就停，落回第 3 条；
 * 3. 退回：这一份列表里**第一个** `lineage === null` 的行（次序照宿主给的那一份：置顶优先 +
 *    最后动过的倒序，所以那就是最近动过的人类会话）。一个都没有 → `null`（新开一段）。
 *
 * `remembered` 自己不在这一份列表里时返回 `remembered`：那一次 `session.list` 只是快照，那一段
 * 可能还在宿主上（或者刚被建出来）—— 照旧按原路试它，试不成还是「warn + 新开」那条老路。
 */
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
