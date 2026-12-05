import type { ModelState, SessionActivity, ThinkingState } from "./session/types.js";
import type { RateSample } from "./session-rate.js";

export type StatusBlock =
  | {
      id: "identity";
      facts: { model: ModelState; thinking: ThinkingState };
    }
  | { id: "usage"; facts: { lastTokens: number | null; totalTokens: number | null } }
  | {
      id: "gates";
      facts: {
        status: SessionActivity | null;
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
  rate: RateSample | null;
  working: boolean;
  status: SessionActivity | null;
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
    { id: "usage", facts: { lastTokens: facts.lastTokens, totalTokens: facts.totalTokens } },
    { id: "rate", facts: { rate: facts.rate, working: facts.working } },
    { id: "keys" },
  ];
}
