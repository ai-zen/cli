import type { AgentList } from "./agents-store.js";
import { topLevelAgents } from "./agents-store.js";
import type { AppConfig } from "./config.js";
import { findModel } from "./config-editor.js";
import { t } from "./i18n/index.js";

export interface AgentChoice {
  id: string;
  name: string;
  modelId?: string;
  modelName?: string;
}

export function listAgentChoices(config: AppConfig, list: AgentList): AgentChoice[] {
  return topLevelAgents(list).map((agent) => {
    const modelId = agent.modelId ?? config.defaultModel ?? undefined;
    const model = findModel(config, modelId);
    return {
      id: agent.id,
      name: agent.name || agent.id,
      modelId,
      modelName: model ? model.name || model.id : modelId,
    };
  });
}

export type AgentSwitchCheck =
  { ok: true; summary: string } | { ok: false; name: string; reason?: string };

export interface CheckAgentSwitchOptions {
  config: AppConfig;
  list: AgentList;
  targetAgentId: string;
}

export function checkAgentSwitch(options: CheckAgentSwitchOptions): AgentSwitchCheck {
  const choice = listAgentChoices(options.config, options.list).find(
    (item) => item.id === options.targetAgentId,
  );
  if (!choice) {
    return {
      ok: false,
      name: options.targetAgentId,
      reason: t("agentSwitch.err.agentMissing", { id: options.targetAgentId }),
    };
  }

  return {
    ok: true,
    summary: t("agentSwitch.summary", {
      name: choice.name,
      id: choice.id,
      model: choice.modelName ?? choice.modelId ?? "",
      modelId: choice.modelId ?? "",
    }),
  };
}
