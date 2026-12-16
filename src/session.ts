/**
 * 会话那一面：界面要读的那几格（读口）与要按的那几个按钮（动作），一份。
 *
 * 为什么存在：界面每次重画要的是「这一段此刻长什么样」，而流上那十四个变体各自只说一件小事（来了一句
 * 话、正文又多了两个字、闸翻了一下）。让每个组件自己去攒那几份副本，就会有五处各自记着「哪几条消息」
 * 「谁在跑」，其中一处漏掉一片之后没有谁查得出来 —— 界面只是少了一行。所以读口全部从镜像
 * （`server-client/mirror.ts`）派生，镜像上那一份就是 `session.update` 一条流折出来的全部事实；
 * 镜像上没有的格子这里也不另找一个来源。
 *
 * 保证两件：
 *
 * 1. **读一格就是读一次内存**：不发过程、不问宿主、不攒第二份。唯一的例外是 {@link ChatSession.state}
 *    那一格 —— 它在流上没有发点（理由写在那一段），本层拿镜像上现成的两格折一次，不为了它去问一次宿主。
 * 2. **动作一一落到一条过程上**，名字按界面那一侧读得懂的那面定（`send` / `abort` /
 *    `resumeInboxOutput` / `pin` / `rename` / `reload` / `listWorkspaceFiles` …）。过程名一律从
 *    `host.api[…]` 上取 —— 抄一个字符串就在编译期红。
 *
 * 从不：自己存一份状态（镜像之外没有第二份）、替宿主编一个格子（没有的就写明没有 ——
 * `dev-docs/ledger/SESSION-SURFACE.md` 那张账逐条列着「旧名字 → 今天的真形状 → 宿主今天没有哪几格」）、
 * 折掉失败（折在连接层：`openHost` 交回的调用口出自 `connectHostApi`，宿主答的那一帧、断开、裸错误
 * 都已在那边折成 `ClientError`；在这一层再折一次只会把原句与 `cause` 链埋掉）。
 *
 * ## 失败只有一种形状
 *
 * 这一层交出去的失败一律是 `ClientError`（`category` / `code` / `message`），`message` 是宿主那一句
 * 中文成品句，**直接上屏，不重拼**（重拼的那一句会把「哪一段、哪一格」丢掉，只剩「操作失败」）。
 *
 * `code === "connection_lost"` 的那一支**不吞、不重试**：重连归连接层（`connectHost` 自己按同一个地址
 * 重连），而界面要的是「连接断了」这一句 —— 吞掉它，用户看到的是一段永远停在「正在回答」的会话。
 * 这一条判断只有一处，在 {@link ChatSession.upload} 那份「一份失败不拖累其余」的接住里。
 *
 * ## 也叫醒，也订阅
 *
 * `session.open` 故意不叫醒一段会话（宿主那一侧的口径：打开是看，叫醒是另一件事），而 `session.update`
 * 只对活物有意义（它的处理函数第一行就是「没有活物就 `not-found`」）。两者挤在同一个入口上，于是
 * {@link ChatSession.attach} 得在订阅被拒时**先 wake 再订** —— 那一段代码里写着为什么、以及为什么失败
 * 是「收场」而不是「抛」。
 */
import { AgentNS, addUsage, sumUsage } from "@ai-zen/agents-core";
import { ClientError, CONNECTION_LOST_CODE, clientErrorOf } from "@ai-zen/agents-sdk";
import type {
  AssetRow,
  FormAnswer,
  SessionUpdateFrame,
  SessionView,
  SessionWireRow,
  TitleOutcome,
} from "@ai-zen/agents-sdk";
import type { HostStreamEnd } from "@ai-zen/agents-sdk/server-client";

import { SessionMirror } from "./server-client/index.js";
import type {
  HostHandles,
  MessageStream,
  SessionMirrorSnapshot,
  SubAgentColumn,
} from "./server-client/index.js";

/**
 * 这一格说的是「这一段有没有在执行」：内核那一套三档（`AgentNS.AgentState`）。
 * 有活物才有这一格 —— 一段没唤醒的会话不是「闲着」，它没有在执行。
 */
export type SessionState = "working" | "pending" | "idle";

/** 界面手上的那一张图：本机读出来的字节原样（base64）与它自报的类型 */
export interface ImageInput {
  readonly mime: string;
  readonly base64: string;
}

/** 投一句话时除了正文之外那几格：素材、别的来源、急缓、重投的幂等键 */
export interface SendOptions {
  /** 本机贴进来的图：这一层逐张上传，上去的才会进正文（没上去的收成一句 warning） */
  readonly images?: readonly ImageInput[];
  /** 已经在素材域里的那几份（撤回回填、粘贴草稿那些）：不重传，只把引用接回正文 */
  readonly assetIds?: readonly string[];
  /** `high` 在两次请求之间就能被取走，`low` 等手上这一批跑完；不给是 `high` */
  readonly priority?: "high" | "low";
  /**
   * 寄来方是谁的那个标签（定时任务就是 `cron`），原样落进对方历史里那句「这条消息来自 <label> 自动
   * 推送」；不给就是用户自己说的。写死的两档（`session` / `background`）随宿主那一格放宽一起退场了
   */
  readonly source?: string;
  /** 重投时带同一把键：同一句话不会因此多出一条消息（长度 1..255，越界是宿主那一侧的入参错） */
  readonly idempotencyKey?: string;
}

/** `send` 的答复：投进去那一条的身份，与没上去的那几份素材 */
export interface SendReceipt {
  readonly sessionId: string;
  readonly messageId: string;
  /** 每一份没上去的素材：`<文件名>：<宿主那一句>`，原样给人看 */
  readonly warnings: readonly string[];
}

/** 两道闸：不给的那一道不动（两格都不给是宿主的入参错，不是「什么都不改」） */
export interface GateOptions {
  readonly inputPaused?: boolean;
  readonly outputPaused?: boolean;
}

/** 交接这一趟怎么跑：`kind` 是动到什么程度（缺省 `swap`），`mode` 是执行者（缺省 `self`） */
export interface HandoffOptions {
  /** `document` 只写文档、记忆不动；`swap` 写完再把记忆换掉 */
  readonly kind?: "document" | "swap";
  /** `self` 这一段自己的 agent 接着写；`summary` 另起一台一次性执行体拿序列化的历史去摘 */
  readonly mode?: "self" | "summary";
}

/** 一张等人填的表、一条通知这些行的形状都从镜像那一份快照上借（形状只有 SDK 一处声明，这里不抄） */
type FormRow = SessionMirrorSnapshot["forms"][number];

/** 要交上去的一份素材：本机读出来的那几样字节 */
export interface UploadFile {
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
}

/** `upload` 的答复：上去了的那几行，与没上去的那几句（一次失败不拖累其余） */
export interface UploadOutcome {
  readonly assets: readonly AssetRow[];
  /** 每一份没上去的：`<文件名>：<宿主那一句>`，原样给人看 */
  readonly warnings: readonly string[];
}

