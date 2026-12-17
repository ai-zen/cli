/**
 * 会话状态那一份「组装」：把会话读口上那几格与配置合成界面要的四样 —— 模型、思考档、状态栏那五块、
 * 速率采样。
 *
 * 为什么另立一处、不挂在 `ChatSession` 上：这四样里有三样要**配置**（模型叫什么、收不收图、可选思考档
 * 是哪几档），而配置不在镜像上。挂到会话那一面就得把 `config.get` 与 `config.agents.get` 塞进
 * `open()`、再在 `reload()` 之后刷一遍 —— 那是第二份配置，而会话那一面的铁律是「读口只读镜像」。
 * 所以这一层是**纯函数**：入参是会话那几格（镜像派生，见 {@link SessionStatusSource}）+ 已经解析好的
 * 配置 + 这一段跑的那条助手定义；它自己不发过程、不读盘。
 *
 * 为什么不并进 `status-blocks.ts`：那一份是「五块怎么排」（布局，不含配置，组件库直接 import 它），
 * 这一份是「那两格填什么」（取值，要配置与定义，只有主屏与命令层读）。两件事分在两处，组件库的
 * import 图里就不会多出一份配置。
 *
 * ## 谁在什么时候重算
 *
 * **读的一方，在它本来就重画的那一刻算。** 这四样全是派生值：不落库、不缓存、不自己订阅流（镜像已经
 * 订了那一条；这里再订一次就是两份状态）。主屏每一帧调一次 {@link sessionStatusOf}，命令层在它要那
 * 一格时调一次 —— 同一个输入算出来的永远是同一份，所以「配置改了 / 会话行换了模型」不需要谁来通知：
 * 下一次重画拿到的就是新的那一份（调用方把最新那份 `config` 交进来，它本来就持有）。
 *
 * 唯一带记忆的是 {@link SessionRateSampler}：速度是一条**度量**（两次观测之间的差），不是哪一格快照，
 * 所以它得记着上一眼看见了多少字。它仍然不是一份会话状态：丢了它，只是那一段此刻没有速率可报。
 * 它不订阅任何东西，由调用方在重画那一刻顺手喂它一眼。
 *
 * ## 会出什么错
 *
 * - **配置给的是上一份**：症状是状态栏显示上一个模型的名字（而这一轮其实跑的是新的那台）。这一层不缓存
 *   配置，所以只要调用方交的东西是真的，下一次重画就对得上。
 * - **`definition` 没给**（那一条读失败、或者会话挂的助手已经删了）：`model.source` 一律算 `session`、
 *   可选思考档退到全局默认那一台模型上。定义读失败在宿主那一侧会另有一句，这里不替它报，也不拿一个
 *   猜出来的定义顶上。
 */
import type { AgentNS } from "@ai-zen/agents-core";

import type { AgentDefinition, AppConfig } from "./config.js";
import { acceptsImages, declarationOf } from "./config.js";
import { findModel } from "./config-editor.js";
import { levelsOf } from "./reasoning-effort.js";
import type { MessageStream } from "./server-client/index.js";
import type { RateSample } from "./session-rate.js";
import { TokenRateMeter } from "./session-rate.js";
import type { StatusBlock } from "./status-blocks.js";
import { statusBlocksOf } from "./status-blocks.js";
import type { ModelState, ThinkingState } from "./types/session.js";

/**
 * 速率采样要的那几格：整条那一份消息、正在写的那一条已经吐出来的那一段、以及「手上有没有活」。
 *
 * 会话那一面（`ChatSession`）逐格满足它；单独写出来是为了让用例只摆这三格就能把速度钉住。
 */
export interface RateReading {
  /** 这一段的消息（整条整条的）：收口那一手要从 `usage` 上拿这一轮用了多少 */
  readonly messages: readonly AgentNS.Message[];
  /** 这一段有没有在执行（`working` / `pending` / `idle`；`null` = 没有活物） */
  readonly state: AgentNS.AgentState | null;
  /**
   * 某条消息**已经吐出来**的那一段（`ChatSession.streamOf`：镜像上片拼起来的那一份，不是整条那一格）。
   * 速率按它数增量 —— 整条那一格一轮里只来几帧，两帧之间看着一个字都没动。
   */
  streamOf(messageId: string): MessageStream;
}

