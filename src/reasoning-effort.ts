import { REASONING_LEVELS } from "@ai-zen/agents-core";
import type { ChatParams, ReasoningLevel } from "@ai-zen/agents-core";

import type { AgentDefinition, AppConfig } from "./config.js";
import { findModel } from "./config-editor.js";
import type { ThinkingState } from "./types/session.js";
import { t } from "./i18n/index.js";

export const KNOWN_EFFORT_LEVELS: readonly string[] = [...REASONING_LEVELS];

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

export function thinkingView(thinking: ThinkingState): { text: string; dimmed: boolean } {
  if (!isAdjustable(thinking)) return { text: t("effort.unsupported"), dimmed: true };
  if (thinking.source === "manual" && thinking.selected !== null) {
    return { text: effortLabel(thinking.selected), dimmed: thinking.selected === "off" };
  }
  if (thinking.source === "custom") return { text: t("effort.custom"), dimmed: false };
  return { text: t("effort.default"), dimmed: false };
}

export function levelsOf(model: { reasoning_levels?: readonly string[] } | undefined): string[] {
  const declared = model?.reasoning_levels ?? [];
  return REASONING_LEVELS.filter((level) => declared.includes(level));
}

export function thinkingOf(levels: readonly string[], selected: string | null): ThinkingState {
  if (levels.length === 0) return { levels, selected, source: "not_adjustable" };
  if (selected === null) return { levels, selected: null, source: "following_default" };
  if (!levels.includes(selected)) return { levels, selected, source: "custom" };
  return { levels, selected, source: "manual" };
}

export function agentThinkingOf(
  definition: AgentDefinition,
  config: Pick<AppConfig, "models" | "default_model">,
): ThinkingState {
  const model = findModel(config, definition.model_id ?? config.default_model);
  return thinkingOf(levelsOf(model), definition.model_params?.reasoning_level ?? null);
}

export function modelParamsWithLevel(
  current: ChatParams | undefined,
  level: string | null,
): ChatParams {
  const next: ChatParams = { ...current };
  delete next.reasoning_level;
  if (level !== null) next.reasoning_level = level as ReasoningLevel;
  return next;
}