/**
 * 排队区里那一条，界面画的就是这五格。
 *
 * `preview` 是截过的正文：线上那一格带的是**投递那一刻的正文原样**（一段话或者一组段落），宿主故意
 * 不在那边截（`agents/packages/sdk/src/session/updates.ts` 的 `inboxEntrySchema`：「怎么截是客户端
 * 的事」）。所以截在这里做一次，读的一方不必各自再写一份。
 */
export interface InboxItem {
  readonly messageId: string;
  /** 排队那一刻，epoch 毫秒 */
  readonly createdAt: number;
  readonly priority: "high" | "low";
  /** 谁说的。线上那一格缺的就是用户本人说的（内核那一格的缺省），这里折成 `{ kind: "user" }` */
  readonly source: AgentNS.MessageSource;
  /** 正文一行预览（空白折成空格，超过 120 字截断加省略号） */
  readonly preview: string;
}

/** 项目目录里的一份文件（`@` 提及那一栏的候选） */
export interface FileEntry {
  readonly path: string;
  readonly name: string;
  /**
   * 目录那一档宿主今天不报（`workspace.files` 只走文件，见 `agents/packages/sdk/src/workspace/mentions.ts`）。
   * 留着这一格是为了 `@` 那一栏的排序照旧写（它按 `kind === "directory"` 挑目录，今天一条都挑不到）。
   */
  readonly kind: "file";
}

/** 项目文件清单：还在扫，或者扫完了 */
export interface WorkspaceFiles {
  readonly state: "scanning" | "ready";
  readonly entries: readonly FileEntry[];
}

/** 一段会话。开出来之后一直跟着它，直到 `dispose()`（那之后的片不再往 `onUpdate` 上送）。 */
export class ChatSession {
  /** 镜像：`session.update` 那一条流折出来的全部事实（读口都从它派生） */
  private mirror: SessionMirror;
  /** 挂着的那一条 `session.update`；`undefined` 是还没挂上、或者已经停了 */
  private stream: { stop(): void } | undefined;
  private disposed = false;
  /**
   * 上一次 `send` 那一刻手上已经有哪几条消息（按 id）。
   *
   * `waitForReply` 要的是「那一句之后新来的东西」：拿「现在有哪几条助手消息」去判，上一轮那条已经
   * 定稿的回话会被当成这一轮的回话，于是等的人在第一个 token 到之前就放行。
   */
  private baseline: ReadonlySet<string> | null = null;
  /** 这一段里等着「有变化」的那几位（`waitForReply` 就挂在这上面） */
  private readonly waiters = new Set<() => void>();
  /** 这一次交接是从哪一刻开始被看见的（`handoffSince`）；没在交接就是 `null` */
  private handoffSinceValue: number | null = null;

  private constructor(
    private readonly api: HostHandles["api"],
    readonly sessionId: string,
    private readonly onUpdate: (snapshot: SessionMirrorSnapshot) => void,
  ) {
    this.mirror = new SessionMirror(sessionId);
  }

  /**
   * 打开这一段：读它此刻的样子、挂上它的流、把起手那两份也读回来。
   *
   * 三步的次序是有意的（见 {@link ChatSession.start}）：先整份读一次当底，再挂流，末了补那两份不在
   * `session.open` 里的东西。反过来的话，补读那几趟里发生的片会先到、又被整份读回来的旧快照压掉。
   */
  static async open(
    host: HostHandles,
    sessionId: string,
    onUpdate: (snapshot: SessionMirrorSnapshot) => void,
  ): Promise<ChatSession> {
    const session = new ChatSession(host.api, sessionId, onUpdate);
    try {
      await session.start();
    } catch (cause) {
      // 开了一半的那一段：订阅已经挂上、监听已经登记。不收拾就等于给宿主留一条没人读的流
      session.dispose();
      throw cause;
    }
    return session;
  }

  // ─────────────────────────────── 读口（全部从镜像派生） ───────────────────────────────

  /**
   * 交给渲染层读的那一份。每次现拼一个对象（`SessionMirror.snapshot()`），里面那几个数组是同一份引用
   * —— 判「变没变」要比 `messages` 那一格，不要比外层这个对象。
   */
  get snapshot(): SessionMirrorSnapshot {
    return this.mirror.snapshot();
  }

  /** 这一段的整行（旧版那一格叫 `view`）；`null` 是这一行已经没了（`session.delete` 那一片到过了） */
  get view(): SessionView | null {
    return this.mirror.session;
  }

  /**
   * 行上那几格，逐格一个读口 —— 旧界面读的就是这些名字。
   *
   * `null` 一律是「这一行没了」：`session.delete` 那一片把整行清空之后这一整排读口都是 `null`，而
   * 那一刻界面本来就要收场（那一段已经没有历史、没有排队区、再也投不进话）。
   */
  get name(): string | null {
    return this.mirror.session?.name ?? null;
  }

  /** 名字是从哪儿来的：占位名、自动起的、用户改的、交接存档 */
  get nameSource(): SessionView["nameSource"] | null {
    return this.mirror.session?.nameSource ?? null;
  }

  get pinned(): boolean | null {
    return this.mirror.session?.pinned ?? null;
  }

  get modelId(): string | null {
    return this.mirror.session?.modelId ?? null;
  }

  /** `null` 是跟随助手定义上那一档（与 `session.setModel` 里那格 `thinkingLevel: null` 同一件事） */
  get thinkingLevel(): string | null {
    return this.mirror.session?.thinkingLevel ?? null;
  }

  get agentId(): string | null {
    return this.mirror.session?.agentId ?? null;
  }

  get workspaceId(): string | null {
    return this.mirror.session?.workspaceId ?? null;
  }

  get createdAt(): number | null {
    return this.mirror.session?.createdAt ?? null;
  }

  get updatedAt(): number | null {
    return this.mirror.session?.updatedAt ?? null;
  }

  /**
   * 流上那个状态：`running` / `pending` / `idle` / `unknown`。
   *
   * 判「这一轮还在跑没有」读这一格（只有 `running` 算在跑；`pending` 是「有活压着但没在跑」）。
   * `unknown` 不是第四档运行态，是「这条路上看不到它了」（挂着的流收场了、这一段被删了、宿主没了）——
   * 把它当运行态画出来，界面上就会出现一个叫「不知道」的状态灯。
   *
   * 旧版那一格 `status` 是另一件事（`working` / `queued` / `idle`，内核的三档，这里叫 `state`）：
   * 两个名字今天分给两件事，别再对着 `session.status === "idle"` 判「能不能改模型」。
   */
  get status(): SessionMirrorSnapshot["status"] {
    return this.mirror.status;
  }

