import type { AgentNS } from "@ai-zen/agents-core";

import type { AgentDefinition, AppConfig } from "./config.js";
import { acceptsImages } from "./config.js";
import { findModel } from "./config-editor.js";
import { levelsOf } from "./reasoning-effort.js";
import type { MessageStream } from "./server-client/index.js";
import type { RateSample } from "./session-rate.js";
import { TokenRateMeter } from "./session-rate.js";
import type { StatusBlock } from "./status-blocks.js";
import { statusBlocksOf } from "./status-blocks.js";
import type { ModelState, ThinkingState } from "./types/session.js";

export interface RateReading {
  readonly messages: readonly AgentNS.Message[];
  readonly state: AgentNS.AgentState | null;
  streamOf(message_id: string): MessageStream;
}

export interface SessionStatusSource extends RateReading {
  readonly alive: boolean | null;
  readonly input_paused: boolean | null;
  readonly output_paused: boolean | null;
  readonly model_id: string | null;
  readonly reasoning_level: string | null;
  readonly total_tokens: number | null;
  readonly last_tokens: number | null;
}

export interface SessionStatusInput {
  readonly session: SessionStatusSource;
  readonly config: AppConfig;
  readonly definition?: AgentDefinition | undefined;
  readonly rate: RateSample;
}

interface SessionStatus {
  readonly model: ModelState;
  readonly thinking: ThinkingState;
  readonly blocks: readonly StatusBlock[];
  readonly rateSample: RateSample;
}

export function sessionStatusOf(input: SessionStatusInput): SessionStatus {
  const { session, config, definition, rate } = input;
  const effectiveId = session.model_id ?? definition?.model_id ?? config.default_model ?? null;
  const row = findModel(config, effectiveId === null ? undefined : effectiveId);
  const model: ModelState = {
    model_id: session.model_id,
    name: row?.name ?? row?.id ?? effectiveId ?? "",
    vision: row === undefined ? false : acceptsImages(row),
    source:
      session.model_id !== null
        ? "session"
        : definition?.model_id !== null && definition?.model_id !== undefined
          ? "agent"
          : "default",
  };
  const levels = levelsOf(row);
  const selected = session.reasoning_level;
  const thinking: ThinkingState =
    levels.length === 0
      ? { levels, selected, source: "not_adjustable", params: {} }
      : selected === null
        ? { levels, selected, source: "following_default", params: {} }
        : !levels.includes(selected)
          ? { levels, selected, source: "custom", params: {} }
          : { levels, selected, source: "manual", params: {} };
  const blocks = statusBlocksOf({
    model,
    thinking,
    last_tokens: session.last_tokens,
    total_tokens: session.total_tokens,
    context_window: row?.context_window ?? null,
    rate,
    working: session.state === "working",
    status: session.state,
    input_paused: session.input_paused,
    output_paused: session.output_paused,
    alive: session.alive,
  });
  return { model, thinking, blocks, rateSample: rate };
}

export class SessionRateSampler {
  private readonly meter = new TokenRateMeter();
  private messageKey = "";
  private seen = { text: 0, reasoning: 0 };
  private running = false;
  private baseline = 0;

  sample(reading: RateReading, now: number = Date.now()): RateSample {
    const busy = reading.state === "working";
    if (busy && !this.running) this.begin(reading, now);
    if (busy || this.running) this.feed(reading, now);
    if (!busy && this.running) this.end(reading, now);
    return this.meter.snapshot(now);
  }

  private begin(reading: RateReading, now: number): void {
    this.running = true;
    this.meter.begin(now);
    this.messageKey = "";
    this.seen = { text: 0, reasoning: 0 };
    this.baseline = completionTokens(reading.messages);
  }

  private feed(reading: RateReading, now: number): void {
    const writing = progressOf(reading);
    if (writing === undefined) return;
    if (writing.id !== this.messageKey) {
      this.messageKey = writing.id;
      this.seen = { text: 0, reasoning: 0 };
    }
    const added =
      writing.text.slice(Math.min(this.seen.text, writing.text.length)) +
      writing.reasoning.slice(Math.min(this.seen.reasoning, writing.reasoning.length));
    if (added !== "") this.meter.addDelta(added, now);
    this.seen = { text: writing.text.length, reasoning: writing.reasoning.length };
  }

  private end(reading: RateReading, now: number): void {
    this.running = false;
    this.meter.setExact(completionTokens(reading.messages) - this.baseline);
    this.meter.finish(now);
  }
}

interface Writing {
  readonly id: string;
  readonly text: string;
  readonly reasoning: string;
}

const NO_STREAM: MessageStream = { text: "", reasoning: "" };

function progressOf(reading: RateReading): Writing | undefined {
  const message = lastAssistant(reading.messages);
  if (message === undefined) return undefined;
  const id = message.id;
  const stream = id === undefined ? NO_STREAM : reading.streamOf(id);
  const text = typeof message.content === "string" ? message.content : "";
  const reasoning = message.reasoning?.text ?? "";
  return {
    id: id ?? "",
    text: text.length >= stream.text.length ? text : stream.text,
    reasoning: reasoning.length >= stream.reasoning.length ? reasoning : stream.reasoning,
  };
}

function lastAssistant(messages: readonly AgentNS.Message[]): AgentNS.Message | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role === "assistant") return message;
  }
  return undefined;
}

function completionTokens(messages: readonly AgentNS.Message[]): number {
  let total = 0;
  for (const message of messages) {
    const used = message.usage?.completion_tokens;
    if (typeof used === "number" && Number.isFinite(used)) total += used;
  }
  return total;
}