/**
 * 这一层要的那几格会话读口。
 *
 * 写成结构类型而不是 `ChatSession`：这一份不该 import 会话层（它俩是兄弟，一个往上传动作、一个往
 * 界面交派生值），而 `ChatSession` 本来就逐格满足它 —— 主屏把那个对象直接交进来。名字与 `ChatSession`
 * 上那几个 getter 一模一样，那边改了名这里就在调用处编译期红。
 */
export interface SessionStatusSource extends RateReading {
  readonly alive: boolean | null;
  readonly inputPaused: boolean | null;
  readonly outputPaused: boolean | null;
  /** 行上那一格：这一段有没有自己覆盖模型（`null` = 没有） */
  readonly modelId: string | null;
  /** 行上那一格：这一段自己点的思考档（`null` = 跟随模型那一档） */
  readonly thinkingLevel: string | null;
  readonly totalTokens: number | null;
  readonly lastTokens: number | null;
}

export interface SessionStatusInput {
  /** 会话读口那几格（镜像派生，这一层不重问一次宿主） */
  readonly session: SessionStatusSource;
  /** 已经解析过的配置（`parseAppConfig(config.get)` 那一份 —— 调用方持有、写完配置自己重新读） */
  readonly config: AppConfig;
  /** 这一段跑的那条助手定义（`config.agents.get` 那一行）；读不到就不给 */
  readonly definition?: AgentDefinition | undefined;
  /** 速率那一格：调用方那份采样器此刻的值（见 {@link SessionRateSampler}） */
  readonly rate: RateSample;
}

/** 组装好的四样：界面（主屏与命令层）读的就是这一份 */
export interface SessionStatus {
  readonly model: ModelState;
  readonly thinking: ThinkingState;
  readonly blocks: readonly StatusBlock[];
  readonly rateSample: RateSample;
}

/**
 * 把四样算出来。纯函数：同一个输入永远同一个结果，不改入参，不缓存，不发过程。
 *
 * 「哪一台模型」按宿主解析模型的那个次序（`Sessions.create`：这一行覆盖 > 定义上绑的 > 全局默认）——
 * 状态栏要显示的是**这一轮真会跑的那一台**，所以有效模型与展示名都按这个次序找；而 `model.modelId`
 * 一格仍是行上的原值（`null` = 这一段没有覆盖），`/model` 那一类地方拿它判「当前」。
 *
 * 旧版在这一处留了一步没接：`name` / `vision` 只按行上那一格去配置里找，于是「模型来自定义或全局默认」
 * 的那一段在状态栏上是一个空名字、也不报能不能收图。这里按上面那个次序找，是补上那一步，不是改语义。
 */
export function sessionStatusOf(input: SessionStatusInput): SessionStatus {
  const { session, config, definition, rate } = input;
  const model = modelOf(session, config, definition);
  const thinking = thinkingOf(session, config, definition);
  const blocks = statusBlocksOf({
    model,
    thinking,
    lastTokens: session.lastTokens,
    totalTokens: session.totalTokens,
    // 上下文窗口就在配置里那一条模型上；找不到那一条、或者它没声明窗口，就是不知道（`null`）
    contextWindow: effectiveModel(session, config, definition)?.contextWindow ?? null,
    rate,
    // 「手上有没有活」是状态那一格自己说的：`pending` 是有活压着但没在跑，与 `working` 不是一件事
    working: session.state === "working",
    status: session.state,
    inputPaused: session.inputPaused,
    outputPaused: session.outputPaused,
    alive: session.alive,
  });
  return { model, thinking, blocks, rateSample: rate };
}

/**
 * 这一段真会跑的那台模型：宿主解析模型的次序（这一行覆盖 > 定义上绑的 > 全局默认）。
 *
 * 三条都没有就是 `undefined` —— 那正是「这一段此刻指不到任何模型」，不编一个 id 顶上。
 */
function effectiveModelId(
  session: SessionStatusSource,
  config: AppConfig,
  definition: AgentDefinition | undefined,
): string | null {
  return session.modelId ?? definition?.modelId ?? config.defaultModel ?? null;
}

function effectiveModel(
  session: SessionStatusSource,
  config: AppConfig,
  definition: AgentDefinition | undefined,
) {
  const id = effectiveModelId(session, config, definition);
  return findModel(config, id === null ? undefined : id);
}

