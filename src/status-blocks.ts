import type { AgentNS } from "@ai-zen/agents-core";

import type { ModelState, ThinkingState } from "./types/session.js";
import type { RateSample } from "./session-rate.js";

export type StatusBlock =
  | {
      id: "identity";
      facts: { model: ModelState; thinking: ThinkingState };
    }
  | {
      id: "usage";
      facts: {
        lastTokens: number | null;
        totalTokens: number | null;
        /** 这一台模型声明的上下文窗口（`config.json` 那一格）；不知道就是 `null` —— 那时报 tok 数，不编百分比 */
        contextWindow: number | null;
      };
    }
  | {
      id: "gates";
      facts: {
        /** 三段状态是内核那一套（`AgentNS.AgentState`）；`null` = 没有活物，不是「闲着」 */
        status: AgentNS.AgentState | null;
        inputPaused: boolean | null;
        outputPaused: boolean | null;
        alive: boolean | null;
      };
    }
  | { id: "rate"; facts: { rate: RateSample | null; working: boolean } }
  | {
      /**
       * 阶段那一格（「思考中…」「调用工具 read_file…」）：从前是输入块上面单独一行（`PhaseLine`），
       * 现在是速率后面的一段。`spinner` 是那一格转圈的字符（谁在转由主屏按动画钟取），`label` 是文案
       * 本身（`workingSpinnerLabel`）。它**不进** `statusBlocksOf`：那几格全在会话读口上，阶段要的是
       * 「消息吐到哪儿了」，只有主屏手里有 —— 由主屏把它接在速率后面。
       */
      id: "phase";
      facts: { spinner: string; label: string };
    }
  | { id: "keys" };

export interface StatusBlockFacts {
  model: ModelState;
  thinking: ThinkingState;
  lastTokens: number | null;
  totalTokens: number | null;
  contextWindow: number | null;
  rate: RateSample | null;
  working: boolean;
  status: AgentNS.AgentState | null;
  inputPaused: boolean | null;
  outputPaused: boolean | null;
  alive: boolean | null;
}

export function statusBlocksOf(facts: StatusBlockFacts): StatusBlock[] {
  return [
    {
      id: "identity",
      facts: { model: facts.model, thinking: facts.thinking },
    },
    {
      id: "gates",
      facts: {
        status: facts.status,
        inputPaused: facts.inputPaused,
        outputPaused: facts.outputPaused,
        alive: facts.alive,
      },
    },
    {
      id: "usage",
      facts: {
        lastTokens: facts.lastTokens,
        totalTokens: facts.totalTokens,
        contextWindow: facts.contextWindow,
      },
    },
    { id: "rate", facts: { rate: facts.rate, working: facts.working } },
    { id: "keys" },
  ];
}
