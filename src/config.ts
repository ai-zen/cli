import type { AgentNS, ChatParams } from "@ai-zen/agents-core";
import type { McpLayer, McpServer } from "@ai-zen/agents-sdk";

interface ThresholdLines {
  handoff?: number;
  guard?: number;
}

export interface EndpointDefinition {
  id: string;
  name?: string;
  baseUrl: string;
  apiKey: string;
  description?: string;
  capabilities?: { readonly filesApi: boolean };
  headers?: Readonly<Record<string, string>>;
  providerSessionHeader?: string;
}

export interface ModelDefinition {
  id: string;
  name?: string;
  endpointId?: string;
  modelName?: string;
  family?: string;
  vision?: boolean;
  reasoningLevels?: readonly string[];
  reasoningVisibility?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  defaultParams?: Readonly<Record<string, unknown>>;
  primary?: boolean;
  description?: string;
  custom?: boolean;
  version?: number;
}

export interface ImageModelDefinition {
  id: string;
  name?: string;
  endpointId?: string;
  modelName?: string;
  description?: string;
  defaultSize?: string;
  defaultQuality?: string;
  custom?: boolean;
  version?: number;
}

type PermissionRule = { allow: string[] } | { deny: string[] };

interface AgentPermissions {
  tools?: PermissionRule;
  skills?: PermissionRule;
  mcps?: PermissionRule;
}

export interface AgentDefinition {
  id: string;
  name?: string;
  description?: string;
  messages?: AgentNS.Message[];
  modelId?: string;
  tokenThresholds?: ThresholdLines;
  modelParams?: ChatParams;
  permissions?: AgentPermissions;
  createdAt?: string;
  updatedAt?: string;
  version?: number;
  custom?: boolean;
}

export interface ConfigDocument {
  endpoints: readonly EndpointDefinition[];
  models: readonly ModelDefinition[];
  imageModels: readonly ImageModelDefinition[];
}

export type ViewMode = "detailed" | "brief";

export interface Preferences {
  language: string;
  autoTitle: boolean;
  maxToolOutput: number;
  abortedMessageStrategy: string;
  abortedToolRoundStrategy: string;
  defaultAgent: string | null;
  defaultModel: string | null;
  defaultImageModel: string | null;
  defaultMigrationModel: string | null;
  namingModel: string | null;
  viewMode: ViewMode;
}

export type AppConfig = ConfigDocument & Preferences;

export function parseConfigDocument(value: unknown): ConfigDocument {
  if (!isRecord(value)) {
    throw new Error(`config.get did not return a config document (got ${shapeOf(value)})`);
  }
  return {
    endpoints: entriesOf(value["endpoints"]) as EndpointDefinition[],
    models: entriesOf(value["models"]) as ModelDefinition[],
    imageModels: entriesOf(value["imageModels"]) as ImageModelDefinition[],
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
  if (Array.isArray(value)) return "数组";
  return typeof value;
}
