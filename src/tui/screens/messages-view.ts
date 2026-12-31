import { AgentNS } from "@ai-zen/agents-core";
import {
  RLine,
  contentLines,
  clipSpans,
  isJsonText,
  jsonLine,
  toolSpans,
  spanLine,
  innerWidth,
} from "./lines.js";
import { clipCells, stripCwdNote } from "../text.js";
import { t } from "../../i18n/index.js";
import { imagePlaceholderLines, type ImageSection } from "./message-images.js";
import { themeSignature } from "../theme.js";
import type { MessageStream } from "../../server-client/index.js";
import type { ViewMode } from "../../config.js";
import { isRequestOpened, messagePhaseLine } from "../../session-phase.js";

export type MessageViewMode = ViewMode;

export interface MessageRenderOptions {
  mode?: MessageViewMode;
  reasoningSeconds?: number | null;
  closed?: boolean;
  opened_message_id?: string | null;
  aborted_strategy?: string;
}

export interface TranscriptRenderOptions {
  mode?: MessageViewMode;
  reasoningSecondsOf?: (message_id: string) => number | null | undefined;
  working?: boolean;
  opened_message_id?: string | null;
  aborted_strategy?: string;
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
    if (part.type === "asset") {
      imageIndex += 1;
      const block = imagePlaceholderLines(part as ImageSection, imageIndex).join("\n");
      out += out.length === 0 ? block : `\n${block}`;
      afterImage = true;
    }
  }
  return out;
}

function keepsAborted(message: AgentNS.Message): boolean {
  if (message.role !== AgentNS.Role.Assistant) return false;
  if (message.omit === true) return false;
  const content = message.content;
  const hasContent =
    typeof content === "string"
      ? content.trim() !== ""
      : Array.isArray(content) &&
        content.some((section) => section.type !== "text" || section.text.trim() !== "");
  if (hasContent || (message.reasoning?.text ?? "").trim() !== "") return true;
  return (message.tool_calls ?? []).some(
    (call) =>
      call?.type === "function" &&
      typeof call.id === "string" &&
      call.id !== "" &&
      typeof call.function?.name === "string" &&
      call.function.name !== "",
  );
}

export function entersContext(message: AgentNS.Message, aborted_strategy = "drop"): boolean {
  const status = message.status;
  if (status == null || status === AgentNS.MessageStatus.Completed) return !message.omit;
  if (status === AgentNS.MessageStatus.Aborted && aborted_strategy === "keep") {
    return keepsAborted(message);
  }
  return false;
}

function isInFlight(message: AgentNS.Message): boolean {
  const status = message.status;
  return status === AgentNS.MessageStatus.Pending || status === AgentNS.MessageStatus.Writing;
}

function laneText(whole: string, delta: string): string {
  const fixed = whole.trim();
  const live = delta.trim();
  if (!live) return fixed;
  if (!fixed) return live;
  if (fixed.endsWith(live)) return fixed;
  if (live.startsWith(fixed)) return live;
  return `${fixed}${live}`;
}

