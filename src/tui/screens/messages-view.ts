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
import { stripCwdNote } from "../text.js";
import { t } from "../../i18n/index.js";
import { imagePlaceholderLines, type ImageSection } from "./message-images.js";
import type { MessageStream } from "../../server-client/index.js";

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
): RLine[] {
  if (message.hidden) return [];
  const lines = renderMessageLines(message, columns, stream);
  if (entersContext(message) || isInFlight(message)) return lines;
  return lines.map((line) => (line.kind === "gap" ? line : { ...line, struck: true }));
}

function renderMessageLines(
  message: AgentNS.Message,
  columns: number,
  stream: MessageStream | undefined,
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

/**
 * 这条消息画出来会是什么：缓存命中与否就按这几个数判。
 *
 * 增量那两格必须算进来 —— 它在镜像上而不在 `message` 上，漏了它，同一片再拼一次签名一模一样，
 * 缓存照样命中，屏上就停在第一个字。记长度就够：镜像那一处只往后接（`SessionMirror` 的
 * `appendStream`），长了就一定变了。
 */
function signature(message: AgentNS.Message, stream: MessageStream | undefined): string {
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
  return `${reasoning}:${content}:${tools}:${message.status ?? ""}:${message.omit ? "omit" : ""}:${delta}`;
}

const messageLineCache = new WeakMap<
  AgentNS.Message,
  { columns: number; sig: string; lines: RLine[] }
>();

export function cachedMessageToLines(
  message: AgentNS.Message,
  columns: number,
  stream?: MessageStream,
): RLine[] {
  const sig = signature(message, stream);
  const hit = messageLineCache.get(message);
  if (hit && hit.columns === columns && hit.sig === sig) return hit.lines;
  const lines = messageToLines(message, columns, stream);
  messageLineCache.set(message, { columns, sig, lines });
  return lines;
}

/**
 * 一整段转录。`streamOf` 就是屏上那一份增量（`ChatSession.streamOf`），不给等于「这一段没有增量」
 * —— 子代理那一栏的消息是整条整条来的，这条流上没有它们的片，读它没有意义。
 */
export function transcriptLines(
  messages: AgentNS.Message[],
  columns: number,
  streamOf?: (messageId: string) => MessageStream,
): RLine[] {
  const out: RLine[] = [];
  for (const message of messages) {
    const stream = message.id === undefined ? undefined : streamOf?.(message.id);
    out.push(...cachedMessageToLines(message, columns, stream));
  }
  return out;
}
