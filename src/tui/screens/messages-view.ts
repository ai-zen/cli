/**
 * 一条消息（或一整段转录）画成几行：推理、工具调用、正文各占各的段，每行带自己的 `kind`。
 *
 * 一条 assistant 消息的字有两个来源，读哪一个按**这一条定稿了没有**分：
 *
 * - **正在写的那一条（`pending` / `writing`）读增量**：`agent_message_chunk` /
 *   `agent_thought_chunk` 按片拼起来的那一份（`SessionMirror.streamOf`）。宿主只在带得动工具调用、
 *   停因、用量、状态那几格时才发整条，纯文本流式期间一条整条都不发 —— 只读整条的话，屏幕上从
 *   一个字到一整段那一段时间里一个字节都不会变，人看到的是回答「突然整段蹦出来」；
 * - **定稿之后读整条**：`usage`、`finish_reason`、工具结果只有定稿那一条才带齐，而增量那两格
 *   到那一刻已经是旧话。镜像不回收增量（那是「这一刻吐了几个字」的账，速率那一处还要读它），
 *   屏上继续读它就是让一段残片与整条并排留在屏上。
 *
 * 增量不写进消息对象（那是镜像的格）：两个来源都在这里现读，同一格怎么合见 {@link laneText}，
 * 两块各占各的段（并成一块就分不出「想完了开始说」）。
 *
 * 从不做的事：自己订流、自己攒一份增量（攒第二份迟早与镜像那一格对不上）、把 `image_url` 当正文画
 * （那一格是出网那一刻的形状，见 `dev-docs/ledger/SESSION-SURFACE.md` §五）。
 */
import { AgentNS } from "@ai-zen/agents-core";
import { RLine, contentLines, clipSpans, toolSpans, spanLine, innerWidth } from "./lines.js";
import { clipCells, stripCwdNote } from "../text.js";
import { t } from "../../i18n/index.js";
import { imagePlaceholderLines, type ImageSection } from "./message-images.js";
import type { MessageStream } from "../../server-client/index.js";
import type { ViewMode } from "../../config.js";

/** 消息的两种画法：详细是今天的画法（思考整段 + 每次工具一块），简洁是一条回显 / 一行摘要 */
export type MessageViewMode = ViewMode;

export interface MessageRenderOptions {
  /** 画法；不给就是详细（今天的行为） */
  mode?: MessageViewMode;
  /** 这条消息量到的思考秒数；`null` / `undefined` = 没量到，摘要里不写秒数 */
  reasoningSeconds?: number | null;
  /** 这条消息此刻算不算收口；不给就按消息自己的状态判（非 Pending / Writing 即收口） */
  closed?: boolean;
}

export interface TranscriptRenderOptions {
  mode?: MessageViewMode;
  /** 按消息 id 取量到的思考秒数（没有就 `null` / `undefined`） */
  reasoningSecondsOf?: (messageId: string) => number | null | undefined;
  /** 这一轮还在跑（会话状态 working）：工具结果还没回来的助手消息仍算没收口 */
  working?: boolean;
}

function messageOptionsOf(
  options: MessageRenderOptions | MessageViewMode | undefined,
): MessageRenderOptions {
  return typeof options === "string" ? { mode: options } : (options ?? {});
}

function transcriptOptionsOf(
  options: TranscriptRenderOptions | MessageViewMode | undefined,
): TranscriptRenderOptions {
  return typeof options === "string" ? { mode: options } : (options ?? {});
}

