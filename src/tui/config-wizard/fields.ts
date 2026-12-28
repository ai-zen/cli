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

const PERMISSION_DIMENSION_LABEL_KEY: Record<PermissionDimension, string> = {
  tools: "perm.tools",
  skills: "perm.skills",
  mcps: "perm.mcps",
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
  updateAgent: (agent_id: string, change: AgentChange, message: string) => Promise<string | null>;
  setAgentModel: (agent_id: string, model_id: string, message: string) => Promise<string | null>;
  setAgentThinking: (
    agent_id: string,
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

interface FieldBuilderDeps {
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
    current_endpoint_id: string | undefined,
    save: (endpoint_id: string, label: string) => string | null | Promise<string | null>,
  ): DetailField => ({
    key: "endpoint_id",
    label: t("field.endpoint"),
    kind: "enum",
    value:
      findEndpoint(config, current_endpoint_id)?.name ??
      current_endpoint_id ??
      t("common.unsetPlain"),
    options: config.endpoints.map((endpoint) => ({
      label: endpoint.name || endpoint.id,
      value: endpoint.id,
    })),
    commit: (raw) => (raw === current_endpoint_id ? null : save(raw, t("field.endpoint"))),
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
        key: "base_url",
        label: "Base URL",
        kind: "text",
        value: endpoint.base_url ?? "",
        initial: endpoint.base_url ?? "",
        commit: (raw) =>
          /^https?:\/\//i.test(raw) ? save({ base_url: raw }, "Base URL") : t("err.baseUrlScheme"),
      },
      {
        key: "api_key",
        label: "API Key",
        kind: "secret",
        value: endpoint.api_key ? maskSecret(endpoint.api_key) : t("wiz.endpoint.noKey"),
        initial: "",
        commit: (raw) => (raw ? save({ api_key: raw }, "API Key") : null),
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
          name: model.family ?? t("common.unsetPlain"),
          levels: levels.join(" / "),
        })
      : t("common.notAdjustable");
    const fields: DetailField[] = [
      nameField(model.id, model.name, (next, label) => save({ name: next }, label)),
      endpointIdField(model.endpoint_id, (next, label) => save({ endpoint_id: next }, label)),
      {
        key: "model_name",
        label: t("field.model_name"),
        kind: "text",
        value: model.model_name ?? t("common.sameAsId"),
        initial: model.model_name ?? "",
        commit: (raw) => (raw ? save({ model_name: raw }, t("field.model_name")) : null),
      },
      {
        key: "reasoning_levels",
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
    return isCatalogEndpoint(model.endpoint_id) ? readOnlyFields(fields) : fields;
  };

  const imageModelFields = (model: ImageModelDefinition): DetailField[] => {
    const name = model.name || model.id;
    const save = (change: ImageModelChange, label: string) =>
      writers.updateImageModel(model.id, change, t("wiz.imageModelUpdated", { name, label }));
    const fields: DetailField[] = [
      nameField(model.id, model.name, (next, label) => save({ name: next }, label)),
      endpointIdField(model.endpoint_id, (next, label) => save({ endpoint_id: next }, label)),
      {
        key: "model_name",
        label: t("field.model_name"),
        kind: "text",
        value: model.model_name ?? t("common.empty"),
        initial: model.model_name ?? "",
        commit: (raw) =>
          raw.trim()
            ? save({ model_name: raw.trim() }, t("field.model_name"))
            : t("err.modelNameRequired"),
      },
      {
        key: "default_size",
        label: t("field.size"),
        kind: "text",
        value: model.default_size ?? t("common.defaultInParens"),
        initial: model.default_size ?? "",
        commit: (raw) => save({ default_size: raw }, t("field.size")),
      },
      {
        key: "default_quality",
        label: t("field.quality"),
        kind: "text",
        value: model.default_quality ?? t("common.defaultInParens"),
        initial: model.default_quality ?? "",
        commit: (raw) => save({ default_quality: raw }, t("field.quality")),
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
    const kindName = "Agent";
    const save = (change: AgentChange, label: string) =>
      writers.updateAgent(
        agent.id,
        change,
        t("wiz.agentFieldUpdated", { kind: kindName, id: agent.id, label, suffix: "" }),
      );
    const thinking = agentThinkingOf(agent, config);
    const modelLabel = findModel(config, agent.model_id ?? config.default_model)?.name;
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
        key: "model_id",
        label: t("field.model"),
        kind: "open",
        value: agent.model_id
          ? (modelLabel ?? agent.model_id)
          : config.default_model
            ? t("wiz.agents.followingDefault", {
                model: findModel(config, config.default_model)?.name ?? config.default_model,
              })
            : t("common.unset"),
        open: () => go({ kind: "agent-model", agent_id: agent.id }),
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
                  model_params: modelParamsWithLevel(agent.model_params, raw),
                },
                t("wiz.agentThinkingUpdated", { id: agent.id, level: raw }),
              ),
      });
    }
    for (const [key, label, pick] of [
      ["handoffTokens", "field.handoff_threshold", "handoff"],
      ["guardTokens", "field.guard_threshold", "guard"],
    ] as const) {
      const shown = agent.token_thresholds?.[pick];
      fields.push({
        key,
        label: t(label),
        kind: "number",
        value: shown === undefined ? t("common.unsetPlain") : String(shown),
        initial: shown === undefined ? "" : String(shown),
        commit: (raw) => {
          if (!raw.trim()) return null;
          const n = Math.floor(Number(raw.trim()));
          if (!Number.isFinite(n)) return t("err.positiveInteger");
          return save({ token_thresholds: { ...agent.token_thresholds, [pick]: n } }, t(label));
        },
      });
    }
    fields.push({
      key: "prompt",
      label: t("field.prompt"),
      kind: "open",
      value: summarizeMultiline(agentPromptText(agent.messages)),
      open: () => go({ kind: "agent-text", agent_id: agent.id, field: "prompt" }),
    });
    fields.push({
      key: "permissions",
      label: t("field.permissions"),
      kind: "open",
      value: summarizePermissions(agent.permissions),
      open: () => go({ kind: "agent-perms", agent_id: agent.id }),
    });
    return fields;
  };

  const agentPermFields = (agent: AgentDefinition): DetailField[] => {
    const kindName = "Agent";
    const confirm = { title: t("wiz.agentWrite.confirmTitle"), cost: [t("wiz.agentWrite.cost")] };
    return PERMISSION_DIMENSIONS.map((dim) => ({
      key: dim,
      label: t(PERMISSION_DIMENSION_LABEL_KEY[dim]),
      kind: "text" as const,
      value: formatAgentPermission(agent.permissions, dim) || t("common.permissionsDeniedAll"),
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