function modelOf(
  session: SessionStatusSource,
  config: AppConfig,
  definition: AgentDefinition | undefined,
): ModelState {
  const row = effectiveModel(session, config, definition);
  const effective = effectiveModelId(session, config, definition);
  return {
    modelId: session.modelId,
    // 配置里那一条没有名字时显示 id（用户手写的 config.json 可以缺 `name`，`config.ts` 那一处写着）
    name: row?.name ?? row?.id ?? effective ?? "",
    // 那条模型在配置里都找不到就报「不收图」：说不清能不能收的时候，让人贴图才是坏的那一边
    vision: row === undefined ? false : acceptsImages(declarationOf(row)),
    // 「这个模型是谁定的」：跑的就是定义上绑的那一台，就是定义定的；其余（这一段自己覆盖的、或者落到
    // 全局默认的）算这一段。旧版拿 `session.modelId !== null` 当前提，于是「行没覆盖、模型来自定义」
    // 那一段会被报成 session —— 两格里没有第三档，而「定义绑的」这一档是它自己写下的意思
    source: effective !== null && effective === definition?.modelId ? "agent" : "session",
  };
}

/**
 * 思考档：可选的是有效那台模型的 `reasoningLevels`，选中的是行上那一格。
 *
 * 这一条与 `reasoning-effort.ts` 的 `agentThinkingOf` 不是一回事：那一份算的是**助手定义**上那一档
 * （`/think -a`），这一份算的是**这一段会话**上那一档（`/think`）。
 *
 * `params` 今天没有来源（这一段自己的模型参数没有读口），留空对象而不是编一份 —— 旧版同一处也是空。
 *
 * 四档都收：行上那一格不论模型认不认，都原样报出来（那是事实），`source` 说的是它能不能用 —— 模型
 * 没有档位就是 `not_adjustable`，写着的那一档不在模型的表里就是 `custom`（用户手改过，或者模型的档位
 * 表换过）。旧版只分了三档，`custom` 那一档不接的话，界面会把一个不在表里的档位画成「手动选的」。
 */
function thinkingOf(
  session: SessionStatusSource,
  config: AppConfig,
  definition: AgentDefinition | undefined,
): ThinkingState {
  const levels = levelsOf(effectiveModel(session, config, definition));
  const selected = session.thinkingLevel;
  if (levels.length === 0) return { levels, selected, source: "not_adjustable", params: {} };
  if (selected === null) return { levels, selected, source: "following_default", params: {} };
  if (!levels.includes(selected)) return { levels, selected, source: "custom", params: {} };
  return { levels, selected, source: "manual", params: {} };
}

/**
 * 速率那一格的采样器：喂它与取它都在这两格里（一段会话一个）。
 *
 * 为什么要有它：速度是两次观测之间的差，而会话那一面交出来的是一份**快照**（到此刻为止已经有什么），
 * 拿一份快照算不出速度。所以这一格由读的一方在重画那一刻顺手喂一眼：这一眼看见了多少新字，交给
 * `TokenRateMeter`（`session-rate.ts` 那一份，算法一个字没改）。
 *
 * 它按「状态由假变真」认一轮的开头（不另要一个 `send` 的回调）：那一格是 `working` 就是手上真的有活，
 * 落成 `idle` / `pending` 就是这一轮收口了。所以投递那一条不必通知它，读的一方少一处漏接 —— 也所以
 * 「有没有活」读的是 {@link RateReading.state} 那一格，而不是再让调用方传一个布尔进来：同一个事实两个
 * 来源，迟早有一处说的是上一帧。
 *
 * 数的是**正在写的那一条已经吐出来的那一段**（{@link RateReading.streamOf} 片上拼起来的那一份，正文与
 * 推理两路）；整条那一格只在它比片那一路更靠前时才算进来（宿主不发片的场合）。只数片那一路是因为整条
 * 那一格一轮里只来几帧（出生、定稿、改判）：盯着它数，两帧之间速率是 0，而屏幕上明明在冒字。
 *
 * 正文只认字符串那一种（段数组是贴进来的素材，不是模型吐出来的字，数它会把「一张图」算成几个 token）。
 */
export class SessionRateSampler {
  private readonly meter = new TokenRateMeter();
  /** 上一次看的是哪一条消息：换了一条就从头数（上一条的字不属于这一轮） */
  private messageKey = "";
  /** 上一次看见那一条的时候它已经有多少字 */
  private seen = { text: 0, reasoning: 0 };
  /** 手上有一轮在跑没有（由 {@link RateReading.state} 那一格认出来的） */
  private running = false;
  /** 这一轮开始时那一段累计的 completion token：收尾时拿它算「这一轮用了多少」 */
  private baseline = 0;

