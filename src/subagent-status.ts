import { AgentNS } from "@ai-zen/agents-core";
import type { SubAgentFact } from "./session/types.js";

export type SubAgentStatus = AgentNS.AgentState | "ended" | "error" | "abort";

export function subAgentStatusOf(
  fact: SubAgentFact,
  messages: readonly AgentNS.Message[],
): SubAgentStatus {
  if (fact.state === "working") return "working";
  const last = messages[messages.length - 1];
  if (!last) return fact.state;
  if (last.status === AgentNS.MessageStatus.Error || last.error != null) return "error";
  if (last.status === AgentNS.MessageStatus.Aborted) return "abort";
  return fact.state;
}

export type SubAgentEnding = "ended" | "error" | "abort";

export interface SubAgentEndingFact {
  ending: SubAgentEnding;
  reason?: string;
  key: string;
}

export function subAgentEndingOf(
  fact: SubAgentFact,
  messages: readonly AgentNS.Message[],
): SubAgentEndingFact | null {
  const status = subAgentStatusOf(fact, messages);
  if (status !== "ended" && status !== "error" && status !== "abort") return null;
  const last = messages[messages.length - 1];
  const reason = last?.error?.message;
  return {
    ending: status,
    ...(reason === undefined || reason === "" ? {} : { reason }),
    key: last?.id ?? fact.toolCallId,
  };
}

const spokenEndings = new Set<string>();

export function markSubAgentEndingSpoken(key: string): boolean {
  if (spokenEndings.has(key)) return false;
  spokenEndings.add(key);
  return true;
}

export function forgetSubAgentEndings(): void {
  spokenEndings.clear();
}
