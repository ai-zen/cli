import { AgentNS, Message } from "@ai-zen/agents-core";
import type {
  AgentDefinition,
  ConfigDocument,
  EndpointDefinition,
  ModelDefinition,
} from "./config.js";
import { t } from "./i18n/index.js";

export function findModel(
  config: Pick<ConfigDocument, "models">,
  modelId: string | null | undefined,
): ModelDefinition | undefined {
  if (!modelId) return undefined;
  return config.models.find((model) => model.id === modelId);
}

export function findEndpoint(
  config: Pick<ConfigDocument, "endpoints">,
  endpointId: string | null | undefined,
): EndpointDefinition | undefined {
  if (!endpointId) return undefined;
  return config.endpoints.find((endpoint) => endpoint.id === endpointId);
}

export function modelsUsingEndpoint(
  config: Pick<ConfigDocument, "models">,
  endpointId: string,
): ModelDefinition[] {
  return config.models.filter((model) => model.endpointId === endpointId);
}

export function primaryModelOf(
  config: Pick<ConfigDocument, "models">,
  endpointId: string,
): ModelDefinition | undefined {
  return config.models.find((model) => model.endpointId === endpointId && model.primary === true);
}

export function endpointHasKey(
  config: Pick<ConfigDocument, "endpoints">,
  endpointId: string,
): boolean {
  return (findEndpoint(config, endpointId)?.apiKey ?? "") !== "";
}

export function maskSecret(secret: string): string {
  if (!secret) return "";
  if (secret.length <= 8) return "…";
  return `${secret.slice(0, 3)}…${secret.slice(-4)}`;
}

interface CredentialInfo {
  modelId: string;
  modelName: string;
  endpointId: string;
  endpointName: string;
  baseUrl: string;
  apiKeyMasked: string;
  configured: boolean;
}

export function resolveCredential(
  config: Pick<ConfigDocument, "models" | "endpoints">,
  modelId: string | undefined,
): CredentialInfo | undefined {
  const model = findModel(config, modelId);
  if (!model) return undefined;
  const endpoint = findEndpoint(config, model.endpointId);
  if (!endpoint) return undefined;
  return {
    modelId: model.id,
    modelName: model.name || model.id,
    endpointId: endpoint.id,
    endpointName: endpoint.name || endpoint.id,
    baseUrl: endpoint.baseUrl,
    apiKeyMasked: maskSecret(endpoint.apiKey),
    configured: endpoint.apiKey !== "",
  };
}

export function summarizeEndpoints(config: Pick<ConfigDocument, "endpoints">): string {
  if (config.endpoints.length === 0) return t("common.noEndpoints");
  return config.endpoints
    .map((endpoint) => `${endpoint.name || endpoint.id} ${endpoint.apiKey ? "✓" : "✗"}`)
    .join(" · ");
}

interface EndpointKeyState {
  endpointName: string | null;
  ready: boolean;
}

export function endpointKeyState(
  config: Pick<ConfigDocument, "endpoints">,
  model: ModelDefinition,
): EndpointKeyState {
  const endpoint = findEndpoint(config, model.endpointId);
  if (!endpoint) return { endpointName: null, ready: false };
  return { endpointName: endpoint.name || endpoint.id, ready: endpoint.apiKey !== "" };
}

interface ApiKeyGuide {
  vendor: string;
  url?: string;
}

const VENDOR_GUIDES: ReadonlyArray<{ match: string; vendorKey: string; url: string }> = [
  {
    match: "bigmodel.cn",
    vendorKey: "vendor.zhipu",
    url: "https://open.bigmodel.cn/usercenter/apikeys",
  },
  {
    match: "deepseek.com",
    vendorKey: "vendor.deepseek",
    url: "https://platform.deepseek.com/api_keys",
  },
  { match: "openai.com", vendorKey: "vendor.openai", url: "https://platform.openai.com/api-keys" },
  {
    match: "moonshot",
    vendorKey: "vendor.moonshot",
    url: "https://platform.moonshot.cn/console/api-keys",
  },
  { match: "dashscope", vendorKey: "vendor.dashscope", url: "https://bailian.console.aliyun.com/" },
];

export function apiKeyGuide(baseUrl: string | undefined): ApiKeyGuide {
  const url = (baseUrl ?? "").toLowerCase();
  for (const guide of VENDOR_GUIDES) {
    if (url.includes(guide.match)) return { vendor: t(guide.vendorKey), url: guide.url };
  }
  return { vendor: t("vendor.openaiCompatible") };
}

function deriveUniqueId(taken: Set<string>, name: string, fallback: string): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || fallback;
  if (!taken.has(base)) return base;
  for (let i = 2; ; i += 1) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export function uniqueEndpointId(config: Pick<ConfigDocument, "endpoints">, name: string): string {
  return deriveUniqueId(new Set(config.endpoints.map((endpoint) => endpoint.id)), name, "endpoint");
}

