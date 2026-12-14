/**
 * 子代理那一栏的一个圆点：这一栏手上有没有活、散场时是完成、失败还是被叫停。
 *
 * 为什么这两件事要算而不是读：镜像那一栏只报「最后一片 `_subagent` 带的那一格 `done`」，不报
 * 「出错 / 被叫停」。但那两件事就写在它栏里最后一条消息上（`status` / `error`），所以它们算得回来
 * （失败要显示成失败）。一条消息都没有的时候算不出来，就停在「已散场」，不猜。
 *
 * 从不做什么：不改那一栏、不记「说过没有」之外的东西（`spokenEndings` 只为「同一条结局只说一次」）。
 */
import { AgentNS } from "@ai-zen/agents-core";

import type { SubAgentColumn } from "./server-client/index.js";

export type SubAgentStatus = "working" | "ended" | "error" | "abort";

/**
 * 这一栏此刻的结局。
 *
 * `done` 是那一栏的事实（`_subagent` 最后一片带上来的），不是名册里的档位：`false` 就是还在写，
 * 一条消息还没有也算在写 —— 旧版那一格 `state` 里的 `idle` 今天没有对应物。
 */
export function subAgentStatusOf(
  fact: SubAgentColumn,
  messages: readonly AgentNS.Message[],
): SubAgentStatus {
  if (!fact.done) return "working";
  const last = messages[messages.length - 1];
  if (!last) return "ended";
  if (last.status === AgentNS.MessageStatus.Error || last.error != null) return "error";
  if (last.status === AgentNS.MessageStatus.Aborted) return "abort";
  return "ended";
}

export type SubAgentEnding = "ended" | "error" | "abort";

export interface SubAgentEndingFact {
  ending: SubAgentEnding;
  reason?: string;
  key: string;
}

export function subAgentEndingOf(
  fact: SubAgentColumn,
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