export function messageToLines(
  message: AgentNS.Message,
  columns: number,
  stream?: MessageStream,
  options: MessageRenderOptions | MessageViewMode = {},
): RLine[] {
  if (message.hidden) return [];
  const normalized = messageOptionsOf(options);
  const lines = renderMessageLines(message, columns, stream, normalized);
  if (entersContext(message, normalized.aborted_strategy) || isInFlight(message)) return lines;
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
    const source = message.source;
    const pushed = source !== undefined && source.kind !== "user";
    const header = pushed ? t("msg.pushedHeader", { label: source.label }) : t("msg.userHeader");
    return [
      { key: `${key}-gap`, kind: "gap", text: " " },
      {
        key: `${key}-h`,
        kind: pushed ? "ai-header" : "user-header",
        text: clipCells(header, width),
      },
      ...(pushed && isJsonText(text)
        ? [jsonLine("user-text", `${key}-u`, text, width)]
        : contentLines("user-text", `${key}-u`, text, width)),
    ];
  }

  if (message.role === AgentNS.Role.Assistant) {
    const delta = isInFlight(message) ? stream : undefined;
    const reasoning = delta
      ? laneText(message.reasoning?.text ?? "", delta.reasoning)
      : (message.reasoning?.text ?? "").trim();
    const content = delta
      ? laneText(messageText(message.content), delta.text)
      : messageText(message.content).trim();
    const tools = (message.tool_calls ?? []).filter((t) => t?.function?.name);
    const empty = !reasoning && !content && tools.length === 0;
    if (empty && !isInFlight(message)) return [];

    const lines: RLine[] = [
      { key: `${key}-gap`, kind: "gap", text: " " },
      { key: `${key}-h`, kind: "ai-header", text: t("msg.aiHeader") },
    ];
    if (empty) {
      if (isInFlight(message)) {
        const opened = isRequestOpened(message, options.opened_message_id ?? null);
        const statusText = messagePhaseLine(message, stream, opened) ?? t("msg.pendingReply");
        lines.push({ key: `${key}-s`, kind: "status", text: clipCells(statusText, width) });
      }
      return lines;
    }
    if ((options.mode ?? "detailed") === "brief") {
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

// 签名要把增量两格算进来：漏了它同一片再拼一次签名不变，缓存命中，屏上停在第一个字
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
  const finish = message.finish_reason ?? "";
  const opened = isRequestOpened(message, options.opened_message_id ?? null) ? "open" : "closed";
  const strategy = options.aborted_strategy ?? "drop";
  return `${reasoning}:${content}:${tools}:${message.status ?? ""}:${finish}:${message.omit ? "omit" : ""}:${delta}:${mode}:${closed}:${seconds}:${opened}:${strategy}:${themeSignature()}`;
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
  return !working;
}

export function transcriptLines(
  messages: AgentNS.Message[],
  columns: number,
  streamOf?: (message_id: string) => MessageStream,
  options: TranscriptRenderOptions | MessageViewMode = {},
): RLine[] {
  const out: RLine[] = [];
  const resolved = transcriptOptionsOf(options);
  const mode = resolved.mode ?? "detailed";
  const opened_message_id = resolved.opened_message_id ?? null;
  const aborted_strategy = resolved.aborted_strategy;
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
            opened_message_id,
            aborted_strategy,
          }
        : { mode, opened_message_id, aborted_strategy };
    out.push(...cachedMessageToLines(message, columns, stream, renderOptions));
  }
  return out;
}

const NO_STREAM: MessageStream = { text: "", reasoning: "" };

export class ReasoningClock {
  private readonly started_at = new Map<string, number>();
  private readonly measured = new Map<string, number>();
  private readonly unmeasurable = new Set<string>();

  observe(
    messages: readonly AgentNS.Message[],
    streamOf: (message_id: string) => MessageStream,
    working: boolean,
    now: number,
  ): void {
    for (const message of messages) {
      if (message.role !== AgentNS.Role.Assistant) continue;
      const id = message.id;
      if (id === undefined || this.measured.has(id) || this.unmeasurable.has(id)) continue;
      const inFlight = isInFlight(message);
      if (!this.started_at.has(id)) {
        if (!inFlight) continue;
        const stream = streamOf(id);
        const streamReasoning = stream.reasoning !== "";
        const wholeReasoning = (message.reasoning?.text ?? "") !== "";
        if (!streamReasoning && wholeReasoning) {
          this.unmeasurable.add(id);
          continue;
        }
        if (!streamReasoning && !working) continue;
        this.started_at.set(id, now);
      }
      const start = this.started_at.get(id)!;
      const startedTools =
        (message.tool_calls?.length ?? 0) > 0 ||
        message.finish_reason === AgentNS.FinishReason.ToolCalls;
      if (startedTools || !inFlight) {
        this.measured.set(id, Math.max(0, Math.round((now - start) / 1000)));
      }
    }
  }

  secondsOf(message_id: string): number | null {
    return this.measured.get(message_id) ?? null;
  }
}

export const EMPTY_MESSAGE_STREAM: MessageStream = NO_STREAM;