  /**
   * 看这一眼，交回此刻那份采样。
   *
   * `now` 是注入的（缺省是 `Date.now()`）：速度是一条时间上的度量，用例要能把它钉住。
   */
  sample(reading: RateReading, now: number = Date.now()): RateSample {
    const busy = reading.state === "working";
    if (busy && !this.running) this.begin(reading, now);
    if (busy || this.running) this.feed(reading, now);
    if (!busy && this.running) this.end(reading, now);
    return this.meter.snapshot(now);
  }

  /** 一轮开头：清计量器、把游标与基线重新落一遍 */
  private begin(reading: RateReading, now: number): void {
    this.running = true;
    this.meter.begin(now);
    this.messageKey = "";
    this.seen = { text: 0, reasoning: 0 };
    this.baseline = completionTokens(reading.messages);
  }

  /** 这一眼看见的新字喂给计量器；那一条变长了才是一只增量（整条那一格与片那一路一起看） */
  private feed(reading: RateReading, now: number): void {
    const writing = progressOf(reading);
    if (writing === undefined) return;
    if (writing.id !== this.messageKey) {
      this.messageKey = writing.id;
      this.seen = { text: 0, reasoning: 0 };
    }
    // `Math.min` 那一手：消息被改判（撤回残局）时会变短，`slice` 从 0 数起来会把旧字再算一遍
    const added =
      writing.text.slice(Math.min(this.seen.text, writing.text.length)) +
      writing.reasoning.slice(Math.min(this.seen.reasoning, writing.reasoning.length));
    if (added !== "") this.meter.addDelta(added, now);
    this.seen = { text: writing.text.length, reasoning: writing.reasoning.length };
  }

  /** 这一轮收口：拿这一轮的 completion token 把估算值钉准，再算平均 */
  private end(reading: RateReading, now: number): void {
    this.running = false;
    this.meter.setExact(completionTokens(reading.messages) - this.baseline);
    this.meter.finish(now);
  }
}

/** 正在写的那一条：身份，与它「到此刻一共吐了多少」（正文、推理两路） */
interface Writing {
  readonly id: string;
  readonly text: string;
  readonly reasoning: string;
}

/** 没有片来过的消息那两格（`SessionMirror.streamOf` 缺省也是这一份形状：两格空串） */
const NO_STREAM: MessageStream = { text: "", reasoning: "" };

/**
 * 正在写的那一条此刻吐到哪儿了：最后一条助手消息，与它两个说法里更靠前的那个。
 *
 * 同一条消息有两个说法 —— 整条那一格（`messages`，一轮只来几帧）与片拼起来那一格（`streamOf`，一片
 * 一片长）。两路**取长的那一份**：它们本来就是同一段话的两个前缀，取长的那个不会把同一段字数两遍；
 * 反过来只认片那一路的话，宿主不发片的那种消息（只有整条那一格）速率永远是 0。
 *
 * 没有 `id` 的消息读不到片（片是按 id 归的）：那一条只按整条那一格数。
 */
function progressOf(reading: RateReading): Writing | undefined {
  const message = lastAssistant(reading.messages);
  if (message === undefined) return undefined;
  const id = message.id;
  const stream = id === undefined ? NO_STREAM : reading.streamOf(id);
  const text = typeof message.content === "string" ? message.content : "";
  const reasoning = message.reasoning?.text ?? "";
  return {
    id: id ?? "",
    text: text.length >= stream.text.length ? text : stream.text,
    reasoning: reasoning.length >= stream.reasoning.length ? reasoning : stream.reasoning,
  };
}

/** 最后一条助手消息：正在写的就是它（工具结果在它后面，但那些不是模型吐出来的字） */
function lastAssistant(messages: readonly AgentNS.Message[]): AgentNS.Message | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role === "assistant") return message;
  }
  return undefined;
}

/** 这一份消息里累计用了多少 completion token（`usage` 只有助手消息有，见 `AgentNS.Message.usage`） */
function completionTokens(messages: readonly AgentNS.Message[]): number {
  let total = 0;
  for (const message of messages) {
    const used = message.usage?.completion_tokens;
    if (typeof used === "number" && Number.isFinite(used)) total += used;
  }
  return total;
}
