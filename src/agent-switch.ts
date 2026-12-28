import type { AgentList } from "./agents-store.js";
import type { AppConfig } from "./config.js";
import { findModel } from "./config-editor.js";
import { t } from "./i18n/index.js";

interface AgentChoice {
  id: string;
  name: string;
  model_id?: string;
  model_name?: string;
}

export function listAgentChoices(config: AppConfig, list: AgentList): AgentChoice[] {
  return list.agents.map((agent) => {
    const model_id = agent.model_id ?? config.default_model ?? undefined;
    const model = findModel(config, model_id);
    return {
      id: agent.id,
      name: agent.name || agent.id,
      model_id,
      model_name: model ? model.name || model.id : model_id,
    };
  });
}

type AgentSwitchCheck =
  { ok: true; summary: string } | { ok: false; name: string; reason?: string };

interface CheckAgentSwitchOptions {
  config: AppConfig;
  list: AgentList;
  target_agent_id: string;
}

export function checkAgentSwitch(options: CheckAgentSwitchOptions): AgentSwitchCheck {
  const choice = listAgentChoices(options.config, options.list).find(
    (item) => item.id === options.target_agent_id,
  );
  if (!choice) {
    return {
      ok: false,
      name: options.target_agent_id,
      reason: t("agentSwitch.err.agentMissing", { id: options.target_agent_id }),
    };
  }

  return {
    ok: true,
    summary: t("agentSwitch.summary", {
      name: choice.name,
      id: choice.id,
      model: choice.model_name ?? choice.model_id ?? "",
      model_id: choice.model_id ?? "",
    }),
  };
}
