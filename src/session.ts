/**
 * 会话动作层：一个「这一段会话」的对象，把界面要按的那些按钮一一落到宿主的过程上。
 *
 * 这一层只有两件事，两件都不许在别处再写一份：
 *
 * 1. **动作**：`push` / `cancel` / `close` / `continue` / `gates` / `setModel` / `retitle` / `rewind` /
 *    `cost` / `remove` / `handoff*` / `upload` / `answerForm` —— 每一个都只对一条过程，入参与出参照
 *    `agents/packages/sdk/src/api/coreProcedures.ts` 那一张表（过程名一律从 `host.api[…]` 上取，抄一个
 *    字符串就在编译期红）。
 * 2. **那一段此刻长什么样**：`session.update` 那些片全部喂进 `SessionMirror`（`server-client/mirror.ts`），
 *    界面重画读 {@link ChatSession.snapshot}。动作的回执凡是带回一份视图的（`session.gates` /
 *    `session.continue`），也照样折进镜像 —— 不然按一下闸，界面要等下一片才变，而那一片可能永远不会来
 *    （没有变化就没有片可发）。
 *
 * ## 失败只有一种形状
 *
 * 这一层交出去的失败一律是 `ClientError`（`category` / `code` / `message`），`message` 是宿主那一句中文
 * 成品句，**直接上屏，不重拼**（重拼的那一句会把「哪一段、哪一格」丢掉，只剩「操作失败」）。连接层今天
 * 抛的是 `HostFailure` / `HostGoneError`（`hostApiOf(transportOf(link))` 那一路还没折），所以每一次调用
 * 都从 {@link ChatSession.call} 过一道，把两样折成同一份。
 *
 * `code === "connection_lost"` 的那一支**不吞、不重试**：重试归连接层（`linkHost` 自己重新读发现文件），
 * 而界面要的是「连接断了」这一句 —— 吞掉它，用户看到的是一段永远停在「正在回答」的会话。
 *
 * ## 也叫醒，也订阅
 *
 * `session.open` 故意不叫醒一段会话（宿主那一侧的口径：打开是看，叫醒是另一件事），而 `session.update`
 * 只对活物有意义（它的处理函数第一行就是「没有活物就 `not-found`」）。两者挤在同一个入口上，于是
 * {@link ChatSession.attach} 得在订阅被拒时**先 wake 再订** —— 那一段代码里写着为什么、以及为什么失败
 * 是「收场」而不是「抛」。
 */
import type { AgentNS } from "@ai-zen/agents-core";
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
import type { HostHandles, SessionMirrorSnapshot } from "./server-client/index.js";

/** 投递那几格可选的：不给就是「用户自己说的、急档、不带幂等键」（与过程表上那三格的缺省同一件事） */
export interface PushOptions {
  /** `high` 在两次请求之间就能被取走，`low` 等手上这一批跑完；不给是 `high` */
  readonly priority?: "high" | "low";
  /** 别人寄来的那两档；不给就是用户自己说的 */
  readonly source?: "session" | "background";
  /** 重投时带同一把键：同一句话不会因此多出一条消息（长度 1..255，越界是宿主那一侧的入参错） */
  readonly idempotencyKey?: string;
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
 * 一段会话。开出来之后一直跟着它，直到 `dispose()`（那之后的片不再往 `onUpdate` 上送）。
 *
 * `host` 那条连接**不归这一层关**：它服务这一整台机器上的所有会话与列表页，关它等于把别人的活儿一起
 * 掐了。调用方最后关的是它自己那一把 `HostHandles`。
 */
export class ChatSession {
  private readonly mirror: SessionMirror;
  /** 挂着的那一条 `session.update`；`undefined` 是还没挂上、或者已经停了 */
  private stream: { stop(): void } | undefined;
  private disposed = false;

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

  /**
   * 交给渲染层读的那一份。每次现拼一个对象（`SessionMirror.snapshot()`），里面那几个数组是同一份引用
   * —— 判「变没变」要比 `messages` 那一格，不要比外层这个对象。
   */
  get snapshot(): SessionMirrorSnapshot {
    return this.mirror.snapshot();
  }

