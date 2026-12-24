import { AgentNS } from "@ai-zen/agents-core";
import type { MessageStream } from "./server-client/index.js";
import { t } from "./i18n/index.js";

export interface PhaseFacts {
  status: AgentNS.AgentState | null;
  messages: readonly AgentNS.Message[];
  openedMessageId: string | null;
  handingOff: boolean;
  streamOf(messageId: string): MessageStream;
}

const EMPTY_STREAM: MessageStream = { text: "", reasoning: "" };

function formatPhaseOf(message: AgentNS.Message, stream: MessageStream | undefined): string | null {
  const calls = message.tool_calls ?? [];
  if (calls.length > 0) {
    return message.finish_reason === AgentNS.FinishReason.ToolCalls
      ? t("phase.toolWaiting")
      : t("phase.toolCalling");
  }
  if (hasText(message.content) || (stream?.text.length ?? 0) > 0) return t("phase.streaming");
  if ((message.reasoning?.text ?? "").length > 0 || (stream?.reasoning.length ?? 0) > 0) {
    return t("phase.thinking");
  }
  return null;
}

export function isRequestOpened(message: AgentNS.Message, openedMessageId: string | null): boolean {
  return message.id !== undefined && openedMessageId !== null && message.id === openedMessageId;
}

// 占位/进行中消息自己的阶段行：真实正文与思考可能在 streamOf 的增量里，不等到定稿
export function messagePhaseLine(
  message: AgentNS.Message,
  stream: MessageStream | undefined,
  opened: boolean,
): string | null {
  if (message.role !== AgentNS.Role.Assistant) return null;
  const status = message.status;
  if (status !== AgentNS.MessageStatus.Pending && status !== AgentNS.MessageStatus.Writing) {
    return null;
  }
  return (
    formatPhaseOf(message, stream) ??
    (opened ? t("phase.waitingFirstToken") : t("phase.connecting"))
  );
}

export function phaseLine(facts: PhaseFacts): string | null {
  if (facts.handingOff) return t("phase.handoff");
  if (facts.status !== "working") return null;
  const messages = facts.messages;
  const last = messages[messages.length - 1];

  if (!last) return t("phase.connecting");

  if (last.role === AgentNS.Role.Tool) return t("phase.toolWaiting");

  if (last.role !== AgentNS.Role.Assistant) return t("phase.connecting");

  const stream = last.id === undefined ? EMPTY_STREAM : facts.streamOf(last.id);
  const phase = formatPhaseOf(last, stream);
  if (phase !== null) return phase;
  return isRequestOpened(last, facts.openedMessageId)
    ? t("phase.waitingFirstToken")
    : t("phase.connecting");
}

function hasText(content: AgentNS.MessageContent | undefined): boolean {
  if (content === undefined) return false;
  if (typeof content === "string") return content.length > 0;
  return content.some((section) => section.type !== "text" || section.text.length > 0);
}
