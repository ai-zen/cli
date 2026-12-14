import type {
  AgentDefinition,
  AppConfig,
  EndpointDefinition,
  ImageModelDefinition,
  ModelDefinition,
} from "../../config.js";
import type { AbortedMessageStrategy, AbortedToolRoundStrategy } from "@ai-zen/agents-core";
import type { McpEditableScope, McpEntry } from "../../config.js";
import type { HostHandles } from "../../server-client/connection.js";
import type { OpenEditor } from "./prompt-editor.js";

/**
 * 向导手里那一台宿主：调用口，加一条「这一台装了哪几颗模块」的快照。
 *
 * 调用口是宿主那条连接上按过程表派生的那一只（`api["config.get"].query()`）：旧版这一格是
 * `HostClient["api"]`（`@ai-zen/agents-client` 那个包），今天那个包不在仓库里，形状由 SDK 的过程表
 * 派生（与 `connection.ts` 的 `HostHandles` 取法相同）。四张模块表已经静态写进那一张表，所以
 * `config.mcp.*` 三条也在类型上 —— 宿主装没装 mcp 那一颗不由类型说，由 `modules` 说。
 */
export type WizardApi = HostHandles["api"];

export interface WizardHost {
  readonly api: WizardApi;
  /**
   * 这一台根上装着的模块名（`host.initialize` 的快照，`HostHandles.modules`）。
   *
   * 只干一件事：菜单里露不露 MCP 那一项。调用口上的名字是静态写全的，没装 mcp 那一颗的宿主调它那些
   * 过程拿到的是 `procedure-missing`；但界面不该先把入口画出来再让人撞上那句话。
   */
  readonly modules: readonly string[];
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
  // 这两格是线上认的两档（`config.update` 的入参就是这两个联合），旧版取 `AppConfig[...]` 也是它 ——
  // 本仓 `AppConfig` 照文件写，那两格是裸字符串，拿去调用口会被类型拒
  abortedMessageStrategy?: AbortedMessageStrategy;
  abortedToolRoundStrategy?: AbortedToolRoundStrategy;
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
