import type {
  AgentDefinition,
  AppConfig,
  EndpointDefinition,
  ImageModelDefinition,
  ModelDefinition,
} from "../../config.js";
import type { McpEditableScope, McpEntry } from "../../config.js";
import type { HostHandles } from "../../server-client/connection.js";
import type { OpenEditor } from "./prompt-editor.js";

export type WizardClient = HostHandles["client"];

export interface WizardHost {
  readonly client: WizardClient;
  readonly modules: readonly string[];
}

export type AgentDefinitionInput = Omit<AgentDefinition, "created_at" | "updated_at">;
export type AgentChange = Partial<Omit<AgentDefinition, "id" | "created_at">>;
export type ModelChange = Partial<Omit<ModelDefinition, "id">>;
export type EndpointChange = Partial<Omit<EndpointDefinition, "id">>;
export type ImageModelChange = Partial<Omit<ImageModelDefinition, "id">>;

export type EndpointField = "api_key" | "base_url";

type AgentTextField = "prompt";

export type WizardStep =
  | { kind: "menu" }
  | { kind: "onboarding" }
  | { kind: "onboarding-key"; endpoint_id: string }
  | { kind: "settings" }
  | { kind: "plugins" }
  | { kind: "endpoints" }
  | { kind: "endpoint"; endpoint_id: string }
  | { kind: "models" }
  | { kind: "models-of-endpoint"; endpoint_id: string }
  | { kind: "model"; model_id: string }
  | { kind: "image-models" }
  | { kind: "image-model"; model_id: string }
  | { kind: "new-endpoint"; field: "name" | "base_url" | "api_key"; draft: NewEndpointDraft }
  | { kind: "new-model"; endpoint_id: string }
  | { kind: "new-model-family"; endpoint_id: string; name: string }
  | { kind: "new-image-model" }
  | { kind: "mcp"; scope: McpEditableScope }
  | { kind: "mcp-server"; scope: McpEditableScope; serverName: string }
  | { kind: "mcp-new"; scope: McpEditableScope }
  | { kind: "mcp-kv"; scope: McpEditableScope; serverName: string; field: "env" | "headers" }
  | { kind: "agents" }
  | { kind: "agent"; agent_id: string }
  | { kind: "agent-perms"; agent_id: string }
  | { kind: "agent-model"; agent_id: string; endpoint_id?: string }
  | { kind: "agent-text"; agent_id: string; field: AgentTextField }
  | { kind: "agent-new" }
  | { kind: "edit"; field: EndpointField; endpoint_id: string };

export const NEW_ENDPOINT = "__new_endpoint__";
export const NEW_MODEL = "__new_model__";
export const NEW_IMAGE_MODEL = "__new_image_model__";
export const SWITCH_SCOPE = "__mcp_switch_scope__";
export const NEW_MCP_SERVER = "__new_mcp_server__";
export const NEW_AGENT = "__new_agent__";

export interface NewEndpointDraft {
  name: string;
  base_url: string;
  api_key: string;
}

export interface WizardCloseResult {
  dirty: boolean;
  summary: string[];
  onboarded_model_id?: string;
}

export interface ConfigWizardProps {
  host: WizardHost;
  workspace_id: string;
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