export function uniqueModelId(config: Pick<ConfigDocument, "models">, name: string): string {
  return deriveUniqueId(new Set(config.models.map((model) => model.id)), name, "model");
}

export function uniqueImageModelId(
  config: Pick<ConfigDocument, "imageModels">,
  name: string,
): string {
  return deriveUniqueId(
    new Set((config.imageModels ?? []).map((model) => model.id)),
    name,
    "image",
  );
}

export function uniqueAgentId(taken: Iterable<string>, name: string, fallback = "agent"): string {
  return deriveUniqueId(new Set(taken), name, fallback);
}

export function parseArgs(raw: string): string[] {
  const out: string[] = [];
  let cur = "";
  let started = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && i + 1 < raw.length) {
        cur += raw[i + 1];
        i += 1;
      } else cur += ch;
      started = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
      continue;
    }
    if (ch === "\\" && i + 1 < raw.length && /\s/.test(raw[i + 1]!)) {
      cur += raw[i + 1];
      i += 1;
      started = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (started) {
        out.push(cur);
        cur = "";
        started = false;
      }
      continue;
    }
    cur += ch;
    started = true;
  }
  if (started) out.push(cur);
  return out;
}

export function formatArgs(args: string[] | undefined): string {
  if (!args || args.length === 0) return "";
  return args
    .map((arg) =>
      arg === "" || /[\s"'\\]/.test(arg)
        ? `"${arg.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
        : arg,
    )
    .join(" ");
}

export function parseKvInput(raw: string): { key: string; value: string } | null {
  const at = raw.indexOf("=");
  if (at < 0) return null;
  const key = raw.slice(0, at).trim();
  if (!key) return null;
  return { key, value: raw.slice(at + 1) };
}

export function kvEntries(
  map: Record<string, string> | undefined,
): { key: string; value: string }[] {
  return Object.entries(map ?? {}).map(([key, value]) => ({ key, value }));
}

export function kvSummary(map: Record<string, string> | undefined): string {
  const keys = Object.keys(map ?? {});
  if (keys.length === 0) return t("common.empty");
  return t("common.kvSummary", { n: keys.length, keys: keys.join(", ") });
}

export const PERMISSION_DIMENSIONS = ["tools", "skills", "mcps"] as const;
export type PermissionDimension = (typeof PERMISSION_DIMENSIONS)[number];
type PermissionPolicy = NonNullable<
  NonNullable<AgentDefinition["permissions"]>[PermissionDimension]
>;

export function formatPermission(policy: PermissionPolicy | undefined): string {
  if (!policy) return "";
  if ("allow" in policy) return `allow: ${policy.allow.join(", ")}`;
  return `deny: ${policy.deny.join(", ")}`;
}

export function parsePermission(raw: string): PermissionPolicy | null | string {
  const text = raw.trim();
  if (!text) return null;
  const match = /^(allow|deny)\s*:\s*(.*)$/i.exec(text);
  if (!match) return t("err.permissionFormat");
  const mode = match[1]!.toLowerCase();
  const list = match[2]!
    .split(",")
    .map((piece) => piece.trim())
    .filter(Boolean);
  if (list.length === 0) return t("err.permissionNeedsPattern");
  return mode === "allow" ? { allow: list } : { deny: list };
}

export function formatAgentPermission(
  permissions: AgentDefinition["permissions"] | null,
  dim: PermissionDimension,
): string {
  return formatPermission(permissions?.[dim]);
}

export function summarizePermissions(permissions: AgentDefinition["permissions"] | null): string {
  const set = PERMISSION_DIMENSIONS.filter((dim) => permissions?.[dim]);
  if (set.length === 0) return t("common.permissionsDeniedAll");
  return t("common.permissionSummary", { n: set.length, dims: set.join(", ") });
}

export function patchPermission(
  permissions: AgentDefinition["permissions"] | null,
  dim: PermissionDimension,
  policy: PermissionPolicy | null,
): NonNullable<AgentDefinition["permissions"]> {
  const next = { ...(permissions ?? {}) };
  if (policy) next[dim] = policy;
  else delete next[dim];
  return next;
}

export function agentPromptText(messages: AgentDefinition["messages"] | null | undefined): string {
  const system = (messages ?? []).find((message) => message.role === AgentNS.Role.System);
  return typeof system?.content === "string" ? system.content : "";
}

export function withAgentPrompt(
  messages: AgentDefinition["messages"] | null | undefined,
  text: string,
): NonNullable<AgentDefinition["messages"]> {
  const list = [...(messages ?? [])];
  const index = list.findIndex((message) => message.role === AgentNS.Role.System);
  if (index < 0) return [Message.System(text), ...list];
  list[index] = { ...list[index], content: text };
  return list;
}