  /**
   * 说一句话（或交一组内容段）。
   *
   * 投递只投递：这一段没醒着时是 `not-found`（宿主那一侧的口径 —— 投递不复活会话）。醒着与否由
   * {@link ChatSession.open} 那一步管，界面上那一个「发」按钮因此不必先自己判一次死活：这一段是
   * 打开过的，它要么醒着、要么被 `close()` 关过（后者用户自己知道）。
   *
   * 回执两格照过程表原样交回：`messageId` 是这一句的身份（镜像里那条 `user_message` 与它同 `id`），
   * `sessionId` 是旧版那一格的名字，不是第四件事实。
   */
  async push(
    content: AgentNS.MessageContent,
    options: PushOptions = {},
  ): Promise<{ sessionId: string; messageId: string }> {
    return await this.call(() =>
      this.api["session.push"].mutate({
        sessionId: this.sessionId,
        content,
        ...(options.priority === undefined ? {} : { priority: options.priority }),
        ...(options.source === undefined ? {} : { source: options.source }),
        ...(options.idempotencyKey === undefined ? {} : { idempotencyKey: options.idempotencyKey }),
      }),
    );
  }

  /**
   * 停这一轮。收尾那一片的 `stopReason` 是 `cancelled`（不是 `error`：这是调用方叫停的），那一条消息自己
   * 的 `status` 落成 `abort` —— 镜像里都读得到，所以这里不另记一格。
   *
   * 它顺带关掉输出闸（宿主那一侧口径：掐掉这一轮之后不自动往下取），压着的那几句等人按
   * {@link ChatSession.continue}。
   */
  async cancel(): Promise<void> {
    await this.call(() => this.api["session.cancel"].mutate({ sessionId: this.sessionId }));
  }

  /**
   * 关掉这一段：活物拆掉、行与历史留着。
   *
   * 「留着」是重点：关完之后 `session.history` 照样读得到，而 `push` 从此是 `not-found`。幂等 ——
   * 已经不在的那一段也回成功（那本来就是「没有谁在跑它」）。
   */
  async close(): Promise<void> {
    await this.call(() => this.api["session.close"].mutate({ sessionId: this.sessionId }));
  }

  /**
   * 继续：开输出闸，压着的那几句按原顺序接着被取走（调用方不必重发任何东西）。
   *
   * 回执是整份视图，直接折进镜像：按完这一下界面就该显示「在跑了」，而 `_paused` 那一片要等宿主翻完闸
   * 才发（闸本来就开着时一片都没有）。
   */
  async continue(): Promise<void> {
    this.applyView(
      await this.call(() => this.api["session.continue"].mutate({ sessionId: this.sessionId })),
    );
  }

  /**
   * 两道闸。输入闸关着时不收新话（投进去的排在队里），输出闸关着时不取新活。
   *
   * 只给一道就只动那一道；两格都不给是宿主的入参错（`invalid-params`）—— 一次什么都没改的改动不该
   * 静默成功，所以这一层不替它填一个缺省。
   */
  async gates(request: GateOptions): Promise<void> {
    this.applyView(
      await this.call(() =>
        this.api["session.gates"].mutate({
          sessionId: this.sessionId,
          ...(request.inputPaused === undefined ? {} : { inputPaused: request.inputPaused }),
          ...(request.outputPaused === undefined ? {} : { outputPaused: request.outputPaused }),
        }),
      ),
    );
  }

  /**
   * 换模型、换思考档位。两格都可以只给一个，但一个都不给是入参错（同上）。
   *
   * `thinkingLevel: null` 有明确的意思：跟随助手定义上那个档位。所以这里只在调用方真的没给时才省掉
   * 那一格 —— `undefined` 与 `null` 在这条路上不是一回事。
   */
  async setModel(request: { modelId?: string; thinkingLevel?: string | null }): Promise<void> {
    const { session } = await this.call(() =>
      this.api["session.setModel"].mutate({
        sessionId: this.sessionId,
        ...(request.modelId === undefined ? {} : { modelId: request.modelId }),
        ...(request.thinkingLevel === undefined ? {} : { thinkingLevel: request.thinkingLevel }),
      }),
    );
    this.foldRow(session);
  }

