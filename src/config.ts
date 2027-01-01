import type { AgentNS, ChatParams } from "@ai-zen/agents-core";
import type {
  Dimension,
  EndpointRow,
  ImageModelRow,
  McpLayer,
  McpServer,
  TextModelRow,
  ViewMode,
} from "@ai-zen/agents-sdk";

export type { ViewMode };

interface ThresholdLines {
  handoff?: number;
  guard?: number;
}

export type EndpointDefinition = Partial<EndpointRow> & Pick<EndpointRow, "id">;

export type ModelDefinition = Partial<TextModelRow> &
  Pick<TextModelRow, "id"> & {
    readonly description?: string;
    readonly primary?: boolean;
  };

export type ImageModelDefinition = Partial<ImageModelRow> &
  Pick<ImageModelRow, "id"> & {
    readonly description?: string;
  };

type PermissionRule = { readonly allow: readonly string[] } | { readonly deny: readonly string[] };

type AgentPermissions = Partial<Record<Dimension, PermissionRule>>;

export interface AgentDefinition {
  id: string;
  name?: string;
  description?: string;
  messages?: AgentNS.Message[];
  model_id?: string;
  token_thresholds?: ThresholdLines;
  model_params?: ChatParams;
  permissions?: AgentPermissions;
  created_at?: string;
  updated_at?: string;
  version?: number;
  custom?: boolean;
}

export interface ConfigDocument {
  endpoints: readonly EndpointDefinition[];
  models: readonly ModelDefinition[];
  image_models: readonly ImageModelDefinition[];
}

export interface Preferences {
  language: string;
  auto_title: boolean;
  max_tool_output: number;
  aborted_strategy: string;
  default_agent: string | null;
  default_model: string | null;
  default_image_model: string | null;
  default_migration_model: string | null;
  naming_model: string | null;
  view_mode: ViewMode;
  bell_on_idle: boolean;
}

export type AppConfig = ConfigDocument & Preferences;

export function parseConfigDocument(value: unknown): ConfigDocument {
  if (!isRecord(value)) {
    throw new Error(`config.get did not return a config document (got ${shapeOf(value)})`);
  }
  return {
    endpoints: entriesOf(value["endpoints"]) as EndpointDefinition[],
    models: entriesOf(value["models"]) as ModelDefinition[],
    image_models: entriesOf(value["image_models"]) as ImageModelDefinition[],
  };
}

// 判据只写在 acceptsImages 一处：各处直接读 model.vision 时，非 true 的值会在一处算收、另一处算不收，且两边都不报错
export function acceptsImages(model: ModelDefinition): boolean {
  return model.vision === true;
}

export type McpScope = McpLayer;

export type McpEditableScope = "user" | "workspace";

export const MCP_SCOPE_OF: Record<McpEditableScope, McpScope> = {
  user: "user",
  workspace: "workspaceAiZen",
};

export type McpServerDefinition = McpServer;

export interface McpEntry {
  scope: McpScope;
  server: McpServerDefinition;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function entriesOf(value: unknown): unknown[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => isRecord(item) && textOf(item["id"]) !== undefined);
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function shapeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}
