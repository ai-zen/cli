import { AgentNS } from "@ai-zen/agents-core";
import { RLine, contentLines, clipSpans, toolSpans, spanLine, innerWidth } from "./lines.js";
import { stripCwdNote } from "../text.js";
import { t } from "../../i18n/index.js";
import { imagePlaceholderLines, type ImageSection } from "./message-images.js";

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
    // `image` 是历史里那一格（内核对本机素材的写法），`image_url` 是别的客户端写下来的那一种。
    // 两种都占「第 n 张」的位，序号因此不会因为哪一张没素材而错位。
    if (part.type === "image" || part.type === "image_url") {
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

export function messageToLines(message: AgentNS.Message, columns: number): RLine[] {
  if (message.hidden) return [];
  const lines = renderMessageLines(message, columns);
  if (entersContext(message) || isInFlight(message)) return lines;
  return lines.map((line) => (line.kind === "gap" ? line : { ...line, struck: true }));
}

function renderMessageLines(message: AgentNS.Message, columns: number): RLine[] {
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
    const reasoning = (message.reasoning?.text ?? "").trim();
    const content = messageText(message.content).trim();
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
      lines.push(spanLine(`${key}-t${i}`, "tool", clipSpans(toolSpans(name, args), columns - 2)));
    });
    if (content) {
      if (lines.length > 2) lines.push({ key: `${key}-cgap`, kind: "gap", text: " " });
      lines.push(...contentLines("content", `${key}-c`, content, width));
    }
    return lines;
  }

  return [];
}

function signature(message: AgentNS.Message): string {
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
  return `${reasoning}:${content}:${tools}:${message.status ?? ""}:${message.omit ? "omit" : ""}`;
}

const messageLineCache = new WeakMap<
  AgentNS.Message,
  { columns: number; sig: string; lines: RLine[] }
>();

export function cachedMessageToLines(message: AgentNS.Message, columns: number): RLine[] {
  const sig = signature(message);
  const hit = messageLineCache.get(message);
  if (hit && hit.columns === columns && hit.sig === sig) return hit.lines;
  const lines = messageToLines(message, columns);
  messageLineCache.set(message, { columns, sig, lines });
  return lines;
}

export function transcriptLines(messages: AgentNS.Message[], columns: number): RLine[] {
  const out: RLine[] = [];
  for (const message of messages) out.push(...cachedMessageToLines(message, columns));
  return out;
}
