import type {
  AgentDefinition,
  AppConfig,
  EndpointDefinition,
  ImageModelDefinition,
  ModelDefinition,
} from "../../config.js";
import type { McpEditableScope, McpEntry } from "../../config.js";
import type { HostClient } from "../../server-client/index.js";
import type { OpenEditor } from "./prompt-editor.js";

export interface WizardHost {
  readonly api: HostClient["api"];
}

export type AgentDefinitionInput = Omit<AgentDefinition, "createdAt" | "updatedAt">;
export type AgentChange = Partial<Omit<AgentDefinition, "id" | "createdAt">>;
export type ModelChange = Partial<Omit<ModelDefinition, "id">>;
export type EndpointChange = Partial<Omit<EndpointDefinition, "id">>;
export type ImageModelChange = Partial<Omit<ImageModelDefinition, "id">>;

export interface DefaultsChange {
  defaultAgent?: string | null;
  defaultModel?: string | null;
  defaultMigrationModel?: string | null;
  defaultImageModel?: string | null;
  namingModel?: string | null;
}

export interface GlobalChange {
  maxToolOutput?: number;
  abortedMessageStrategy?: AppConfig["abortedMessageStrategy"];
  abortedToolRoundStrategy?: AppConfig["abortedToolRoundStrategy"];
  autoTitle?: boolean;
}

export type EndpointField = "apiKey" | "baseUrl";

export type AgentTextField = "prompt" | "function-description" | "function-parameters";

export type DefaultTarget =
  | "defaultAgent"
  | "defaultModel"
  | "defaultMigrationModel"
  | "defaultImageModel"
  | "namingModel"
  | "abortedMessageStrategy"
  | "abortedToolRoundStrategy"
  | "autoTitle";

export type WizardStep =
  | { kind: "menu" }
  | { kind: "onboarding" }
  | { kind: "onboarding-key"; endpointId: string }
  | { kind: "defaults" }
  | { kind: "pick-default"; target: DefaultTarget; endpointId?: string }
  | { kind: "endpoints" }
  | { kind: "endpoint"; endpointId: string }
  | { kind: "models" }
  | { kind: "models-of-endpoint"; endpointId: string }
  | { kind: "model"; modelId: string }
  | { kind: "image-models" }
  | { kind: "image-model"; modelId: string }
  | { kind: "max-tool-output" }
  | { kind: "new-endpoint"; field: "name" | "baseUrl" | "apiKey"; draft: NewEndpointDraft }
  | { kind: "new-model"; endpointId: string }
  | { kind: "new-model-family"; endpointId: string; name: string }
  | { kind: "new-image-model" }
  | { kind: "mcp"; scope: McpEditableScope }
  | { kind: "mcp-server"; scope: McpEditableScope; serverName: string }
  | { kind: "mcp-new"; scope: McpEditableScope }
  | { kind: "mcp-kv"; scope: McpEditableScope; serverName: string; field: "env" | "headers" }
  | { kind: "agents" }
  | { kind: "agent"; agentId: string }
  | { kind: "agent-perms"; agentId: string }
  | { kind: "agent-model"; agentId: string; endpointId?: string }
  | { kind: "agent-text"; agentId: string; field: AgentTextField }
  | { kind: "agent-new" }
  | { kind: "edit"; field: EndpointField; endpointId: string };

export const NEW_ENDPOINT = "__new_endpoint__";
export const NEW_MODEL = "__new_model__";
export const NEW_IMAGE_MODEL = "__new_image_model__";
export const SWITCH_SCOPE = "__mcp_switch_scope__";
export const NEW_MCP_SERVER = "__new_mcp_server__";
export const NEW_AGENT = "__new_agent__";

export interface NewEndpointDraft {
  name: string;
  baseUrl: string;
  apiKey: string;
}

export interface WizardCloseResult {
  dirty: boolean;
  summary: string[];
  onboardedModelId?: string;
}

export interface ConfigWizardProps {
  host: WizardHost;
  workspaceId: string;
  config: AppConfig;
  agents: AgentDefinition[];
  servers: McpEntry[];
  sessionsByAgent?: Record<string, number> | null;
  initialStep?: WizardStep;
  openEditor?: OpenEditor;
  terminalSize?: { columns: number; rows: number };
  onboarding?: boolean;
  closeOnSave?: boolean;
  onClose: (result: WizardCloseResult) => void;
}
