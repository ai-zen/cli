import { AgentNS, Message } from "@ai-zen/agents-core";
import type {
  AgentDefinition,
  ConfigDocument,
  EndpointDefinition,
  ModelDefinition,
} from "./config.js";
import { t } from "./i18n/index.js";
import { failureText } from "./failure.js";

export const DEFAULT_MAX_TOOL_OUTPUT = 32768;

/**
 * 按 id 找一条模型。`modelId` 收 `null`：那一格（默认项 / 定义上那一格）的「没指」就是 `null`
 * （设置那张表里读出来的就是它），而「没指」与「没传」在这里是同一件事 —— 都不算找到一条模型。
 */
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

export interface CredentialInfo {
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

export interface EndpointKeyState {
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

export interface ApiKeyGuide {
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

/** 解析 `KEY=VALUE`（以首个 `=` 分割；KEY 去空白，VALUE 原样保留）；不含 `=` 或 KEY 为空返回 null */
export function parseKvInput(raw: string): { key: string; value: string } | null {
  const at = raw.indexOf("=");
  if (at < 0) return null;
  const key = raw.slice(0, at).trim();
  if (!key) return null;
  return { key, value: raw.slice(at + 1) };
}

/** 键值映射 → 有序数组（保持插入顺序） */
export function kvEntries(
  map: Record<string, string> | undefined,
): { key: string; value: string }[] {
  return Object.entries(map ?? {}).map(([key, value]) => ({ key, value }));
}

/** 键值映射的展示摘要，如 `2 项（PATH, HOME）` / `（空）` */
export function kvSummary(map: Record<string, string> | undefined): string {
  const keys = Object.keys(map ?? {});
  if (keys.length === 0) return t("common.empty");
  return t("common.kvSummary", { n: keys.length, keys: keys.join(", ") });
}

/** Agent 四维权限的维度顺序 */
export const PERMISSION_DIMENSIONS = ["tools", "skills", "mcps", "subagents"] as const;
export type PermissionDimension = (typeof PERMISSION_DIMENSIONS)[number];
/** 一条权限策略（`allow: [...]` 或 `deny: [...]`） */
export type PermissionPolicy = NonNullable<
  NonNullable<AgentDefinition["permissions"]>[PermissionDimension]
>;

/** 权限策略 → 紧凑文本（`allow: a, b` / `deny: *`）；未设置 → 空串 */
export function formatPermission(policy: PermissionPolicy | undefined): string {
  if (!policy) return "";
  if ("allow" in policy) return `allow: ${policy.allow.join(", ")}`;
  return `deny: ${policy.deny.join(", ")}`;
}

/**
 * 紧凑文本 → 权限策略：
 *   - 空串 → `null`（未设置）
 *   - 非法 → 返回错误文本（string）
 *   - 合法 → 返回 `PermissionPolicy`
 */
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

/** 读某维权限的紧凑文本 */
export function formatAgentPermission(
  permissions: AgentDefinition["permissions"] | null,
  dim: PermissionDimension,
): string {
  return formatPermission(permissions?.[dim]);
}

/** 权限总览：列出已配置的维度（如 `4 维（tools, skills, mcps, subagents）`） */
export function summarizePermissions(permissions: AgentDefinition["permissions"] | null): string {
  const set = PERMISSION_DIMENSIONS.filter((dim) => permissions?.[dim]);
  if (set.length === 0) return t("common.unset");
  return t("common.permissionSummary", { n: set.length, dims: set.join(", ") });
}

/**
 * 改写某一维权限（`policy` 为 null 时删掉该维），返回要交给 `agent.update` 的那份。
 *
 * 浅合并的活归宿主：这里给出的是「这一版权限四维应该长成的样子」，而 `agent.update` 收的
 * 就是 `permissions` 的完整值。
 */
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

/**
 * 一条 AgentDefinition 的函数定义。
 *
 * 只有子 Agent 才有（`AgentDefinition.function` 不在 = 不是子 Agent）。
 */
export type AgentFunction = NonNullable<AgentDefinition["function"]>;

/** 函数参数 schema（SDK 那边是 JSON Schema）。客户端只当「一个 JSON 对象」搬运，不解释语义 */
export type AgentParameters = AgentFunction["parameters"];

/**
 * 读提示词：首条 system 消息的纯文本。
 *
 * 只认 `content` 是字符串的那一种。分段内容（`MessageContentSection[]`）没法用一段纯文本
 * 表示 —— 拼成字符串再写回去等于悄悄把用户的分段结构换成纯文本；读不到（`messages` 为
 * `null` / 没有 system 消息 / 内容是分段）时就当空，屏上显示为「空」，改不改由用户决定。
 */
export function agentPromptText(messages: AgentDefinition["messages"] | null | undefined): string {
  const system = (messages ?? []).find((message) => message.role === AgentNS.Role.System);
  return typeof system?.content === "string" ? system.content : "";
}

/**
 * 编辑后的文本 → `agent.update` 的 `messages` 补丁（整串）。
 *
 * 宿主对 `messages` 是整份替换（`requireMessages`：非空且至少一条 system），所以每次都要给
 * 全串：换掉首条 system 的 `content`，其余消息连同它们自己的 id 原样带上；没有 system 时在
 * 前面补一条。构造出来的这一串天然满足「非空 + 有 system」，于是「清空提示词」（content 为空
 * 串）也是一次合法的写入 —— 客户端不替用户补任何默认值。
 */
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

/**
 * 改写函数定义的若干项。
 *
 * 宿主对 `function` 是整份替换（`definedOnly` 只把 `undefined` 当「这一项不改」，不做深
 * 合并），所以每次都在这条定义现有的那份上盖一项 —— 只发 `{ description }` 会把
 * `parameters` 一起冲掉，反过来也一样。
 */
export function withAgentFunction(fn: AgentFunction, patch: Partial<AgentFunction>): AgentFunction {
  return { ...fn, ...patch };
}

/**
 * 参数 schema 文本 → 契约里的 JSON 对象；有格式问题就返回一句人话。
 *
 * 与 `parsePermission` 同一个口径：能当场判的格式（空 / 不是 JSON / 不是对象）在客户端判，
 * 「这份 schema 语义上是否成立」归宿主 —— 这里再实现一套只会漂的规则。
 */
export function parseFunctionParameters(raw: string): AgentParameters | string {
  const text = raw.trim();
  if (!text) return t("err.paramsSchemaEmpty");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause: unknown) {
    return t("err.jsonParseFailed", {
      error: failureText(cause),
    });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return t("err.paramsSchemaNotObject");
  }
  return parsed as AgentParameters;
}