export function messageText(content: AgentNS.MessageContent | undefined): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  let out = "";
  let imageIndex = 0;
  let afterImage = false;
  for (const part of content) {
    if (part.type === "text") {
      if (afterImage && part.text.length > 0) out += "\n";
      out += part.text;
      afterImage = false;
      continue;
    }
    // 正文里的图只有一格形状：内核的 `AssetImageSection`（`{ type: "image", assetId }`）。
    if (part.type === "image") {
      imageIndex += 1;
      const block = imagePlaceholderLines(part as ImageSection, imageIndex).join("\n");
      out += out.length === 0 ? block : `\n${block}`;
      afterImage = true;
      continue;
    }
    if (part.type === "file") {
      const file = part as { file_id?: string; filename?: string };
      out += t("msg.file", { name: file.file_id ?? file.filename ?? t("msg.inlineFile") });
      afterImage = false;
    }
  }
  return out;
}

export function entersContext(message: AgentNS.Message): boolean {
  const status = message.status;
  return (status == null || status === AgentNS.MessageStatus.Completed) && !message.omit;
}

function isInFlight(message: AgentNS.Message): boolean {
  const status = message.status;
  return status === AgentNS.MessageStatus.Pending || status === AgentNS.MessageStatus.Writing;
}

/**
 * 同一格的两个来源合成一格文本：`whole` 是整条那一格上的（`session.open` 或某一帧整条给的），
 * `delta` 是增量那两格之一。
 *
 * 两格说的都是「到目前为止」，但都不是全文：整条那一格可能落后（宿主发完那一帧之后又吐了几个
 * 字），而打开会话时已经在写的那一条，前面那截只在整条里、后面那截只在增量里（增量是从订上这一
 * 条流那一刻起拼的）。所以只按「谁有字用谁」取会把前那截弄丢，屏幕上那一段回缩一下，到定稿再
 * 跳回来；两截按「有没有把对方包进去」合起来就不会。
 *
 * 两格都空就是还没有字。
 */
function laneText(whole: string, delta: string): string {
  const fixed = whole.trim();
  const live = delta.trim();
  if (!live) return fixed;
  if (!fixed) return live;
  // 宿主发过整条，那一条已经把增量全带上了
  if (fixed.endsWith(live)) return fixed;
  // 整条那一格拿的是开头那截，增量接着往下写
  if (live.startsWith(fixed)) return live;
  return `${fixed}${live}`;
}

/**
 * 一条消息那几行。`stream` 是这一条**已经吐出来的那一段**（`ChatSession.streamOf`）：只有正在写的
 * 那一条读它，其余情形传不传都一样（见文件头）。
 */
export function messageToLines(
  message: AgentNS.Message,
  columns: number,
  stream?: MessageStream,
  options: MessageRenderOptions | MessageViewMode = {},
): RLine[] {
  if (message.hidden) return [];
  const lines = renderMessageLines(message, columns, stream, messageOptionsOf(options));
  if (entersContext(message) || isInFlight(message)) return lines;
  return lines.map((line) => (line.kind === "gap" ? line : { ...line, struck: true }));
}

