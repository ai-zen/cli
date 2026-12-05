import type {
  AgentDefinition,
  AppConfig,
  EndpointDefinition,
  ImageModelDefinition,
  McpServerDefinition,
  ModelDefinition,
  TokenThresholds,
} from "@ai-zen/agents-sdk";

export type {
  AgentDefinition,
  AppConfig,
  EndpointDefinition,
  ImageModelDefinition,
  McpServerDefinition,
  ModelDefinition,
  TokenThresholds,
};

export type McpScope = "workspace" | "workspaceAiZen" | "workspaceAgents" | "user" | "userAgents";

export type McpEditableScope = "user" | "workspace";

export const MCP_SCOPE_OF: Record<McpEditableScope, McpScope> = {
  user: "user",
  workspace: "workspaceAiZen",
};

export interface McpEntry {
  scope: McpScope;
  server: McpServerDefinition;
}
