import type {
  AgentDefinition,
  AppConfig,
  EndpointDefinition,
  ImageModelDefinition,
  McpEditableScope,
  McpServerDefinition,
  ModelDefinition,
} from "../../config.js";
import {
  agentPromptText,
  findEndpoint,
  findModel,
  formatArgs,
  kvSummary,
  maskSecret,
  parseArgs,
  patchPermission,
  PERMISSION_DIMENSIONS,
  formatAgentPermission,
  parsePermission,
  summarizePermissions,
} from "../../config-editor.js";
import {
  agentThinkingOf,
  isAdjustable,
  levelsOf,
  modelParamsWithLevel,
  thinkingView,
} from "../../reasoning-effort.js";
import { agentKindLabel } from "../../agents-store.js";
import { t } from "../../i18n/index.js";
import type { DetailField } from "./detail.js";
import type {
  AgentChange,
  EndpointChange,
  ImageModelChange,
  ModelChange,
  WizardStep,
} from "./types.js";
import type { PermissionDimension } from "../../config-editor.js";
import { scopeLabel } from "./mcp-helpers.js";
import { isCatalogEndpoint } from "./factory.js";
import { DEFAULT_THRESHOLDS } from "@ai-zen/agents-sdk";

const PERMISSION_DIMENSION_LABEL_KEY: Record<PermissionDimension, string> = {
  tools: "perm.tools",
  skills: "perm.skills",
  mcps: "perm.mcps",
  subagents: "perm.subagents",
};

function summarizeMultiline(text: string): string {
  const body = text.replace(/\r\n/g, "\n").trim();
  if (!body) return t("common.emptyWithEditor");
  const lines = body.split("\n");
  return lines.length > 1
    ? t("common.linesWithEditor", { n: lines.length })
    : t("common.bodyWithEditor", { text: body });
}

export interface FieldWriters {
  updateEndpoint: (id: string, change: EndpointChange, message: string) => Promise<string | null>;
  updateModel: (id: string, change: ModelChange, message: string) => Promise<string | null>;
  updateImageModel: (
    id: string,
    change: ImageModelChange,
    message: string,
  ) => Promise<string | null>;
  updateAgent: (agentId: string, change: AgentChange, message: string) => Promise<string | null>;
  setAgentModel: (agentId: string, modelId: string, message: string) => Promise<string | null>;
  setAgentThinking: (
    agentId: string,
    change: AgentChange,
    message: string,
  ) => Promise<string | null>;
  saveMcp: (
    scope: McpEditableScope,
    server: McpServerDefinition,
    message: string,
    previousName?: string,
  ) => Promise<string | null>;
}

export interface FieldBuilderDeps {
  config: AppConfig;
  writers: FieldWriters;
  go: (next: WizardStep) => void;
}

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

