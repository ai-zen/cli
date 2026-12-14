import type { ChatParams, ReasoningLevel } from "@ai-zen/agents-core";

import type { AgentDefinition, AppConfig } from "./config.js";
import { findModel } from "./config-editor.js";
import type { ThinkingState } from "./types/session.js";
import { t } from "./i18n/index.js";

export const KNOWN_EFFORT_LEVELS: readonly string[] = [
  "off",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export function effortLabel(level: string): string {
  return KNOWN_EFFORT_LEVELS.includes(level) ? t(`effort.${level}`) : level;
}

export function effortLabelText(effort: string | null): string {
  return effort === null
    ? t("effort.followDefault")
    : t("effort.quoted", { label: effortLabel(effort) });
}

export function isAdjustable(thinking: ThinkingState): boolean {
  return thinking.source !== "not_adjustable" && thinking.levels.length > 0;
}

function isOffLevel(level: string): boolean {
  return level === "off" || level === "none";
}

export function thinkingView(thinking: ThinkingState): { text: string; dimmed: boolean } {
  if (!isAdjustable(thinking)) return { text: t("effort.unsupported"), dimmed: true };
  if (thinking.source === "manual" && thinking.selected !== null) {
    return { text: effortLabel(thinking.selected), dimmed: isOffLevel(thinking.selected) };
  }
  if (thinking.source === "custom") return { text: t("effort.custom"), dimmed: false };
  return { text: t("effort.default"), dimmed: false };
}

export function levelsOf(model: { reasoningLevels?: readonly string[] } | undefined): string[] {
  return [...(model?.reasoningLevels ?? [])];
}

export function agentThinkingOf(
  definition: AgentDefinition,
  config: Pick<AppConfig, "models" | "defaultModel">,
): ThinkingState {
  const model = findModel(config, definition.modelId ?? config.defaultModel);
  const levels = levelsOf(model);
  const selected = definition.modelParams?.reasoningLevel ?? null;

  if (levels.length === 0) {
    return { levels, selected: null, source: "not_adjustable", params: {} };
  }

  if (selected === null) {
    return { levels, selected: null, source: "following_default", params: {} };
  }

  if (!levels.includes(selected)) {
    return { levels, selected: null, source: "custom", params: {} };
  }

  return { levels, selected, source: "manual", params: {} };
}

export function modelParamsWithLevel(
  current: ChatParams | undefined,
  level: string | null,
): ChatParams {
  const next: ChatParams = { ...current };
  delete next.reasoningLevel;
  if (level !== null) next.reasoningLevel = level as ReasoningLevel;
  return next;
}
