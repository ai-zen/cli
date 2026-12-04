/**
 * 思考档位在 CLI 侧的文案，外加两处纯函数：读现状（{@link agentThinkingOf}）与改现状
 * （{@link modelParamsWithLevel}）。
 *
 * 档位现在是模型上的一行事实（`ModelDefinition.reasoningLevels`），不是「参数补丁表」——
 * 于是这里不再需要反查：定义上的 `modelParams.reasoningLevel` 就是它算哪一档，写回去也只是
 * 一个字段。谁把档位翻成厂商参数（`reasoning_effort` 还是 `thinking.type`）在 SDK 的方言里，
 * 客户端不认识任何一家厂商。
 *
 * 文案（` 低 ` / ` 跟随模型默认 ` / `—`）与状态栏那一格在 {@link thinkingView}。
 */

import type { ChatParams, ReasoningLevel } from "@ai-zen/agents-core";

import type { AgentDefinition, AppConfig } from "./config.js";
import { findModel } from "./config-editor.js";
import type { ThinkingState } from "./session/types.js";
import { t } from "./i18n/index.js";

/** 已知档位名：显示文案在外，未收录的名字直接显示原文 */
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

/**
 * 档位的显示名（如「高」/「跟随模型默认」）。
 *
 * 汇总文案与选择器都得说同一个词，所以收在这里：命令层的 summary 各拼一句不同的句子，但里面
 * 那个档位名必须是同一个函数算出来的。
 */
export function effortLabelText(effort: string | null): string {
  return effort === null
    ? t("effort.followDefault")
    : t("effort.quoted", { label: effortLabel(effort) });
}

export function isAdjustable(thinking: ThinkingState): boolean {
  return thinking.source !== "not_adjustable" && thinking.levels.length > 0;
}

/** 关掉的档位：状态栏里该置灰（判断依据是档位值，不是文案） */
function isOffLevel(level: string): boolean {
  return level === "off" || level === "none";
}

/**
 * 状态栏用的思考强度视图：文案 + 是否置灰。
 *
 * 三句话，全部来自宿主给的 `source` / `selected`：
 *   - `not_adjustable`：这个模型没有档位 → `—`，置灰；
 *   - `manual`：现在就是某一档 → 档位名；`off` / `none` 置灰；
 *   - `following_default`：没设过档位，跟着模型默认走 → 「默认」，不置灰。
 *
 * 合成一个对象返回，是为了让调用方一次取全 —— 分成两个函数容易出现「文案更新了、
 * 置灰没跟上」这种漂移。
 */
export function thinkingView(thinking: ThinkingState): { text: string; dimmed: boolean } {
  if (!isAdjustable(thinking)) return { text: t("effort.unsupported"), dimmed: true };
  if (thinking.source === "manual" && thinking.selected !== null) {
    return { text: effortLabel(thinking.selected), dimmed: isOffLevel(thinking.selected) };
  }
  // `custom` 只剩一种来源：配置里手写过 `modelParams`，但写的不是这个模型声明的档位。
  if (thinking.source === "custom") return { text: t("effort.custom"), dimmed: false };
  return { text: t("effort.default"), dimmed: false };
}

/** 一个模型能选哪几档（没写就是不可调） */
export function levelsOf(model: { reasoningLevels?: ReasoningLevel[] } | undefined): string[] {
  return [...(model?.reasoningLevels ?? [])];
}

/**
 * 一条 AgentDefinition 现在的思考档位现状（派生视图，与 `session/types.ts` 的 `ThinkingState` 同形）。
 *
 * 生效模型按三级解析的第二、三级算（`definition.modelId` → `config.defaultModel`）：定义上那一层
 * 写的是什么，决定用这个 AgentDefinition 新开的会话会拿到哪一档，而会话级覆盖另有一格。
 *
 * 三个 `source` 的含义：`not_adjustable` = 模型没声明档位；`following_default` = 定义上没选档位；
 * `manual` = 选了一档；`custom` = 写了一个这个模型没声明的档位（有人手改过配置）。
 */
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

/**
 * 定义上的 `modelParams` 换成某一档（或清掉）之后应该长成什么。
 *
 * 只动 `reasoningLevel` 这一格：别的参数（`temperature` 之类）不归这一层管，原样留着。
 * 空的结果保持 `{}` 而不是删掉这一格：`agentDefinition.update` 是合并语义（`undefined` = 不改
 * 这一项），所以「清掉档位」在 wire 上就是一份没有那一格的参数表。
 */
export function modelParamsWithLevel(
  current: ChatParams | undefined,
  level: string | null,
): ChatParams {
  const next: ChatParams = { ...current };
  delete next.reasoningLevel;
  if (level !== null) next.reasoningLevel = level as ReasoningLevel;
  return next;
}