function renderMessageLines(
  message: AgentNS.Message,
  columns: number,
  stream: MessageStream | undefined,
  options: MessageRenderOptions,
): RLine[] {
  const key = `m${message.id}`;
  const width = innerWidth(columns);

  if (message.role === AgentNS.Role.User) {
    const text = stripCwdNote(messageText(message.content));
    if (!text.trim()) return [];
    return [
      { key: `${key}-gap`, kind: "gap", text: " " },
      { key: `${key}-h`, kind: "user-header", text: t("msg.userHeader") },
      ...contentLines("user-text", `${key}-u`, text, width),
    ];
  }

  if (message.role === AgentNS.Role.Assistant) {
    // 正在写的那一条：推理读增量的推理那一格、正文读正文那一格。定稿之后 `delta` 是
    // `undefined`，两格都读整条 —— 那时整条已经带齐了 `usage` 与 `finish_reason`。
    const delta = isInFlight(message) ? stream : undefined;
    const reasoning = delta
      ? laneText(message.reasoning?.text ?? "", delta.reasoning)
      : (message.reasoning?.text ?? "").trim();
    const content = delta
      ? laneText(messageText(message.content), delta.text)
      : messageText(message.content).trim();
    const tools = (message.tool_calls ?? []).filter((t) => t?.function?.name);
    if (!reasoning && !content && tools.length === 0) return [];

    const lines: RLine[] = [
      { key: `${key}-gap`, kind: "gap", text: " " },
      { key: `${key}-h`, kind: "ai-header", text: t("msg.aiHeader") },
    ];
    if ((options.mode ?? "detailed") === "brief") {
      // 简洁档：思考与工具压成一行（进行中 = 最后动作 + 最后一段思考；收口 = 一行摘要），
      // 正文照常显示。这一行按输入块那套显示宽裁切（`clipCells`，不补 `…`、也不折行）。
      if (reasoning || tools.length > 0) {
        const closed = options.closed ?? !isInFlight(message);
        if (closed) {
          const measured =
            typeof options.reasoningSeconds === "number" &&
            Number.isFinite(options.reasoningSeconds)
              ? options.reasoningSeconds
              : null;
          const summary = briefSummaryLine(tools.length, measured);
          if (summary) {
            lines.push({
              key: `${key}-summary`,
              kind: "brief",
              text: clipCells(summary, width),
            });
          }
        } else {
          lines.push({
            key: `${key}-echo`,
            kind: "brief",
            text: clipCells(briefEchoLine(reasoning, tools), width),
          });
        }
      }
      if (content) {
        lines.push(...contentLines("content", `${key}-c`, content, width));
      }
      return lines;
    }
    if (reasoning) {
      lines.push(...contentLines("reasoning", `${key}-r`, reasoning, width));
    }
    if (reasoning && tools.length > 0) {
      lines.push({ key: `${key}-tg`, kind: "gap", text: " " });
    }
    tools.forEach((tool, i) => {
      const name = tool.function?.name ?? "";
      const args = tool.function?.arguments ?? "";
      // 工具那一行也不带缩进（见 `lines.ts` 的 `contentLines`）：可用的列数与正文一样是 `innerWidth`
      lines.push(spanLine(`${key}-t${i}`, "tool", clipSpans(toolSpans(name, args), width)));
    });
    if (content) {
      if (lines.length > 2) lines.push({ key: `${key}-cgap`, kind: "gap", text: " " });
      lines.push(...contentLines("content", `${key}-c`, content, width));
    }
    return lines;
  }

  return [];
}

function lastReasoningSnippet(reasoning: string): string {
  const paragraphs = reasoning
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0);
  return paragraphs[paragraphs.length - 1] ?? "";
}

function briefActionText(tool: AgentNS.ToolCall | undefined): string {
  if (tool === undefined) return "";
  const name = tool.function?.name ?? "";
  const args = tool.function?.arguments ?? "";
  return toolSpans(name, args)
    .map((span) => span.text)
    .join("");
}

function briefEchoLine(reasoning: string, tools: readonly AgentNS.ToolCall[]): string {
  const action = briefActionText(tools[tools.length - 1]);
  const thought = reasoning ? lastReasoningSnippet(reasoning) : "";
  return [action, thought].filter((part) => part.length > 0).join(" · ");
}

function briefSummaryLine(tools: number, seconds: number | null): string {
  const thought = seconds === null ? "" : t("msg.briefThought", { seconds });
  const toolPart = tools > 0 ? t("msg.briefTools", { tools }) : "";
  return [thought, toolPart].filter((part) => part.length > 0).join(" · ");
}

/**
 * 这条消息画出来会是什么：缓存命中与否就按这几个数判。
 *
 * 增量那两格必须算进来 —— 它在镜像上而不在 `message` 上，漏了它，同一片再拼一次签名一模一样，
 * 缓存照样命中，屏上就停在第一个字。记长度就够：镜像那一处只往后接（`SessionMirror` 的
 * `appendStream`），长了就一定变了。
 *
 * 档位（`detailed` / `brief`）与简洁档依赖的两格（收口了没有、量到的秒数）也算进来：
 * 缓存原来是「同一份消息内容 → 同一组行」，切档或收口之后内容没变，漏了这几格屏上就不会换。
 */
