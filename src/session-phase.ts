import { AgentNS } from "@ai-zen/agents-core";
import { t } from "./i18n/index.js";

export interface PhaseFacts {
  /**
   * 三段状态是内核那一套（`AgentNS.AgentState`）：`pending` 是「本批收口了、队列里还压着」——
   * 它没有「此刻在干什么」可报，所以与 `idle` 一样不占行。
   */
  status: AgentNS.AgentState | null;
  messages: readonly AgentNS.Message[];
  openedMessageId: string | null;
  handingOff: boolean;
}

export function phaseLine(facts: PhaseFacts): string | null {
  if (facts.handingOff) return t("phase.handoff");
  if (facts.status !== "working") return null;
  const messages = facts.messages;
  const last = messages[messages.length - 1];

  if (!last) return t("phase.connecting");

  if (last.role === AgentNS.Role.Tool) return t("phase.toolWaiting");

  if (last.role !== AgentNS.Role.Assistant) return t("phase.connecting");

  const calls = last.tool_calls ?? [];
  if (calls.length > 0) {
    return last.finish_reason === AgentNS.FinishReason.ToolCalls
      ? t("phase.toolWaiting")
      : t("phase.toolCalling");
  }

  if (hasText(last.content)) return t("phase.streaming");
  if ((last.reasoning?.text ?? "").length > 0) return t("phase.thinking");
  return last.id !== undefined && last.id === facts.openedMessageId
    ? t("phase.waitingFirstToken")
    : t("phase.connecting");
}

function hasText(content: AgentNS.MessageContent | undefined): boolean {
  if (content === undefined) return false;
  if (typeof content === "string") return content.length > 0;
  return content.some((section) => section.type !== "text" || section.text.length > 0);
}
