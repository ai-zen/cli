import type {
  AgentDefinition,
  EndpointDefinition,
  ImageModelDefinition,
  McpEditableScope,
  McpServerDefinition,
  ModelDefinition,
} from "../../config.js";
import type { DetailField } from "./detail.js";
import { createFieldContext, type FieldWriters } from "./fields-kit.js";
import { buildAgentFields, buildAgentPermFields } from "./fields-agent.js";
import { buildEndpointFields } from "./fields-endpoint.js";
import { buildMcpServerFields } from "./fields-mcp.js";
import { buildImageModelFields, buildModelFields } from "./fields-model.js";
import type { AppConfig } from "../../config.js";
import type { WizardStep } from "./types.js";

export type { FieldWriters } from "./fields-kit.js";

export interface FieldBuilders {
  endpointFields: (endpoint: EndpointDefinition) => DetailField[];
  modelFields: (model: ModelDefinition) => DetailField[];
  imageModelFields: (model: ImageModelDefinition) => DetailField[];
  mcpServerFields: (
    scope: McpEditableScope,
    server: McpServerDefinition,
    siblingIds: readonly string[],
  ) => DetailField[];
  agentFields: (agent: AgentDefinition) => DetailField[];
  agentPermFields: (agent: AgentDefinition) => DetailField[];
}

export function createFieldBuilders(deps: {
  config: AppConfig;
  writers: FieldWriters;
  go: (next: WizardStep) => void;
}): FieldBuilders {
  const ctx = createFieldContext(deps);
  return {
    endpointFields: (endpoint) => buildEndpointFields(ctx, endpoint),
    modelFields: (model) => buildModelFields(ctx, model),
    imageModelFields: (model) => buildImageModelFields(ctx, model),
    mcpServerFields: (scope, server, siblingIds) =>
      buildMcpServerFields(ctx, scope, server, siblingIds),
    agentFields: (agent) => buildAgentFields(ctx, agent),
    agentPermFields: (agent) => buildAgentPermFields(ctx, agent),
  };
}
