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
        contextWindow: number | null;
      };
    }
  | {
      id: "gates";
      facts: {
        status: AgentNS.AgentState | null;
        inputPaused: boolean | null;
        outputPaused: boolean | null;
        alive: boolean | null;
      };
    }
  | { id: "rate"; facts: { rate: RateSample | null; working: boolean } }
  | {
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
