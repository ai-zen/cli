import type { AgentDefinition, AppConfig } from "./config.js";

export interface AgentList {
  agents: AgentDefinition[];
  defaultAgentId: string | null;
}

export function toDefinition(value: unknown): AgentDefinition {
  return value as AgentDefinition;
}

export function agentListOf(
  definitions: readonly unknown[],
  config: Pick<AppConfig, "defaultAgent">,
): AgentList {
  return {
    agents: definitions.map(toDefinition),
    defaultAgentId: config.defaultAgent ?? null,
  };
}

export function isSubAgent(agent: AgentDefinition): boolean {
  return agent.function !== undefined;
}

export function agentKindLabel(agent: AgentDefinition): string {
  return isSubAgent(agent) ? "Sub-agent" : "Agent";
}

export function topLevelAgents(list: AgentList): AgentDefinition[] {
  return list.agents.filter((agent) => !isSubAgent(agent));
}

export function subAgentList(list: AgentList): AgentDefinition[] {
  return list.agents.filter(isSubAgent);
}

export function findAgent(list: AgentList, id: string | undefined): AgentDefinition | undefined {
  if (!id) return undefined;
  return list.agents.find((agent) => agent.id === id);
}
