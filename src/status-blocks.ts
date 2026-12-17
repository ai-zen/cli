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