  /**
   * 这一段有没有在执行：`working`（正在跑一批）/ `pending`（这一批跑完了，队列里还压着几条）/
   * `idle`；`null` 是没有活物（或者这一行没了）。
   *
   * **这一格是折出来的，不是行上那一格。** 行上那份 `SessionView.state` 今天只在行被写的时候重发
   * （打开、改名、置顶、开跑那一次 `touch()`），批尾落成 `pending` / `idle` 那两下只叫给看整张表的
   * 人（`session.watch`），订了这一段的流上一条片都没有 —— 拿它判「此刻在不在跑」，界面会一直停在
   * `working`。所以这里拿流上那一片现折：{@link ChatSession.status} 报 `running` 就是 `working`、
   * 报 `pending` 就是 `pending`（旧版那一档叫 `queued`，内核今天叫 `pending`），其余是 `idle`。
   *
   * 最后那一手兜的是内核与流对不上的那一格：输出闸**从一开始就关着**、还没跑过任何一批时，内核报
   * `idle`，而队列里确实压着几条 —— 那才是这一格要回答的问题，所以报 `pending`。（宿主已经在流上
   * 补上 `pending` 这一档了；这一手留着是因为 `idle` 那一档仍然会在「压着但没跑」的场合出现。）
   */
  get state(): SessionState | null {
    if (this.alive !== true) return null;
    const reported = this.mirror.status?.state;
    if (reported === "running") return "working";
    if (reported === "pending") return "pending";
    return this.mirror.inbox.length > 0 ? "pending" : "idle";
  }

  /** 这一段有没有活物；`null` = 还没人说过 */
  get alive(): boolean | null {
    return this.mirror.alive;
  }

  /** 输入闸关着没有；`null` = 没有活物，这一格没有可答的（不是「没关」） */
  get inputPaused(): boolean | null {
    return this.mirror.inputPaused;
  }

  /** 输出闸关着没有；`null` 同上。关着时投进来的话不跑，排在 {@link ChatSession.inbox} 里 */
  get outputPaused(): boolean | null {
    return this.mirror.outputPaused;
  }

  /** 这一段此刻在不在交接（`_handoff` 那一片，与行上那一格同一件事） */
  get handingOff(): boolean {
    return this.mirror.handingOff;
  }

  /**
   * 这一次交接是从哪一刻开始的（epoch 毫秒）；没在交接就是 `null`。
   *
   * 这一格是**客户端记的**：宿主只报「在不在交接」这个布尔（`_handoff` 那一片，与行上那一格），没有
   * 「什么时候开始的」这个时刻。旧版那一格也是客户端记的（旧 `session.ts` 收到 `session.handoff` 那一刻
   * 写一个 ISO 串），所以这里照同一件事做，只是换成毫秒 —— 这一面其余的时刻全是毫秒（`createdAt` /
   * `updatedAt` / 排队那一条的 `createdAt`），要显示的人自己 `new Date(x)`。
   *
   * 什么时候盖：镜像上 `handingOff` 由假变真那一下（见 {@link ChatSession.notify}）。打开时就已经在交接
   * 的那一段盖的是「看见它的那一刻」—— 开始那一刻宿主本来就没交出来。
   */
  get handoffSince(): number | null {
    return this.mirror.handingOff ? this.handoffSinceValue : null;
  }

  /** 这一段的消息，按库里的次序（整条整条：正文、推理、工具调用、用量都在消息自己身上） */
  get messages(): readonly AgentNS.Message[] {
    return this.mirror.messages;
  }

  /**
   * 某条消息**已经吐出来**的那一段（正文与推理两路，各是 `agent_message_chunk` /
   * `agent_thought_chunk` 一片片拼起来的）。
   *
   * 与 {@link ChatSession.messages} 不是一件事：那一格读的是库里那一条现在长什么样，同一条消息一轮里
   * 只来几帧（出生、定稿、改判），字是一整段一跳的；这一格是一片一片长出来的。要量「这一刻每秒吐多少
   * 字」就得读这一格 —— 拿整条那一格去数，两帧之间看着一个字都没动（`session-status.ts` 的速率采样
   * 就是这么被坑过一次）。
   *
   * 一格 getter，直接委派给镜像（{@link SessionMirror.streamOf}）：这里不再攒一份、也不发过程。没有片
   * 来过的消息是两格空串（「还没有片段」与「片段是空的」在界面上是同一件事）。
   */
  streamOf(messageId: string): MessageStream {
    return this.mirror.streamOf(messageId);
  }

  /**
   * 子代理那一栏：一次委派一栏，按委派那次工具调用的 id 归位。
   *
   * 每一栏带 `name`（委派那一次工具调用的名字，界面拿它当分页标签）、`done`（这一栏写完了没有，
   * 由 `_subagent` 那一片直接报）与它手上那几条消息。旧版的 `SubAgentFact` 是另一份形状
   * （`{ toolCallId, name, state: "working" | "ended" }`，`state` 由「委派那条工具结果回来了没有」
   * 现推）：`state === "working"` 对应这里的 `done === false`。
   */
  get subAgents(): readonly SubAgentColumn[] {
    return this.mirror.subAgents;
  }

  /** 某一栏里那几条消息；没有这一栏就是空数组（界面上「没有」与「空」是一回事） */
  subAgentMessages(toolCallId: string): readonly AgentNS.Message[] {
    return this.mirror.subAgent(toolCallId);
  }

  /** 排队区，入队次序（那几句就按这个次序被取走）。条数就是「还压着几条」 */
  get inbox(): readonly InboxItem[] {
    return this.mirror.inbox.map(inboxItemOf);
  }

  /** 还压着几条 */
  get inboxPending(): number {
    return this.mirror.inbox.length;
  }

  /** 这一刻挂着哪几张等人填的表 */
  get forms(): readonly FormRow[] {
    return this.mirror.forms;
  }

  /** 这一段名下的通知（全局那几条不在这一格上，见 `start()` 的末一段） */
  get notices(): SessionMirrorSnapshot["notices"] {
    return this.mirror.notices;
  }

  /**
   * 已经受理、等第一个字的哪一条回话（旧版那一格叫 `openedMessageId`，来自 `agent.request-open`）。
   * `null` 是「没有在等的那一条」；与 `snapshot` 上那一格是同一个值。
   */
  get openedMessageId(): string | null {
    return this.mirror.openRequest;
  }

  /** 这一段已经用掉多少 token（主那一份 + 委派那一栏里没记在 `subAgentUsage` 上的那几份）；没有用量就是 `null` */
  get totalTokens(): number | null {
    const main = this.mirror.messages;
    let total = sumUsage(main);
    let seen = main.some(carriesUsage);
    // 委派那一栏的用量如果已经记在主那条工具消息的 `subAgentUsage` 上，就不要再加一遍
    const accounted = new Set<string>();
    for (const message of main) {
      if (message.subAgentUsage !== undefined && message.tool_call_id !== undefined) {
        accounted.add(message.tool_call_id);
      }
    }
    for (const column of this.mirror.subAgents) {
      if (accounted.has(column.toolCallId)) continue;
      for (const message of column.messages) {
        if (!carriesUsage(message)) continue;
        seen = true;
        if (message.usage !== undefined) total = addUsage(total, message.usage);
      }
    }
    return seen ? total.total_tokens : null;
  }