  /**
   * 让宿主重新读一遍这一段再起一个名字。
   *
   * 回执两档：起了就是 `{ name, nameSource: "auto" }`，没起成是 `{ name: null, why }`（`why` 说的是
   * 「模型没给出能用的名字」还是「这几秒里行变了」）。**没起成不是一次失败**：名字原样留着，界面照
   * `why` 说一句就行 —— 所以这里不抛。
   *
   * 起成了就把那两格叠进镜像：`_session` 那一片不为改名字发（宿主只在订阅起手与收场发整行），等它等于
   * 永远不更新。
   */
  async retitle(): Promise<TitleOutcome> {
    const outcome = await this.call(() =>
      this.api["session.retitle"].mutate({ sessionId: this.sessionId }),
    );
    if (outcome.name !== null) {
      this.foldRow({ name: outcome.name, nameSource: outcome.nameSource });
    }
    return outcome;
  }

  /**
   * 撤回到某一条自己说过的话：那一条与它之后的全部消息硬删，`content` 是那一条的正文原样（交回去填
   * 输入框），`removed` 是这一趟删掉几条。
   *
   * 镜像那一侧不在这里自己摘：宿主会发一片 `_message_removed`（带 `messageId` 与 `removed` 的跨度），
   * 镜像照它摘。在这里再摘一遍就是第二次实现「哪几条算那一段」，两处迟早不一样。
   */
  async rewind(messageId: string): Promise<{ content: AgentNS.MessageContent; removed: number }> {
    return await this.call(() =>
      this.api["session.rewind"].mutate({ sessionId: this.sessionId, messageId }),
    );
  }

  /**
   * 删之前把代价说清：几条消息、几份素材。
   *
   * `messages` 计的是账上那几行（有身份、落了库的那几条），不是镜像里那份历史 —— 历史里还有一条不落库
   * 的系统提示词，工具消息又从不落库。拿镜像的条数去对上删除的条数，`remove()` 之后账就对不上了。
   */
  async cost(): Promise<{ messages: number; assets: number }> {
    return await this.call(() => this.api["session.cost"].query({ sessionId: this.sessionId }));
  }

  /**
   * 硬删这一段（不是 `close()` 那种「作废但留着」）。四格是这一趟各自删掉几条：消息、素材、排队区、
   * 会话行。
   *
   * 删完那一片 `_session { session: null }` 会把镜像里这一段整个清空，所以这里不自己动手；留着的那份
   * 快照如果还画在屏上，就是把删掉的东西又摆回来了。
   */
  async remove(): Promise<{ messages: number; assets: number; inbox: number; sessions: number }> {
    return await this.call(() => this.api["session.delete"].mutate({ sessionId: this.sessionId }));
  }

  /**
   * 起一趟交接。回得快与交接跑得快不快无关：这一条只是「判据过了、交接态进去了」，真跑的那一趟在宿主
   * 后台（一整次模型调用）。收口看两处：`_handoff { handingOff: false }` 那一片，或者
   * {@link ChatSession.handoffStatus}。
   */
  async handoffStart(request: HandoffOptions = {}): Promise<{ sessionId: string }> {
    return await this.call(() =>
      this.api["handoff.start"].mutate({
        sessionId: this.sessionId,
        ...(request.kind === undefined ? {} : { kind: request.kind }),
        ...(request.mode === undefined ? {} : { mode: request.mode }),
      }),
    );
  }