function signature(
  message: AgentNS.Message,
  stream: MessageStream | undefined,
  options: MessageRenderOptions,
): string {
  const reasoning = message.reasoning?.text?.length ?? 0;
  const content =
    typeof message.content === "string"
      ? message.content.length
      : Array.isArray(message.content)
        ? message.content.length
        : 0;
  const tools =
    message.tool_calls?.reduce(
      (sum, t) => sum + (t.function?.name?.length ?? 0) + (t.function?.arguments?.length ?? 0),
      0,
    ) ?? 0;
  const delta = `${stream?.text.length ?? 0}/${stream?.reasoning.length ?? 0}`;
  const mode = options.mode ?? "detailed";
  const closed = options.closed === undefined ? "" : options.closed ? "1" : "0";
  const seconds = typeof options.reasoningSeconds === "number" ? options.reasoningSeconds : "";
  return `${reasoning}:${content}:${tools}:${message.status ?? ""}:${message.omit ? "omit" : ""}:${delta}:${mode}:${closed}:${seconds}`;
}

const messageLineCache = new WeakMap<
  AgentNS.Message,
  { columns: number; sig: string; lines: RLine[] }
>();

export function cachedMessageToLines(
  message: AgentNS.Message,
  columns: number,
  stream?: MessageStream,
  options: MessageRenderOptions | MessageViewMode = {},
): RLine[] {
  const normalized = messageOptionsOf(options);
  const sig = signature(message, stream, normalized);
  const hit = messageLineCache.get(message);
  if (hit && hit.columns === columns && hit.sig === sig) return hit.lines;
  const lines = messageToLines(message, columns, stream, normalized);
  messageLineCache.set(message, { columns, sig, lines });
  return lines;
}

function isSettledInTranscript(message: AgentNS.Message): boolean {
  return !isInFlight(message);
}

/**
 * 简洁档下这条消息收口了没有：定稿了（状态不再是 Pending / Writing）还不算完 —— 带工具调用的
 * 那条在工具跑的那一段已经 `completed`，要等它的工具结果都回来（或者后面已经翻到下一轮 / 这一轮
 * 已经不在跑）才算收口。
 */
function isClosedInTranscript(
  message: AgentNS.Message,
  messages: readonly AgentNS.Message[],
  index: number,
  working: boolean,
): boolean {
  if (message.role !== AgentNS.Role.Assistant) return true;
  if (isSettledInTranscript(message) === false) return false;
  if (
    message.status === AgentNS.MessageStatus.Aborted ||
    message.status === AgentNS.MessageStatus.Error
  ) {
    return true;
  }
  const tools = (message.tool_calls ?? []).filter((tool) => tool?.function?.name);
  if (tools.length === 0) return true;
  // 后面已经有下一条 assistant / user 消息：这一轮已经翻过去了
  for (let later = index + 1; later < messages.length; later += 1) {
    const role = messages[later]?.role;
    if (role === AgentNS.Role.Assistant || role === AgentNS.Role.User) return true;
  }
  const settled = new Map<string, boolean>();
  for (const candidate of messages) {
    if (candidate.role !== AgentNS.Role.Tool) continue;
    const callId = candidate.tool_call_id;
    if (callId === undefined) continue;
    const done = isSettledInTranscript(candidate);
    settled.set(callId, (settled.get(callId) ?? true) && done);
  }
  const allDone = tools.every((tool) =>
    tool.id === undefined ? false : settled.get(tool.id) === true,
  );
  if (allDone) return true;
  // 还没有结果回来：这一轮还在跑就是还没收口；不在跑（历史里工具结果不落库）就按定稿算
  return !working;
}