  /** 最后一条带用量的助手消息报了多少 token（状态栏「这一轮用了多少」那一格）；没有就是 `null` */
  get lastTokens(): number | null {
    const messages = this.mirror.messages;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]!;
      if (message.role !== AgentNS.Role.Assistant) continue;
      const used = message.usage?.total_tokens;
      if (typeof used === "number" && Number.isFinite(used)) return used;
    }
    return null;
  }

  // ─────────────────────────────── 动作（一一落到过程上） ───────────────────────────────

  /**
   * 说一句话（或者交一组内容段）。
   *
   * 三件事按这个次序：手上的图逐张上传（{@link ChatSession.upload}：一次失败不拖累其余，没上去的
   * 收成一句 warning 交回去，**不**让整句话发不出去）→ 拼成线上那一份正文（文字在前，随后是
   * `assetIds` 那几份，最后是这一趟刚上去的那几张）→ 投出去（`session.push`）。
   *
   * 投递只投递：这一段没醒着时是 `not-found`（宿主那一侧的口径 —— 投递不复活会话）。旧版那一句
   * 在这之前会先叫醒一次；今天叫醒是另外一条（{@link ChatSession.wake}），而 `open()` 已经把这一段
   * 叫醒过 —— 除非它被别处 `close()` 掉了，那一次要用户自己看见。
   *
   * 失败不吞：宿主那一句 `ClientError` 原样抛给调用方（旧版把失败变成一条通知、让调用方以为发出去了）。
   */
  async send(content: AgentNS.MessageContent, options: SendOptions = {}): Promise<SendReceipt> {
    const images = options.images ?? [];
    const uploaded: UploadOutcome =
      images.length === 0
        ? { assets: [], warnings: [] }
        : await this.upload(images.map(uploadFileOf));
    const assetIds = [...(options.assetIds ?? []), ...uploaded.assets.map((asset) => asset.id)];
    const sections = withAssets(content, assetIds);
    // 基线在投出去之前那一刻取：那一句之后的才算是这一轮的回话
    this.baseline = new Set(
      this.mirror.messages
        .map((message) => message.id)
        .filter((id): id is string => id !== undefined),
    );
    const receipt = await this.api["session.push"].mutate({
      sessionId: this.sessionId,
      content: sections,
      ...(options.priority === undefined ? {} : { priority: options.priority }),
      ...(options.source === undefined ? {} : { source: options.source }),
      ...(options.idempotencyKey === undefined ? {} : { idempotencyKey: options.idempotencyKey }),
    });
    return {
      sessionId: receipt.sessionId,
      messageId: receipt.messageId,
      warnings: uploaded.warnings,
    };
  }

  /**
   * 等这一轮的回话落地：`send` 那一刻之后来了新消息、状态不再是 `working`、而且没有一条还在写的
   * 助手消息。
   *
   * 为什么不是「等 `status` 回 `idle`」那一条：`state` 折出来之前的那一片 `idle` 在有些场合本来就不来
   * （输出闸关着时那一轮根本没有跑），而界面按发送之后要的是「回答写完了没有」。所以这一格按消息判。
   *
   * 没经 `send` 发过话（没有基线）就直接返回：没有在等的东西。
   */
  async waitForReply(): Promise<void> {
    for (;;) {
      // 这一段松了手（界面走了、或者换了一段）：再等下去没有谁会来叫这一声
      if (this.disposed || this.replyLanded()) return;
      await this.nextSignal();
    }
  }

  /**
   * 停这一轮。收尾那一片的 `stopReason` 是 `cancelled`（不是 `error`：这是调用方叫停的），那一条消息
   * 自己的 `status` 落成 `abort` —— 镜像里都读得到，所以这里不另记一格。
   *
   * 它顺带关掉输出闸（宿主那一侧口径：掐掉这一轮之后不自动往下取），压着的那几句等人按
   * {@link ChatSession.resumeInboxOutput}。
   */
  async abort(): Promise<void> {
    await this.api["session.cancel"].mutate({ sessionId: this.sessionId });
  }

  /**
   * 关掉这一段：活物拆掉、行与历史留着（宿主那一侧这一条叫 `session.close`，旧版叫
   * `runtime.agent.kill`）。
   *
   * 「留着」是重点：关完之后 `session.history` 照样读得到，而 `send` 从此是 `not-found`。幂等 ——
   * 已经不在的那一段也回成功（那本来就是「没有谁在跑它」）。
   */
  async close(): Promise<void> {
    await this.api["session.close"].mutate({ sessionId: this.sessionId });
  }

  /**
   * 重新叫醒这一段：`session.wake` → 手上那一份镜像换新的 → 整份重读 → 重挂那一条流。
   *
   * 为什么重读加重挂而不是只发一条 `session.wake`：那一条的回执只有 `{ sessionId, alive: true }`，
   * 补不上行、消息、排队区，而这一段被 `close()` 过之后那一条流早就收场了（`status` 停在
   * `unknown`）。`start()` 那三步正是「打开一段」那一件事，叫醒之后要做的也就是它。
   *
   * 镜像换一份新的：旧那一份记着「流收场了」（`SessionMirror.end` 只记第一次，`end` 那一格此后
   * 一直说这一段结束了），而这一段明明又跑起来了。
   */
  async wake(): Promise<void> {
    await this.api["session.wake"].mutate({ sessionId: this.sessionId });
    this.stream?.stop();
    this.stream = undefined;
    this.mirror = new SessionMirror(this.sessionId);
    this.baseline = null;
    this.handoffSinceValue = null;
    await this.start();
  }

  /**
   * 开输出闸：压着的那几句按原顺序接着被取走（调用方不必重发任何东西）。宿主那一侧这一条叫
   * `session.continue`，旧版叫 `runtime.agent.resumeInboxOutput`。
   *
   * 回执是整份视图，直接折进镜像：按完这一下界面就该显示「在跑了」，而 `_paused` 那一片要等宿主翻完
   * 闸才发（闸本来就开着时一片都没有）。
   */
  async resumeInboxOutput(): Promise<void> {
    this.applyView(await this.api["session.continue"].mutate({ sessionId: this.sessionId }));
  }

  /**
   * 两道闸。输入闸关着时不收新话（投进去的排在队里），输出闸关着时不取新活。
   *
   * 只给一道就只动那一道；两格都不给是宿主的入参错（`invalid-params`）—— 一次什么都没改的改动不该
   * 静默成功，所以这一层不替它填一个缺省。
   */
  async gates(request: GateOptions): Promise<void> {
    this.applyView(
      await this.api["session.gates"].mutate({
        sessionId: this.sessionId,
        ...(request.inputPaused === undefined ? {} : { inputPaused: request.inputPaused }),
        ...(request.outputPaused === undefined ? {} : { outputPaused: request.outputPaused }),
      }),
    );
  }

  /**
   * 换模型、换思考档位。两格都可以只给一个，但一个都不给是入参错（同上）。旧版这两件事是两条
   * （`session.updateModel` / `session.updateThinkingLevel`），今天一条。
   *
   * `thinkingLevel: null` 有明确的意思：跟随助手定义上那个档位。所以这里只在调用方真的没给时才省掉
   * 那一格 —— `undefined` 与 `null` 在这条路上不是一回事。
   */
  async setModel(request: { modelId?: string; thinkingLevel?: string | null }): Promise<void> {
    const { session } = await this.api["session.setModel"].mutate({
      sessionId: this.sessionId,
      ...(request.modelId === undefined ? {} : { modelId: request.modelId }),
      ...(request.thinkingLevel === undefined ? {} : { thinkingLevel: request.thinkingLevel }),
    });
    this.foldRow(session);
  }

  /** 改名（`session.rename`）：`nameSource` 跟着落成 `user`，此后自动起名不再碰这一段 */
  async rename(name: string): Promise<void> {
    const { session } = await this.api["session.rename"].mutate({
      sessionId: this.sessionId,
      name,
    });
    this.foldRow(session);
  }

  /**
   * 置顶。不给 `pinned` 就翻转当前那一格 —— 界面上那个开关就是这一条调用（宿主那一侧的口径，所以
   * 这里也把那格原样放过：`undefined` 不是 `false`）。
   */
  async pin(pinned?: boolean): Promise<void> {
    const { session } = await this.api["session.pin"].mutate({
      sessionId: this.sessionId,
      ...(pinned === undefined ? {} : { pinned }),
    });
    this.foldRow(session);
  }

  /**
   * 让宿主重新读一遍这一段再起一个名字（旧版那一条叫 `session.autoTitle`）。
   *
   * 回执两档：起了就是 `{ name, nameSource: "auto" }`，没起成是 `{ name: null, why }`（`why` 说的是
   * 「模型没给出能用的名字」还是「这几秒里行变了」）。**没起成不是一次失败**：名字原样留着，界面照
   * `why` 说一句就行 —— 所以这里不抛。
   *
   * 起成了就把那两格叠进镜像：`_session` 那一片不为改名字发（宿主只在订阅起手与收场发整行），等它等于
   * 永远不更新。
   */
  async retitle(): Promise<TitleOutcome> {
    const outcome = await this.api["session.retitle"].mutate({ sessionId: this.sessionId });
    if (outcome.name !== null) {
      this.foldRow({ name: outcome.name, nameSource: outcome.nameSource });
    }
    return outcome;
  }

  /**
   * 撤回到某一条自己说过的话：那一条与它之后的全部消息硬删，`content` 是那一条的正文原样（交回去填
   * 输入框），`removed` 是这一趟删掉几条。
   *
   * `assetIds` 是从那份正文里认出来的素材引用（今天正文里那一格叫 `{ type: "image", assetId }`，
   * 旧版那个本地键 `__asset_id` 已经没有了）：回填输入框时那几张图要跟着回去，界面不必自己再解一遍。
   *
   * 镜像那一侧不在这里自己摘：宿主会发一片 `_message_removed`（带 `messageId` 与 `removed` 的跨度），
   * 镜像照它摘。在这里再摘一遍就是第二次实现「哪几条算那一段」，两处迟早不一样。
   */
  async rewind(
    messageId: string,
  ): Promise<{ content: AgentNS.MessageContent; removed: number; assetIds: readonly string[] }> {
    const receipt = await this.api["session.rewind"].mutate({
      sessionId: this.sessionId,
      messageId,
    });
    return { ...receipt, assetIds: assetIdsOf(receipt.content) };
  }

  /**
   * 删之前把代价说清：几条消息、几份素材。
   *
   * `messages` 计的是账上那几行（有身份、落了库的那几条），不是镜像里那份历史 —— 历史里还有一条不落库
   * 的系统提示词，工具消息又从不落库。拿镜像的条数去对上删除的条数，`remove()` 之后账就对不上了。
   */
  async cost(): Promise<{ messages: number; assets: number }> {
    return await this.api["session.cost"].query({ sessionId: this.sessionId });
  }

  /**
   * 硬删这一段（不是 `close()` 那种「作废但留着」）。四格是这一趟各自删掉几条：消息、素材、排队区、
   * 会话行。
   *
   * 删完那一片 `_session { session: null }` 会把镜像里这一段整个清空，所以这里不自己动手；留着的那份
   * 快照如果还画在屏上，就是把删掉的东西又摆回来了。
   */
  async remove(): Promise<{ messages: number; assets: number; inbox: number; sessions: number }> {
    return await this.api["session.delete"].mutate({ sessionId: this.sessionId });
  }

  /**
   * 起一趟交接（旧版那一格叫 `session.handoff`）。回得快与交接跑得快不快无关：这一条只是「判据过了、
   * 交接态进去了」，真跑的那一趟在宿主后台（一整次模型调用）。收口看两处：`_handoff { handingOff:
   * false }` 那一片，或者 {@link ChatSession.handoffStatus}。
   *
   * 旧版那一句在 `alive !== true` 时会先叫醒一次；今天要叫醒走 {@link ChatSession.wake} —— 判据在
   * 宿主那一侧（没有活物的那一段开不了交接，它会说清是哪一条不成立）。
   */
  async handoffStart(request: HandoffOptions = {}): Promise<{ sessionId: string }> {
    return await this.api["handoff.start"].mutate({
      sessionId: this.sessionId,
      ...(request.kind === undefined ? {} : { kind: request.kind }),
      ...(request.mode === undefined ? {} : { mode: request.mode }),
    });
  }

  /**
   * 按停交接。`cancelled: false` 是一个真答复：按停的时候已经跑完了（或者根本没在跑），调用方要能分清
   * 「按停生效了」与「按晚了一步」。
   */
  async handoffCancel(): Promise<{ sessionId: string; cancelled: boolean }> {
    return await this.api["handoff.cancel"].mutate({ sessionId: this.sessionId });
  }

  /** 此刻在不在交接（宿主内存里那一格）。少这一条，按停之后没有任何办法确认生效了 */
  async handoffStatus(): Promise<{ sessionId: string; handingOff: boolean }> {
    return await this.api["handoff.status"].query({ sessionId: this.sessionId });
  }

  /**
   * 清排队区（`/free`）：还没被取走的那几条丢掉，交回条数。没有活物的那一段也真清（库里那几行就是
   * 用户看到的排队区）。
   *
   * 镜像不在这里自己清：宿主会发一片 `_inbox`（整份），照它换。在这里先清一遍就会有两个地方的
   * 「排队区此刻长什么样」。
   */
  async clearInbox(): Promise<number> {
    const { cleared } = await this.api["session.clearInbox"].mutate({ sessionId: this.sessionId });
    return cleared;
  }

  /**
   * 刷新这一段挂的那个项目（`/reload`）：按磁盘现状重读核心自己那两份（配置与定义），交回「这一趟
   * 实际看见什么」。
   *
   * 回执**与旧版那个 `{ total, refreshed, failed }` 不是同一份**：旧版那一条是整批容器的账
   * （`runtime.scope.reload`），今天这一条只对一个项目，答的是 `live` / `reread` / `errors` /
   * `sources` / `available` 与「这一趟没刷到的别的项目」（`notRefreshed`）那几格。宿主那一侧不重建
   * 会话、不中断在途那一轮、也不叫醒谁（装配是每次唤醒现算的）。
   *
   * 它一格里一个字都不折进镜像：`workspace.reload` 不写会话行，配置那几格是界面自己从 `config.get`
   * 读的（`ChatSession` 手上只有会话这一格）。
   */
  async reload(): Promise<WorkspaceReload> {
    return await this.api["workspace.reload"].mutate({ workspaceId: this.requireWorkspaceId() });
  }

  /**
   * 项目目录里的文件清单（`@` 提及那一栏的候选）：`workspace.files`，一次最多 500 条、只有文件。
   *
   * 旧版还回一档 `unavailable`（没项目、或者读失败时给一个空清单 + 一条通知）。今天那两样都不是
   * 「一个清单」：没有项目是这一行没了（{@link ChatSession.requireWorkspaceId} 抛一句），读失败是
   * `ClientError` 原样抛 —— 调用方要 `catch`（旧 `chat.tsx` 那一处就是这么写的）。
   */
  async listWorkspaceFiles(query = ""): Promise<WorkspaceFiles> {
    const listed = await this.api["workspace.files"].query({
      workspaceId: this.requireWorkspaceId(),
      ...(query === "" ? {} : { query }),
    });
    if (listed.state === "scanning") return { state: "scanning", entries: [] };
    return { state: "ready", entries: listed.files.map(fileEntryOf) };
  }

  /**
   * 逐份把素材交上去：一次失败不拖累其余，最后交回「上去了哪几份」与「哪几份没上去」。
   *
   * 为什么逐份而不是一次凑一批：`asset.upload` 一次一份（入参是 `base64` + `mime` + `name`，这条通道是
   * JSON，没有二进制类型）。一份太大或者不是那个类型，只会拒它自己；把九份合成一次的话，一份超限就是
   * 九份都没上去，而用户看到的是「图片没发出去」。
   *
   * `sessionId` 一并交上去（这一格是加法，宿主那一侧可选）：这一段会话的模型指着哪台端点，宿主就
   * 在素材落地那一步顺手传一次（那台认 Files API 时），之后每一条发给它的请求只带一个 `file_id`
   * —— 粘贴上来的图因此也享受「能复用就复用」。不交就是不知道端点（不传、不记，出网内联）。
   *
   * 唯一不接住的那种失败是 `connection_lost`：那不是「这一份没上去」，是这条路断了，剩下的几份一份都
   * 上不去 —— 收成一句 warning 交给调用方，界面会把它画成「图片附上了」，而附件区里什么都没有。
   */
  async upload(files: readonly UploadFile[]): Promise<UploadOutcome> {
    const assets: AssetRow[] = [];
    const warnings: string[] = [];
    for (const file of files) {
      try {
        const { asset } = await this.api["asset.upload"].mutate({
          name: file.name,
          mime: file.mime,
          base64: Buffer.from(file.bytes).toString("base64"),
          sessionId: this.sessionId,
        });
        assets.push(asset);
      } catch (cause) {
        const error = clientErrorOf(cause);
        if (error.code === CONNECTION_LOST_CODE) throw error;
        warnings.push(`${file.name}：${error.message}`);
      }
    }
    return { assets, warnings };
  }

  /**
   * 答一张等人填的表。`accept` 的内容按那张表自己的 schema 在宿主那一侧校验。
   *
   * 答完就没了：宿主登记表里按 id 已经查不到它，所以这里先把它从镜像里摘掉 —— 流上会来一片 `_form`
   * （整份），但面板不该在等那一片的时候还画着一张已经答过的表（那上面那个「提交」按下去就是
   * `form-missing`）。
   */
  async answerForm(formId: string, answer: FormAnswer): Promise<void> {
    await this.api["form.answer"].mutate({ formId, answer });
    this.applyForms(this.mirror.forms.filter((form) => form.id !== formId));
  }

  /**
   * 松手：停掉那一条流，此后的片不再往 `onUpdate` 上送。
   *
   * 不关宿主那一条连接（见连接层注释），也不 `close()` 这一段 —— 那是两个动作：`close` 是「这一段
   * 作废」，用户看得见；`dispose` 是「这个界面不要它了」，宿主那一侧什么都不会变。
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stream?.stop();
    this.stream = undefined;
    // 还挂着的等的人当场放行：`dispose` 之后不会再有下一片来叫他们
    this.signalAll();
  }

  /** 打开的三步（次序见 `open` 那一段） */
  private async start(): Promise<void> {
    // 1. 整份读一次当底。`session.open` 一次答完行、消息、排队区，而且**不叫醒**这一段
    this.mirror.applyOpen(await this.api["session.open"].query({ sessionId: this.sessionId }));
    this.notify();
    // 2. 挂流（没醒的那一段在这一步被叫醒，见 `attach`）
    await this.attach();
    // 3. 起手那两份不在 `session.open` 的三格里（`dev-docs/ledger/CONTRACT-GAPS.md` 的「打开一段会话」
    //    那几行）：各读一次填进镜像。两条在宿主那边都是内存里的一次读，能失败的基本只有「这条连接断了」
    //    —— 所以这里不接住：打不开的镜像不该假装打得开（`forms: []` 会被读成「没有表在等」）。
    //
    //    通知这一份别按「没有发点」理解，它是两条事实：`_notice` **有发点** ——
    //    `agents/packages/sdk/src/notice/Notices.ts` 的 `emit()` 把这一行 `session.emitUpdate` 出去，
    //    `agents/packages/sdk/src/session/updates.ts` 里挂的 `offUpdate` 把它转上流；真正的边界是
    //    **全局通知（`sessionId` 缺或者为 `null`）不上流**，只有挂在这一段名下的才上流。所以这一段自己的
    //    那几条（交接的 `handoff_document` 之类，宿主写的时候带上那一段的 `sessionId`）在流上等得到；
    //    全局那几条（`App.ts` 里库归档、配置恢复那两档不带 `sessionId`）等不到 —— 要看它们只能
    //    `notice.list`，而且得**不带** `sessionId`（带上时 `Notices.list` 走 `listBySession`，按段筛，
    //    全局的不在里面）。
    this.applyForms(await this.api["form.list"].query({ sessionId: this.sessionId }));
    const { notices } = await this.api["notice.list"].query({ sessionId: this.sessionId });
    for (const notice of notices) {
      this.mirror.apply({
        sessionId: this.sessionId,
        update: { sessionUpdate: "_notice", notice },
      });
    }
    this.notify();
  }

  /**
   * 挂上 `session.update`。订不上时**先 wake 再订**一次。
   *
   * 为什么会被拒：宿主那一条订阅的处理函数第一行是 `runningSession`（`packages/sdk/src/session/
   * procedures.ts` 的 `session.update`），活物不在就是 `not-found / session-missing`。而 `session.open`
   * 故意不叫醒（打开是看，叫醒是另一件事）—— 于是「打开一段没唤醒的会话」必然撞上这一支，那是常态，
   * 不是异常。
   *
   * 醒来之后补读一次 `session.open`：`session.wake` 的回执只有 `{ sessionId, alive: true }`，补不上行；
   * 而流挂上来的第一片只有状态那一格（`sessionUpdates` 头一段写着），也补不上 `alive` / 两道闸 /
   * `handingOff`。不补这一下，镜像会一直说「这一段没有活物」，而它明明刚被叫醒。
   *
   * 为什么「被拒」看着不像失败：订阅那一侧的失败是**收场**，不是抛（`HostStream` 那一段：对端报错、对端
   * 跑完、宿主没了都叫一次 `onEnd`，`settled` 照样 resolve）。所以只 `await settled` 是不够的 —— 一条当场
   * 被拒掉的流与一条挂上的流在这一格长得一模一样，此后一片都不会来，而谁也收不到那个错。
   */
  private async attach(): Promise<void> {
    const refused = await this.tryAttach();
    if (refused === undefined) return;
    if (refused.code !== "session-missing") throw refused;
    await this.api["session.wake"].mutate({ sessionId: this.sessionId });
    this.mirror.applyOpen(await this.api["session.open"].query({ sessionId: this.sessionId }));
    this.notify();
    const again = await this.tryAttach();
    if (again !== undefined) throw again;
  }

  /**
   * 试挂一次：挂上了交回 `undefined`，当场收了场就交回那一次的原因（折成 `ClientError`）。
   *
   * 探路那一次的收场**不写进镜像**：那一条流本来就不该挂上（见 `attach`），把它记成「这一段结束了」会让
   * 镜像此后一直是收场态（`SessionMirror.end` 只记第一次），而这一段其实好好的。
   */
  private async tryAttach(): Promise<ClientError | undefined> {
    let ended: HostStreamEnd | undefined;
    /** 这一条是留下来用的那条（下面那一段之后才知道），只有它收场才算「这一段结束了」 */
    let accepted = false;
    /**
     * 「这一条到底怎么了」的第一声：第一片到了（挂上了），或者当场收了场。两者必有一个先到 —— 宿主那一条
     * 流挂上来的第一片总是状态那一格（`sessionUpdates` 头一段无条件发），而被拒的那一次一片都不发。
     *
     * 为什么不能只等 `settled`：它是「对端对这条请求有过一次答复」，tRPC 在**请求被受理**那一下就解开它，
     * 而那条失败是随后另一帧送回来的。实测（宿主拒掉一条订阅时）`settled` 已经 resolve、`onEnd` 还没叫
     * —— 只按那一刻的 `ended` 判，一条被拒掉的流会被当成挂上了（此后一片都不来，谁也不知道为什么）。
     */
    let firstOutcome: () => void = () => {};
    const outcome = new Promise<void>((resolve) => {
      firstOutcome = resolve;
    });

    const stream = await this.api["session.update"].subscribe(
      { sessionId: this.sessionId },
      (frame: SessionUpdateFrame) => {
        this.mirror.apply(frame);
        this.notify();
        firstOutcome();
      },
      (end?: unknown) => {
        ended = end as HostStreamEnd | undefined;
        firstOutcome();
        if (!accepted || ended === undefined) return;
        this.mirror.end(
          ended.kind === "lost" ? "lost" : "completed",
          ended.kind === "lost" ? ended.cause : undefined,
        );
        this.notify();
      },
    );
    await stream.settled;
    await outcome;

    if (ended === undefined) {
      accepted = true;
      this.stream = stream;
      return undefined;
    }
    if (ended.kind === "lost") return clientErrorOf(ended.cause);
    // 对端把这条流正常跑完了：一次都没挂上就收场，只可能是这一段在两步之间被关掉或者删掉了
    //（`sessionUpdates` 收尾那一片说的就是这件事）。按「没有在跑」同一类处置，别让调用方去猜
    return new ClientError(
      "not-found",
      "session-missing",
      `订阅不上会话「${this.sessionId}」：宿主在挂上之前就把这一条流收掉了`,
    );
  }

  /**
   * 那一句的回话落地了没有。
   *
   * 三条同时成立才算：状态不是 `working`、基线之后来了新消息、没有一条还在写（`pending` / `writing`）
   * 的助手消息。第一条判「这一轮完没完」，第二条判「有没有回应」，第三条判「那半句写完了没有」——
   * 少第三条的话，第一个 token 到的那一刻就算答完了。
   */
  private replyLanded(): boolean {
    const baseline = this.baseline;
    if (baseline === null) return true;
    if (this.state === null) return false;
    if (this.state === "working") return false;
    const messages = this.mirror.messages;
    if (!messages.some((message) => message.id !== undefined && !baseline.has(message.id))) {
      return false;
    }
    return !messages.some(
      (message) =>
        message.role === AgentNS.Role.Assistant &&
        (message.status === AgentNS.MessageStatus.Pending ||
          message.status === AgentNS.MessageStatus.Writing),
    );
  }

  /** 等到下一声：一片到了、一次动作回执了，或者过了 500ms 再看一眼（那一片可能已经丢在路上了） */
  private nextSignal(): Promise<void> {
    return new Promise<void>((resolve) => {
      const finish = (): void => {
        clearTimeout(timer);
        this.waiters.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, WAIT_RECHECK_MS);
      this.waiters.add(finish);
    });
  }

  private signalAll(): void {
    for (const finish of [...this.waiters]) finish();
  }

  /**
   * 这一行挂在哪个项目上。行没了（`session.delete`）就没有项目可读 —— 那不是一次「读不到」，
   * 是这一整段已经不在了，调它的是一个说不清的调用，所以抛。
   */
  private requireWorkspaceId(): string {
    const workspaceId = this.mirror.session?.workspaceId;
    if (workspaceId === undefined) {
      throw new ClientError(
        "not-found",
        "session-missing",
        `会话「${this.sessionId}」已经没有这一行了（它被删掉了）：没有项目可读`,
      );
    }
    return workspaceId;
  }

  /** 一份整视图折进镜像：与流上 `_session` 那一片同一个读法（宿主那几个动作的回执就是这一份） */
  private applyView(view: SessionView): void {
    this.mirror.apply({
      sessionId: this.sessionId,
      update: { sessionUpdate: "_session", session: view },
    });
    this.notify();
  }

  /**
   * 把**行**上那几格（不是整份视图）叠进镜像。
   *
   * `session.setModel` / `session.rename` / `session.pin` 回的是行（`sessionWireRowSchema`），而不是
   * 视图：视图多出来的那几格（`alive` / `state` / `queued` / 两道闸 / `handingOff`）是活物现算的。
   * 整份换的话那几格会变成 `undefined`，界面于是把这一段画成「没有活物」—— 所以叠，不换。
   *
   * 镜像里那一行已经没了（`session: null`）就什么都不做：没有可叠的东西，`_session` 那一片已经说过了。
   */
  private foldRow(cells: Partial<SessionWireRow>): void {
    const view = this.mirror.session;
    if (view === null) return;
    this.applyView({ ...view, ...cells });
  }

  /**
   * 这几张表折进镜像。造出来的这一片与宿主发的那一片**逐格同形**（`sessionUpdateFrameSchema` 只有
   * `sessionId` 与 `update` 两格），所以镜像那一处入口不必为「起手读来的」另开一个 —— 两处读法一旦分
   * 家，「打开时读到的表」与「之后来的表」就会长得不一样。
   */
  private applyForms(forms: readonly FormRow[]): void {
    this.mirror.apply({
      sessionId: this.sessionId,
      update: { sessionUpdate: "_form", forms: [...forms] },
    });
    this.notify();
  }

  /**
   * 变了：把这一份快照交给界面。每一片、每一次动作回执之后都叫一次 —— 少叫一次的症状是「操作生效了，
   * 屏幕上没动」，而那种缺陷不会报任何错。
   */
  private notify(): void {
    if (this.disposed) return;
    this.noteHandoffSince();
    this.signalAll();
    this.onUpdate(this.mirror.snapshot());
  }

  /**
   * 交接由假变真那一下盖一个时刻（`handoffSince` 那一格），变回假就清掉。
   *
   * 盖在 `notify` 里而不是 `dispatch` 里：`_handoff` 那一片只说布尔，而 `handingOff` 还会从行上那一格
   * 跟着 `_session` 那一片来（两端是同一件事）。两处都盖，就会盖两次（后一次把真正的开始时刻顶掉）。
   */
  private noteHandoffSince(): void {
    if (!this.mirror.handingOff) {
      this.handoffSinceValue = null;
      return;
    }
    this.handoffSinceValue ??= Date.now();
  }
}

