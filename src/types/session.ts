import type { AgentNS } from "@ai-zen/agents-core";

import type { SessionMirrorSnapshot } from "../server-client/index.js";

export interface ThinkingState {
  levels: readonly string[];
  selected: string | null;
  source: "following_default" | "manual" | "custom" | "not_adjustable";
  params: Record<string, unknown>;
}

export interface ModelState {
  modelId: string | null;
  name: string;
  vision: boolean;
  source: "agent" | "session";
}

export type NoticeView = SessionMirrorSnapshot["notices"][number];

export type NoticeLevel = NoticeView["level"];

export type NoticeTone = "info" | "warn" | "error";

export interface MessageInput {
  content: AgentNS.MessageContent;
  assetIds?: string[];
}