/**
 * 一整段转录。`streamOf` 就是屏上那一份增量（`ChatSession.streamOf`），不给等于「这一段没有增量」
 * —— 子代理那一栏的消息是整条整条来的，这条流上没有它们的片，读它没有意义。
 */
export function transcriptLines(
  messages: AgentNS.Message[],
  columns: number,
  streamOf?: (messageId: string) => MessageStream,
  options: TranscriptRenderOptions | MessageViewMode = {},
): RLine[] {
  const out: RLine[] = [];
  const resolved = transcriptOptionsOf(options);
  const mode = resolved.mode ?? "detailed";
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!;
    const stream = message.id === undefined ? undefined : streamOf?.(message.id);
    const renderOptions: MessageRenderOptions =
      mode === "brief"
        ? {
            mode,
            closed: isClosedInTranscript(message, messages, index, resolved.working === true),
            reasoningSeconds:
              message.id === undefined ? null : (resolved.reasoningSecondsOf?.(message.id) ?? null),
          }
        : { mode };
    out.push(...cachedMessageToLines(message, columns, stream, renderOptions));
  }
  return out;
}

/** 没有任何增量片来过的消息那两格（与 `SessionMirror.streamOf` 缺省同一份形状） */
const NO_STREAM: MessageStream = { text: "", reasoning: "" };

/**
 * 按消息 id 记「这条消息的思考花了多少秒」的墙上时钟。
 *
 * 这个数宿主与消息对象上都没有（`AgentNS.Message` 只有 `createdAt`），只能由客户端自己量：
 *
 * - **起点**：这条消息进入 working（`pending` / `writing`）且这一轮在跑（或已经吐出了推理）；
 * - **终点**：开始调工具（`tool_calls` / `finish_reason: tool_calls`）或消息定稿（状态不再是
 *   `pending` / `writing`）；
 * - **取整到秒**：`Math.round((终点 - 起点) / 1000)`。
 *
 * 量不到的就一直留在 `null`：打开历史会话、重连之后、同一条消息从来没在这块屏上被观察过 ——
 * 那些情形没有起点，不许拿 `createdAt` 编一个数出来。
 */
export class ReasoningClock {
  private readonly startedAt = new Map<string, number>();
  private readonly measured = new Map<string, number>();
  /** 一打开就已经在写、还带着半截思考的那种消息：没看到起点，宁可量不到也不编数 */
  private readonly unmeasurable = new Set<string>();

  observe(
    messages: readonly AgentNS.Message[],
    streamOf: (messageId: string) => MessageStream,
    working: boolean,
    now: number,
  ): void {
    for (const message of messages) {
      if (message.role !== AgentNS.Role.Assistant) continue;
      const id = message.id;
      if (id === undefined || this.measured.has(id) || this.unmeasurable.has(id)) continue;
      const inFlight = isInFlight(message);
      if (!this.startedAt.has(id)) {
        if (!inFlight) continue;
        const stream = streamOf(id);
        const streamReasoning = stream.reasoning !== "";
        const wholeReasoning = (message.reasoning?.text ?? "") !== "";
        if (!streamReasoning && wholeReasoning) {
          // 打开 / 重连时整条里已经带着思考：起点不在这块屏上
          this.unmeasurable.add(id);
          continue;
        }
        if (!streamReasoning && !working) continue;
        this.startedAt.set(id, now);
      }
      const start = this.startedAt.get(id)!;
      const startedTools =
        (message.tool_calls?.length ?? 0) > 0 ||
        message.finish_reason === AgentNS.FinishReason.ToolCalls;
      if (startedTools || !inFlight) {
        this.measured.set(id, Math.max(0, Math.round((now - start) / 1000)));
      }
    }
  }

  secondsOf(messageId: string): number | null {
    return this.measured.get(messageId) ?? null;
  }
}

export const EMPTY_MESSAGE_STREAM: MessageStream = NO_STREAM;