/** `workspace.reload` 那一份回执（形状只有过程表那一处声明，这里借它的类型） */
export type WorkspaceReload = Awaited<ReturnType<HostHandles["api"]["workspace.reload"]["mutate"]>>;

/** 等回话那一条每多久重看一眼：那一片可能已经丢在路上了（旧版同一处是 500ms） */
const WAIT_RECHECK_MS = 500;

/**
 * 排队区那一条的预览：文字段接起来，图片段（`{ type: "image", assetId }`）写「[图片]」、其余非文字段
 * 写「[文件]」，空白折成空格，超过 120 字截断加省略号。截断只在这里做（宿主那边带的是正文原样）。
 *
 * 那两句是字面量、不在词典里：它们只是替一段内容的类型打的一个记号（不成句、不带变量）。真要改措辞，
 * 得先在 `src/i18n/zh.ts` 里立那两条 —— 那一面今天没有。
 */
function inboxItemOf(entry: SessionMirrorSnapshot["inbox"][number]): InboxItem {
  const content = entry.content;
  const text =
    typeof content === "string"
      ? content
      : content
          .map((section) => {
            if (section.type === "text") return section.text;
            // 线上图片段只有 `{ type: "image", assetId }` 这一种形状（`user-content.ts`）：认旧名字
            // `image_url` 的话带图的条目落到「[文件]」那一支，用户看到的类型是错的
            return section.type === "image" ? "[图片]" : "[文件]";
          })
          .join(" ");
  const collapsed = text.replace(/\s+/g, " ").trim();
  return {
    messageId: entry.messageId,
    createdAt: entry.createdAt,
    priority: entry.priority,
    // 线上那一格缺的就是用户本人说的（内核那一格的缺省），不是「不知道谁说的」
    source: entry.source ?? { kind: "user" },
    preview: collapsed.length > 120 ? `${collapsed.slice(0, 120)}…` : collapsed,
  };
}