export function createFieldBuilders(deps: FieldBuilderDeps): FieldBuilders {
  const { config, writers, go } = deps;

  const nameField = (
    id: string,
    name: string | undefined,
    save: (name: string, label: string) => string | null | Promise<string | null>,
  ): DetailField => ({
    key: "name",
    label: t("field.name"),
    kind: "text",
    value: name || id,
    initial: name,
    commit: (raw) => (raw.trim() ? save(raw.trim(), t("field.name")) : t("err.nameRequired")),
  });

  const endpointIdField = (
    currentEndpointId: string | undefined,
    save: (endpointId: string, label: string) => string | null | Promise<string | null>,
  ): DetailField => ({
    key: "endpointId",
    label: t("field.endpoint"),
    kind: "enum",
    // 手写的模型可以不给 `endpointId`（宿主那一侧按空处理，那种模型选不上）：屏上写「未设置」
    value:
      findEndpoint(config, currentEndpointId)?.name ?? currentEndpointId ?? t("common.unsetPlain"),
    options: config.endpoints.map((endpoint) => ({
      label: endpoint.name || endpoint.id,
      value: endpoint.id,
    })),
    commit: (raw) => (raw === currentEndpointId ? null : save(raw, t("field.endpoint"))),
  });

  const readOnlyFields = (fields: DetailField[]): DetailField[] =>
    fields.map((field) => ({
      key: field.key,
      label: field.label,
      kind: field.kind,
      value: field.value,
      readOnly: true,
    }));

  const endpointFields = (endpoint: EndpointDefinition): DetailField[] => {
    const name = endpoint.name || endpoint.id;
    const save = (change: EndpointChange, label: string) =>
      writers.updateEndpoint(endpoint.id, change, t("wiz.endpointUpdated", { name, label }));
    return [
      nameField(endpoint.id, endpoint.name, (next, label) => save({ name: next }, label)),
      {
        key: "baseUrl",
        label: "Base URL",
        kind: "text",
        value: endpoint.baseUrl,
        initial: endpoint.baseUrl,
        commit: (raw) =>
          /^https?:\/\//i.test(raw) ? save({ baseUrl: raw }, "Base URL") : t("err.baseUrlScheme"),
      },
      {
        key: "apiKey",
        label: "API Key",
        kind: "secret",
        value: endpoint.apiKey ? maskSecret(endpoint.apiKey) : t("wiz.endpoint.noKey"),
        initial: "",
        commit: (raw) => (raw ? save({ apiKey: raw }, "API Key") : null),
      },
      {
        key: "description",
        label: t("field.description"),
        kind: "text",
        value: endpoint.description ?? t("common.empty"),
        initial: endpoint.description ?? "",
        commit: (raw) => save({ description: raw }, t("field.description")),
      },
    ];
  };

  const modelFields = (model: ModelDefinition): DetailField[] => {
    const name = model.name || model.id;
    const save = (change: ModelChange, label: string) =>
      writers.updateModel(model.id, change, t("wiz.modelUpdated", { name, label }));
    const levels = levelsOf(model);
    const presetValue = levels.length
      ? t("wiz.presetLevels", {
          // 手写的 config.json 可以缺 `family`（宿主那一侧按 `chat-completions` 补），屏上就写没设置
          name: model.family ?? t("common.unsetPlain"),
          levels: levels.join(" / "),
        })
      : t("common.notAdjustable");
    const fields: DetailField[] = [
      nameField(model.id, model.name, (next, label) => save({ name: next }, label)),
      endpointIdField(model.endpointId, (next, label) => save({ endpointId: next }, label)),
      {
        key: "modelName",
        label: t("field.modelName"),
        kind: "text",
        value: model.modelName ?? t("common.sameAsId"),
        initial: model.modelName ?? "",
        commit: (raw) => (raw ? save({ modelName: raw }, t("field.modelName")) : null),
      },
      {
        key: "reasoningLevels",
        label: t("field.reasoningPreset"),
        kind: "text",
        value: presetValue,
        initial: "",
        commit: () => null,
      },
      {
        key: "vision",
        label: t("field.vision"),
        kind: "bool",
        value: model.vision ? t("common.yes") : t("common.no"),
        toggle: () => save({ vision: model.vision !== true }, t("field.vision")),
      },
      {
        key: "description",
        label: t("field.description"),
        kind: "text",
        value: model.description ?? t("common.empty"),
        initial: model.description ?? "",
        commit: (raw) => save({ description: raw }, t("field.description")),
      },
    ];
    return isCatalogEndpoint(model.endpointId) ? readOnlyFields(fields) : fields;
  };

  const imageModelFields = (model: ImageModelDefinition): DetailField[] => {
    const name = model.name || model.id;
    const save = (change: ImageModelChange, label: string) =>
      writers.updateImageModel(model.id, change, t("wiz.imageModelUpdated", { name, label }));
    const fields: DetailField[] = [
      nameField(model.id, model.name, (next, label) => save({ name: next }, label)),
      endpointIdField(model.endpointId, (next, label) => save({ endpointId: next }, label)),
      {
        key: "modelName",
        label: t("field.modelName"),
        kind: "text",
        value: model.modelName ?? t("common.empty"),
        initial: model.modelName ?? "",
        commit: (raw) =>
          raw.trim()
            ? save({ modelName: raw.trim() }, t("field.modelName"))
            : t("err.modelNameRequired"),
      },
      {
        key: "defaultSize",
        label: t("field.size"),
        kind: "text",
        value: model.defaultSize ?? t("common.defaultInParens"),
        initial: model.defaultSize ?? "",
        commit: (raw) => save({ defaultSize: raw }, t("field.size")),
      },
      {
        key: "defaultQuality",
        label: t("field.quality"),
        kind: "text",
        value: model.defaultQuality ?? t("common.defaultInParens"),
        initial: model.defaultQuality ?? "",
        commit: (raw) => save({ defaultQuality: raw }, t("field.quality")),
      },
      {
        key: "description",
        label: t("field.description"),
        kind: "text",
        value: model.description ?? t("common.empty"),
        initial: model.description ?? "",
        commit: (raw) => save({ description: raw }, t("field.description")),
      },
    ];
    return fields;
  };

  const mcpServerFields = (
    scope: McpEditableScope,
    server: McpServerDefinition,
    siblingIds: readonly string[],
  ): DetailField[] => {
    const scopeName = scopeLabel(scope);
    const save = (change: Partial<McpServerDefinition>, label: string) =>
      writers.saveMcp(
        scope,
        { ...server, ...change },
        t("wiz.mcpFieldUpdated", { id: server.id, label, scope: scopeName }),
      );
    const fields: DetailField[] = [
      {
        key: "id",
        label: t("field.name"),
        kind: "text",
        value: server.id,
        initial: server.id,
        commit: (raw) => {
          const nextId = raw.trim();
          if (!nextId) return t("err.nameRequired");
          if (nextId === server.id) return null;
          if (siblingIds.includes(nextId)) return t("err.mcpNameTaken", { name: nextId });
          return (async () => {
            const failure = await writers.saveMcp(
              scope,
              { ...server, id: nextId },
              t("wiz.mcpRenamed", { id: server.id, name: nextId, scope: scopeName }),
              server.id,
            );
            if (!failure) go({ kind: "mcp-server", scope, serverName: nextId });
            return failure;
          })();
        },
      },
      {
        key: "transport",
        label: t("field.transport"),
        kind: "enum",
        // 传输方式在线上那一份里是可缺的（宿主的推断结果，推不出来时没有这一格）：屏上就写未设置，
        // 不替他挑一个「默认 stdio」—— 那会让人以为这条写的是 stdio
        value: server.transport ?? t("common.unsetPlain"),
        options: [
          { label: t("common.transportStdio"), value: "stdio" },
          { label: t("common.transportHttp"), value: "http" },
          { label: t("common.transportSse"), value: "sse" },
        ],
        commit: (raw) =>
          raw === server.transport
            ? null
            : save(
                { transport: raw as McpServerDefinition["transport"] },
                t("common.transportMode"),
              ),
      },
      {
        key: "enabled",
        label: t("field.enabled"),
        kind: "bool",
        value: server.disabled === true ? t("common.disabledInParens") : t("common.yes"),
        toggle: () =>
          save({ disabled: server.disabled === true ? undefined : true }, t("common.enabledState")),
      },
      {
        key: "description",
        label: t("field.description"),
        kind: "text",
        value: server.description ?? t("common.empty"),
        initial: server.description ?? "",
        commit: (raw) => save({ description: raw.trim() || undefined }, t("field.description")),
      },
    ];
    if (server.transport === "stdio") {
      // `formatArgs` 收的是可改的那一种（那是解析器的写法）：线上那一格是只读的，这里展一份
      const readonlyArgs = server.args === undefined ? undefined : [...server.args];
      fields.push(
        {
          key: "command",
          label: t("field.command"),
          kind: "text",
          value: server.command ?? t("common.empty"),
          initial: server.command ?? "",
          commit: (raw) => save({ command: raw.trim() || undefined }, t("field.command")),
        },
        {
          key: "args",
          label: t("field.args"),
          kind: "text",
          value: formatArgs(readonlyArgs) || t("common.empty"),
          initial: formatArgs(readonlyArgs),
          commit: (raw) => {
            const args = parseArgs(raw.trim());
            return save({ args: args.length ? args : undefined }, t("field.args"));
          },
        },
        {
          key: "env",
          label: t("field.env"),
          kind: "open",
          value: kvSummary(server.env),
          open: () => go({ kind: "mcp-kv", scope, serverName: server.id, field: "env" }),
        },
      );
    } else {
      fields.push(
        {
          key: "url",
          label: "URL",
          kind: "text",
          value: server.url ?? t("common.empty"),
          initial: server.url ?? "",
          commit: (raw) => save({ url: raw.trim() || undefined }, "URL"),
        },
        {
          key: "headers",
          label: t("field.headers"),
          kind: "open",
          value: kvSummary(server.headers),
          open: () => go({ kind: "mcp-kv", scope, serverName: server.id, field: "headers" }),
        },
      );
    }
    return fields;
  };

  const agentFields = (agent: AgentDefinition): DetailField[] => {
    const kindName = agentKindLabel(agent);
    const save = (change: AgentChange, label: string) =>
      writers.updateAgent(
        agent.id,
        change,
        t("wiz.agentFieldUpdated", { kind: kindName, id: agent.id, label, suffix: "" }),
      );
    const thinking = agentThinkingOf(agent, config);
    const modelLabel = findModel(config, agent.modelId ?? config.defaultModel)?.name;
    const fields: DetailField[] = [
      nameField(agent.id, agent.name, (next, label) => save({ name: next }, label)),
      {
        key: "description",
        label: t("field.description"),
        kind: "text",
        value: agent.description ?? t("common.empty"),
        initial: agent.description ?? "",
        commit: (raw) => save({ description: raw }, t("field.description")),
      },
      {
        key: "modelId",
        label: t("field.model"),
        kind: "open",
        value: agent.modelId
          ? (modelLabel ?? agent.modelId)
          : config.defaultModel
            ? t("wiz.agents.followingDefault", {
                model: findModel(config, config.defaultModel)?.name ?? config.defaultModel,
              })
            : t("common.unset"),
        open: () => go({ kind: "agent-model", agentId: agent.id }),
      },
    ];
    if (isAdjustable(thinking)) {
      fields.push({
        key: "thinking",
        label: t("field.thinking"),
        kind: "enum",
        value: thinkingView(thinking).text,
        options: thinking.levels.map((level) => ({ label: level, value: level })),
        commit: (raw) =>
          raw === thinking.selected
            ? null
            : writers.setAgentThinking(
                agent.id,
                {
                  modelParams: modelParamsWithLevel(agent.modelParams, raw),
                },
                t("wiz.agentThinkingUpdated", { id: agent.id, level: raw }),
              ),
      });
    }
    for (const [key, label, pick] of [
      ["handoffTokens", "field.handoffThreshold", "handoff"],
      ["guardTokens", "field.guardThreshold", "guard"],
    ] as const) {
      // 手写的定义可以缺 `tokenThresholds`（读的时候宿主按 `thresholdsOf` 补出厂值）：屏上写「未设置」，
      // 不把宿主会补的那两个数写上去 —— 那会让人以为文件里本来就写着
      const shown = agent.tokenThresholds?.[pick];
      fields.push({
        key,
        label: t(label),
        kind: "number",
        value: shown === undefined ? t("common.unsetPlain") : String(shown),
        initial: shown === undefined ? "" : String(shown),
        commit: (raw) => {
          // 留空 = 不改这一行。没有这一道的时候空串会算成 0（`Number("")` 是 0，它是有限的），
          // 那是一次静默的错写；清空一个原本有值的格子也算「不改」（要改就写一个数）
          if (!raw.trim()) return null;
          const n = Math.floor(Number(raw.trim()));
          if (!Number.isFinite(n)) return t("err.positiveInteger");
          // 两条线是一套策略，宿主那一侧整格收、少一条就拒（`definition/edits.ts` 的校验）：所以补上的
          // 那一条用宿主读它时用的同一个出厂值（`DEFAULT_THRESHOLDS`），行为一格不变，只是文件里从
          // 「缺」变成「写着那个数」
          const pair = {
            handoff: agent.tokenThresholds?.handoff ?? DEFAULT_THRESHOLDS.handoff,
            guard: agent.tokenThresholds?.guard ?? DEFAULT_THRESHOLDS.guard,
          };
          return save({ tokenThresholds: { ...pair, [pick]: n } }, t(label));
        },
      });
    }
    fields.push({
      key: "prompt",
      label: t("field.prompt"),
      kind: "open",
      value: summarizeMultiline(agentPromptText(agent.messages)),
      open: () => go({ kind: "agent-text", agentId: agent.id, field: "prompt" }),
    });
    const fn = agent.function;
    if (fn) {
      fields.push(
        {
          key: "functionDescription",
          label: t("field.functionDescription"),
          kind: "open",
          value: summarizeMultiline(fn.description),
          open: () => go({ kind: "agent-text", agentId: agent.id, field: "function-description" }),
        },
        {
          key: "parameters",
          label: t("field.paramsSchema"),
          kind: "open",
          value: summarizeMultiline(JSON.stringify(fn.parameters ?? {}, null, 2)),
          open: () => go({ kind: "agent-text", agentId: agent.id, field: "function-parameters" }),
        },
      );
    }
    fields.push({
      key: "permissions",
      label: t("field.permissions"),
      kind: "open",
      value: summarizePermissions(agent.permissions),
      open: () => go({ kind: "agent-perms", agentId: agent.id }),
    });
    return fields;
  };

  const agentPermFields = (agent: AgentDefinition): DetailField[] => {
    const kindName = agentKindLabel(agent);
    const confirm = { title: t("wiz.agentWrite.confirmTitle"), cost: [t("wiz.agentWrite.cost")] };
    return PERMISSION_DIMENSIONS.map((dim) => ({
      key: dim,
      label: t(PERMISSION_DIMENSION_LABEL_KEY[dim]),
      kind: "text" as const,
      value: formatAgentPermission(agent.permissions, dim) || t("common.unset"),
      initial: formatAgentPermission(agent.permissions, dim),
      confirm,
      commit: (raw: string) => {
        const parsed = parsePermission(raw);
        if (typeof parsed === "string") return parsed;
        return writers.updateAgent(
          agent.id,
          { permissions: patchPermission(agent.permissions, dim, parsed) },
          t("wiz.agentPermissionUpdated", { kind: kindName, id: agent.id, dim }),
        );
      },
    }));
  };

  return {
    endpointFields,
    modelFields,
    imageModelFields,
    mcpServerFields,
    agentFields,
    agentPermFields,
  };
}