  /**
   * 按停交接。`cancelled: false` 是一个真答复：按停的时候已经跑完了（或者根本没在跑），调用方要能分清
   * 「按停生效了」与「按晚了一步」。
   */
  async handoffCancel(): Promise<{ sessionId: string; cancelled: boolean }> {
    return await this.call(() => this.api["handoff.cancel"].mutate({ sessionId: this.sessionId }));
  }

  /** 此刻在不在交接（宿主内存里那一格）。少这一条，按停之后没有任何办法确认生效了 */
  async handoffStatus(): Promise<{ sessionId: string; handingOff: boolean }> {
    return await this.call(() => this.api["handoff.status"].query({ sessionId: this.sessionId }));
  }

  /**
   * 逐份把素材交上去：一次失败不拖累其余，最后交回「上去了哪几份」与「哪几份没上去」。
   *
   * 为什么逐份而不是一次凑一批：`asset.upload` 一次一份（入参是 `base64` + `mime` + `name`，这条通道是
   * JSON，没有二进制类型）。一份太大或者不是那个类型，只会拒它自己；把九份合成一次的话，一份超限就是
   * 九份都没上去，而用户看到的是「图片没发出去」。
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
    await this.call(() => this.api["form.answer"].mutate({ formId, answer }));
    this.applyForms(this.mirror.forms.filter((form) => form.id !== formId));
  }

  /**
   * 松手：停掉那一条流，此后的片不再往 `onUpdate` 上送。
   *
   * 不关宿主那一条连接（见类注释），也不 `close()` 这一段 —— 那是两个动作：`close` 是「这一段作废」，
   * 用户看得见；`dispose` 是「这个界面不要它了」，宿主那一侧什么都不会变。
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stream?.stop();
    this.stream = undefined;
  }

  /** 打开的三步（次序见 `open` 那一段） */
  private async start(): Promise<void> {
    // 1. 整份读一次当底。`session.open` 一次答完行、消息、排队区，而且**不叫醒**这一段
    this.mirror.applyOpen(
      await this.call(() => this.api["session.open"].query({ sessionId: this.sessionId })),
    );
    this.notify();
    // 2. 挂流（没醒的那一段在这一步被叫醒，见 `attach`）
    await this.attach();
    // 3. 起手那两份不在 `session.open` 的三格里（`dev-docs/ledger/CONTRACT-GAPS.md` 的「打开一段会话」
    //    那几行）：各读一次填进镜像。两条在宿主那边都是内存里的一次读，能失败的基本只有「这条连接断了」
    //    —— 所以这里不接住：打不开的镜像不该假装打得开（`forms: []` 会被读成「没有表在等」）。
    this.applyForms(
      await this.call(() => this.api["form.list"].query({ sessionId: this.sessionId })),
    );
    const { notices } = await this.call(() =>
      this.api["notice.list"].query({ sessionId: this.sessionId }),
    );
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
    await this.call(() => this.api["session.wake"].mutate({ sessionId: this.sessionId }));
    this.mirror.applyOpen(
      await this.call(() => this.api["session.open"].query({ sessionId: this.sessionId })),
    );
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
   * 一次调用过一道折：连接层那两样（`HostFailure` / `HostGoneError`）与裸错误都折成 `ClientError`。
   *
   * 为什么不直接用 `connectHostApi` 那一套（它的调用口本来折好了）：`cli` 这一层的连接是
   * `openHost` → `linkHost` + `hostApiOf`，折这一步还没接上。在这里折一次的好处是调用方只有一种形状可
   * 读（`category` / `code` / `message`），坏处是多这一道 —— 所以只有这一处，别在方法里各 catch 一次。
   */
  private async call<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (cause) {
      throw clientErrorOf(cause);
    }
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
   * `session.setModel` 与 `session.retitle` 回的是行（`sessionWireRowSchema`），而不是视图：视图多出来的
   * 那几格（`alive` / `state` / `queued` / 两道闸 / `handingOff`）是活物现算的。整份换的话那几格会变成
   * `undefined`，界面于是把这一段画成「没有活物」—— 所以叠，不换。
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
    this.onUpdate(this.mirror.snapshot());
  }
}