/**
 * 一张贴进来的图变成一份要上传的素材：名字按位置起（`pasted-1.png`），扩展名从它自报的 mime 取
 * （取不到就用 `png`：这一格只决定素材在列表里叫什么，不决定字节怎么解释）。
 */
function uploadFileOf(image: ImageInput, index: number): UploadFile {
  const slash = image.mime.indexOf("/");
  const ext = slash < 0 ? "png" : image.mime.slice(slash + 1);
  return {
    name: `pasted-${index + 1}.${ext}`,
    mime: image.mime,
    bytes: Buffer.from(image.base64, "base64"),
  };
}

/**
 * 正文 + 素材引用。次序是文字在前、随后是手上那几份（撤回回填、草稿），最后是这一趟刚上去的 ——
 * 用户打的那句话永远在头一行。
 */
function withAssets(
  content: AgentNS.MessageContent,
  assetIds: readonly string[],
): AgentNS.MessageContent {
  if (assetIds.length === 0) return content;
  const sections: AgentNS.MessageContentSection[] =
    typeof content === "string"
      ? content === ""
        ? []
        : [{ type: "text", text: content }]
      : [...content];
  for (const assetId of assetIds) sections.push({ type: "image", assetId });
  return sections;
}

/** 一份正文里引用了哪几份素材（`rewind` 交回来的那份正文要连图一起回填输入框） */
function assetIdsOf(content: AgentNS.MessageContent): readonly string[] {
  if (typeof content === "string") return [];
  const ids: string[] = [];
  for (const section of content) {
    if (section.type === "image") ids.push(section.assetId);
  }
  return ids;
}

/** `workspace.files` 那一格是相对项目 cwd 的路径（正斜杠）：名字取最后一段 */
function fileEntryOf(path: string): FileEntry {
  const at = path.lastIndexOf("/");
  return { path, name: at < 0 ? path : path.slice(at + 1), kind: "file" };
}

/** 这条消息身上带不带用量（主用或委派那两格任一） */
function carriesUsage(message: AgentNS.Message): boolean {
  return message.usage !== undefined || message.subAgentUsage !== undefined;
}
