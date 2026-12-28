import type { AgentDefinition, AppConfig } from "./config.js";

export interface AgentList {
  agents: AgentDefinition[];
  default_agent_id: string | null;
}

export function toDefinition(value: unknown): AgentDefinition {
  return value as AgentDefinition;
}

export function agentListOf(
  rows: readonly unknown[],
  config: Pick<AppConfig, "default_agent">,
): AgentList {
  return {
    agents: rows.map(toDefinition),
    default_agent_id: config.default_agent ?? null,
  };
}

export function findAgent(list: AgentList, id: string | undefined): AgentDefinition | undefined {
  if (!id) return undefined;
  return list.agents.find((agent) => agent.id === id);
}
