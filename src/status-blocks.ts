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
        last_tokens: number | null;
        total_tokens: number | null;
        context_window: number | null;
      };
    }
  | {
      id: "gates";
      facts: {
        status: AgentNS.AgentState | null;
        input_paused: boolean | null;
        output_paused: boolean | null;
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
  last_tokens: number | null;
  total_tokens: number | null;
  context_window: number | null;
  rate: RateSample | null;
  working: boolean;
  status: AgentNS.AgentState | null;
  input_paused: boolean | null;
  output_paused: boolean | null;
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
        input_paused: facts.input_paused,
        output_paused: facts.output_paused,
        alive: facts.alive,
      },
    },
    {
      id: "usage",
      facts: {
        last_tokens: facts.last_tokens,
        total_tokens: facts.total_tokens,
        context_window: facts.context_window,
      },
    },
    { id: "rate", facts: { rate: facts.rate, working: facts.working } },
    { id: "keys" },
  ];
}
