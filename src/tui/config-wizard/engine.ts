import { useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { SettingCellWithLayer } from "../../settings.js";
import { agentListOf, findAgent, toDefinition, type AgentList } from "../../agents-store.js";
import { MCP_SCOPE_OF, parseConfigDocument } from "../../config.js";
import { failureText } from "../../failure.js";
import type {
  AgentDefinition,
  AppConfig,
  EndpointDefinition,
  ImageModelDefinition,
  McpEditableScope,
  McpEntry,
  McpServerDefinition,
  ModelDefinition,
} from "../../config.js";
import type {
  AgentDefinitionInput,
  ConfigWizardProps,
  NewEndpointDraft,
  WizardCloseResult,
  WizardHost,
  WizardStep,
} from "./types.js";
import { createFieldBuilders, type FieldBuilders, type FieldWriters } from "./fields.js";
import type { SelectItem } from "../components.js";
import type { SettingChoiceGroup, SettingChoiceLists } from "../screens/settings.js";
import { primaryModelOf } from "../../config-editor.js";
import { readConfig as readSettingsConfig, preferencesOf } from "../../settings.js";
import type { PluginsListing } from "../../plugins.js";
import { t } from "../../i18n/index.js";

function choiceOf(row: unknown): SelectItem<string> {
  const one = row as { id?: unknown; name?: unknown };
  const id = typeof one.id === "string" ? one.id : "";
  const name = typeof one.name === "string" && one.name !== "" ? one.name : id;
  return { label: name, value: id };
}

function modelChoiceOf(row: unknown): SelectItem<string> {
  const choice = choiceOf(row);
  return choice.label === choice.value ? choice : { ...choice, hint: choice.value };
}

function groupedModels(
  endpoints: readonly { id: string; name: string }[],
  rows: readonly unknown[],
): SettingChoiceGroup[] {
  const buckets = new Map<string, SelectItem<string>[]>();
  for (const row of rows) {
    const one = row as { endpointId?: unknown };
    const key = typeof one.endpointId === "string" ? one.endpointId : "";
    const bucket = buckets.get(key);
    const item = modelChoiceOf(row);
    if (bucket === undefined) buckets.set(key, [item]);
    else bucket.push(item);
  }
  const names = new Map(endpoints.map((endpoint) => [endpoint.id, endpoint.name] as const));
  const ids = [
    ...endpoints.map((endpoint) => endpoint.id).filter((id) => buckets.has(id)),
    ...[...buckets.keys()].filter((id) => !names.has(id)),
  ];
  return ids.map((id) => ({
    label: names.get(id) ?? (id === "" ? t("common.unsetPlain") : id),
    items: buckets.get(id) ?? [],
  }));
}

function endpointOf(row: unknown): { id: string; name: string } {
  const one = row as { id?: unknown; name?: unknown };
  const id = typeof one.id === "string" ? one.id : "";
  const name = typeof one.name === "string" && one.name !== "" ? one.name : id;
  return { id, name };
}

interface WizardWriters extends FieldWriters {
  addEndpoint: (endpoint: EndpointDefinition, message: string) => Promise<string | null>;
  deleteEndpoint: (endpointId: string, message: string) => Promise<string | null>;
  readSettings: () => Promise<readonly SettingCellWithLayer[]>;
  setSetting: (key: string, value: unknown) => Promise<string | null>;
  readPlugins: () => Promise<void>;
  setPluginEnabled: (id: string, enabled: boolean) => Promise<string | null>;
  createModel: (model: ModelDefinition, message: string) => Promise<string | null>;
  deleteModel: (modelId: string, message: string) => Promise<string | null>;
  resetModel: (modelId: string, message: string) => Promise<string | null>;
  createImageModel: (model: ImageModelDefinition, message: string) => Promise<string | null>;
  deleteImageModel: (modelId: string, message: string) => Promise<string | null>;
  resetImageModel: (modelId: string, message: string) => Promise<string | null>;
  createAgent: (definition: AgentDefinitionInput, message: string) => Promise<string | null>;
  deleteAgent: (agentId: string, message: string) => Promise<string | null>;
  saveMcp: (
    scope: McpEditableScope,
    server: McpServerDefinition,
    message: string,
    previousName?: string,
  ) => Promise<string | null>;
  deleteMcp: (scope: McpEditableScope, name: string, message: string) => Promise<string | null>;
  saveOnboardingKey: (endpointId: string, apiKey?: string) => Promise<string | null>;
}

interface WizardEngine extends WizardWriters, FieldBuilders {
  config: AppConfig;
  settings: readonly SettingCellWithLayer[] | null;
  plugins: PluginsListing | null;
  pluginsNotice: string | null;
  settingChoiceLists: SettingChoiceLists | null;
  agents: AgentList;
  servers: McpEntry[];
  sessionsByAgent: Record<string, number> | null;
  workspaceId: string;
  error: string | null;
  notice: string | null;
  draft: NewEndpointDraft;
  step: WizardStep;
  activeStep: WizardStep;
  snapshot: () => WizardCloseResult;
  go: (next: WizardStep) => void;
  runWrite: (write: () => Promise<string | null>, after?: WizardStep | "stay") => Promise<boolean>;
  close: () => void;
  setDraft: Dispatch<SetStateAction<NewEndpointDraft>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setStep: Dispatch<SetStateAction<WizardStep>>;
}

export interface WizardContext extends WizardEngine {
  cols: number;
  rows: number;
  props: ConfigWizardProps;
}

function upsert<T extends { id: string }>(list: readonly T[], item: T): T[] {
  const index = list.findIndex((existing) => existing.id === item.id);
  if (index < 0) return [...list, item];
  return list.map((existing, at) => (at === index ? item : existing));
}

export function useWizardEngine(props: ConfigWizardProps): WizardEngine {
  const host: WizardHost = props.host;
  const client = host.client;
  const workspaceId = props.workspaceId;

  const [config, setConfig] = useState<AppConfig>(props.config);
  const [definitions, setDefinitions] = useState<AgentDefinition[]>(props.agents);
  const [servers, setServers] = useState<McpEntry[]>(props.servers);
  const [settings, setSettings] = useState<readonly SettingCellWithLayer[] | null>(null);
  const [plugins, setPlugins] = useState<PluginsListing | null>(null);
  const [pluginsNotice, setPluginsNotice] = useState<string | null>(null);
  const [settingChoiceLists, setSettingChoiceLists] = useState<SettingChoiceLists | null>(null);
  const [step, setStep] = useState<WizardStep>(props.initialStep ?? { kind: "menu" });
  const [draft, setDraft] = useState<NewEndpointDraft>({ name: "", baseUrl: "", apiKey: "" });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const acc = useRef<WizardCloseResult>({ dirty: false, summary: [] });

  const snapshot = (): WizardCloseResult => ({
    dirty: acc.current.dirty,
    summary: [...acc.current.summary],
    ...(acc.current.onboardedModelId === undefined
      ? {}
      : { onboardedModelId: acc.current.onboardedModelId }),
  });

  const go = (next: WizardStep) => {
    setError(null);
    setStep(next);
  };

  const record = (message: string) => {
    acc.current.dirty = true;
    acc.current.summary.push(message);
    setNotice(message);
  };

  const attempt = async <T>(
    write: () => Promise<T>,
  ): Promise<{ ok: true; result: T } | { ok: false; message: string }> => {
    try {
      return { ok: true, result: await write() };
    } catch (cause: unknown) {
      return { ok: false, message: failureText(cause) };
    }
  };

  const refreshConfig = async () => {
    const outcome = await attempt(() => readSettingsConfig(client));
    if (!outcome.ok) return;
    setConfig(outcome.result);
  };

  const mergeRow = (
    group: "endpoints" | "models" | "imageModels",
    row: unknown,
  ) => {
    setConfig((prev) => {
      const rows = upsert(prev[group] as readonly { id: string }[], row as { id: string });
      return { ...prev, ...parseConfigDocument({ ...prev, [group]: rows }) };
    });
  };

  const removeRow = (group: "endpoints" | "models" | "imageModels", id: string) => {
    setConfig((prev) => {
      const rows = (prev[group] as readonly { id: string }[]).filter((row) => row.id !== id);
      return { ...prev, ...parseConfigDocument({ ...prev, [group]: rows }) };
    });
  };

  const addEndpoint: WizardWriters["addEndpoint"] = async (endpoint, message) => {
    const outcome = await attempt(() =>
      client.models.endpoints.create.mutate({ endpoint: { ...endpoint } }),
    );
    if (!outcome.ok) return outcome.message;
    mergeRow("endpoints", outcome.result.endpoint);
    record(message);
    return null;
  };

  const updateEndpoint: FieldWriters["updateEndpoint"] = async (id, change, message) => {
    const outcome = await attempt(() =>
      client.models.endpoints.update.mutate({ endpointId: id, change: { ...change } }),
    );
    if (!outcome.ok) return outcome.message;
    mergeRow("endpoints", outcome.result.endpoint);
    record(message);
    return null;
  };

  const deleteEndpoint: WizardWriters["deleteEndpoint"] = async (endpointId, message) => {
    const outcome = await attempt(() =>
      client.models.endpoints.delete.mutate({ endpointId }),
    );
    if (!outcome.ok) return outcome.message;
    removeRow("endpoints", endpointId);
    record(message);
    return null;
  };

  const readSettings = async (): Promise<readonly SettingCellWithLayer[]> => {
    const [rows, agents, models, imageModels, endpoints] = await Promise.all([
      attempt(() => client.settings.get.query()),
      attempt(async () => (await client.agents.list.query()).agents),
      attempt(() => client.models.textModels.list.query()),
      attempt(() => client.models.imageModels.list.query()),
      attempt(() => client.models.endpoints.list.query()),
    ]);
    if (!rows.ok) {
      setError(rows.message);
      return [];
    }
    setSettings(rows.result.settings);
    const endpointRows = endpoints.ok ? endpoints.result.endpoints.map(endpointOf) : [];
    setSettingChoiceLists({
      agents: [{ items: agents.ok ? agents.result.map(choiceOf) : [] }],
      models: models.ok ? groupedModels(endpointRows, models.result.textModels) : [],
      imageModels: imageModels.ok
        ? groupedModels(endpointRows, imageModels.result.imageModels)
        : [],
    });
    return rows.result.settings;
  };

  const setSetting: WizardWriters["setSetting"] = async (key, value) => {
    const value2 = value as object | null;
    const outcome = await attempt(() => client.settings.set.mutate({ key, value: value2 }));
    if (!outcome.ok) return outcome.message;
    const written = outcome.result.setting;
    setSettings((prev) =>
      prev === null ? [written] : prev.map((row) => (row.key === written.key ? written : row)),
    );
    setConfig((prev) => ({ ...prev, ...preferencesOf([written]) }));
    acc.current.dirty = true;
    return null;
  };

  const readPlugins: WizardWriters["readPlugins"] = async () => {
    const outcome = await attempt(() => client.userPlugins.list.query());
    if (!outcome.ok) {
      setPlugins(null);
      setPluginsNotice(outcome.message);
      return;
    }
    setPluginsNotice(null);
    setPlugins(outcome.result);
  };

  const setPluginEnabled: WizardWriters["setPluginEnabled"] = async (id, enabled) => {
    const outcome = await attempt(() =>
      client.userPlugins.setEnabled.mutate({ pluginId: id, enabled }),
    );
    if (!outcome.ok) return outcome.message;
    setPlugins((prev) =>
      prev === null
        ? prev
        : { ...prev, plugins: upsert(prev.plugins, outcome.result.plugin) },
    );
    return null;
  };

  const createModel: WizardWriters["createModel"] = async (model, message) => {
    const outcome = await attempt(() => client.models.textModels.create.mutate({ textModel: { ...model } }));
    if (!outcome.ok) return outcome.message;
    mergeRow("models", outcome.result.textModel);
    record(message);
    return null;
  };

  const updateModel: FieldWriters["updateModel"] = async (id, change, message) => {
    const outcome = await attempt(() =>
      client.models.textModels.update.mutate({ textModelId: id, change: { ...change } }),
    );
    if (!outcome.ok) return outcome.message;
    mergeRow("models", outcome.result.textModel);
    record(message);
    return null;
  };

  const deleteModel: WizardWriters["deleteModel"] = async (modelId, message) => {
    const outcome = await attempt(() =>
      client.models.textModels.delete.mutate({ textModelId: modelId }),
    );
    if (!outcome.ok) return outcome.message;
    removeRow("models", modelId);
    record(message);
    return null;
  };

  const resetModel: WizardWriters["resetModel"] = async (modelId, message) => {
    const outcome = await attempt(() =>
      client.models.textModels.reset.mutate({ textModelId: modelId }),
    );
    if (!outcome.ok) return outcome.message;
    mergeRow("models", outcome.result.textModel);
    record(message);
    return null;
  };

  const resetImageModel: WizardWriters["resetImageModel"] = async (modelId, message) => {
    const outcome = await attempt(() =>
      client.models.imageModels.reset.mutate({ imageModelId: modelId }),
    );
    if (!outcome.ok) return outcome.message;
    mergeRow("imageModels", outcome.result.imageModel);
    record(message);
    return null;
  };

  const createImageModel: WizardWriters["createImageModel"] = async (model, message) => {
    const outcome = await attempt(() => client.models.imageModels.create.mutate({ imageModel: { ...model } }));
    if (!outcome.ok) return outcome.message;
    mergeRow("imageModels", outcome.result.imageModel);
    record(message);
    return null;
  };

  const updateImageModel: FieldWriters["updateImageModel"] = async (id, change, message) => {
    const outcome = await attempt(() =>
      client.models.imageModels.update.mutate({ imageModelId: id, change: { ...change } }),
    );
    if (!outcome.ok) return outcome.message;
    mergeRow("imageModels", outcome.result.imageModel);
    record(message);
    return null;
  };

  const deleteImageModel: WizardWriters["deleteImageModel"] = async (modelId, message) => {
    const outcome = await attempt(() =>
      client.models.imageModels.delete.mutate({ imageModelId: modelId }),
    );
    if (!outcome.ok) return outcome.message;
    removeRow("imageModels", modelId);
    record(message);
    return null;
  };

  const putDefinition = (definition: unknown) => {
    const converted = toDefinition(definition);
    setDefinitions((prev) => upsert(prev, converted));
  };

  const createAgent: WizardWriters["createAgent"] = async (definition, message) => {
    const outcome = await attempt(() =>
      client.agents.create.mutate({ agent: { ...definition } }),
    );
    if (!outcome.ok) return outcome.message;
    putDefinition(outcome.result.agent);
    record(message);
    return null;
  };

  const updateAgent: FieldWriters["updateAgent"] = async (agentId, change, message) => {
    const outcome = await attempt(() =>
      client.agents.update.mutate({ agentId, change: { ...change } }),
    );
    if (!outcome.ok) return outcome.message;
    putDefinition(outcome.result.agent);
    record(message);
    return null;
  };

  const deleteAgent: WizardWriters["deleteAgent"] = async (agentId, message) => {
    const outcome = await attempt(() => client.agents.delete.mutate({ agentId }));
    if (!outcome.ok) return outcome.message;
    setDefinitions((prev) => prev.filter((definition) => definition.id !== agentId));
    record(message);
    await refreshConfig();
    return null;
  };

  const setAgentModel: FieldWriters["setAgentModel"] = async (agentId, modelId, message) => {
    const outcome = await attempt(() =>
      client.agents.update.mutate({ agentId, change: { modelId } }),
    );
    if (!outcome.ok) return outcome.message;
    putDefinition(outcome.result.agent);
    record(message);
    return null;
  };

  const setAgentThinking: FieldWriters["setAgentThinking"] = async (agentId, change, message) => {
    const outcome = await attempt(() =>
      client.agents.update.mutate({ agentId, change: { ...change } }),
    );
    if (!outcome.ok) return outcome.message;
    putDefinition(outcome.result.agent);
    record(message);
    return null;
  };

  const saveMcp: WizardWriters["saveMcp"] = async (scope, server, message, previousName) => {
    const outcome = await attempt(() =>
      client.mcp.servers.update.mutate({ workspaceId, scope: MCP_SCOPE_OF[scope], server }),
    );
    if (!outcome.ok) return outcome.message;
    const updated: McpEntry = { scope: MCP_SCOPE_OF[scope], server: outcome.result.server };
    setServers((prev) => {
      const index = prev.findIndex((entry) => entry.server.id === outcome.result.server.id);
      if (index < 0) return [...prev, updated];
      return prev.map((entry, at) => (at === index ? updated : entry));
    });
    if (previousName !== undefined && previousName !== server.id) {
      const removal = await attempt(() =>
        client.mcp.servers.delete.mutate({
          workspaceId,
          scope: MCP_SCOPE_OF[scope],
          serverId: previousName,
        }),
      );
      if (!removal.ok) return removal.message;
      setServers((prev) => prev.filter((entry) => entry.server.id !== previousName));
    }
    record(message);
    return null;
  };

  const deleteMcp: WizardWriters["deleteMcp"] = async (scope, name, message) => {
    const outcome = await attempt(() =>
      client.mcp.servers.delete.mutate({
        workspaceId,
        scope: MCP_SCOPE_OF[scope],
        serverId: name,
      }),
    );
    if (!outcome.ok) return outcome.message;
    setServers((prev) => prev.filter((entry) => entry.server.id !== name));
    record(message);
    return null;
  };

  const saveOnboardingKey: WizardWriters["saveOnboardingKey"] = async (endpointId, apiKey) => {
    const endpoint = config.endpoints.find((item) => item.id === endpointId);
    const name = endpoint?.name || endpointId;
    const failure =
      apiKey === undefined
        ? null
        : await updateEndpoint(
            endpointId,
            { apiKey },
            t("wiz.endpointUpdated", { name, label: "API Key" }),
          );
    if (failure) return failure;

    const primary = primaryModelOf(config, endpointId);
    if (!primary) {
      record(t("wiz.onboard.noPrimary", { name }));
      return null;
    }
    const modelName = primary.name || primary.id;
    if (apiKey === undefined) {
      const failed = await setSetting("defaultModel", primary.id);
      if (failed !== null) return failed;
      record(t("wiz.onboard.primarySet", { model: modelName }));
    } else {
      record(t("wiz.onboard.primarySet", { model: modelName }));
    }
    acc.current.onboardedModelId = primary.id;
    return null;
  };

  const runWrite = async (
    write: () => Promise<string | null>,
    after: WizardStep | "stay" = "stay",
  ): Promise<boolean> => {
    setError(null);
    const failure = await write();
    if (failure) {
      setError(failure);
      return false;
    }
    if (props.closeOnSave && !(props.onboarding === true && after !== "stay")) {
      props.onClose(snapshot());
      return true;
    }
    if (after !== "stay") go(after);
    return true;
  };

  const close = () => props.onClose(snapshot());

  const agents = agentListOf(definitions, config);

  const normalize = (current: WizardStep): WizardStep => {
    if (
      (current.kind === "edit" || current.kind === "endpoint") &&
      !config.endpoints.some((endpoint) => endpoint.id === current.endpointId)
    ) {
      return { kind: "endpoints" };
    }
    if (current.kind === "model" && !config.models.some((model) => model.id === current.modelId)) {
      return { kind: "models" };
    }
    if (
      current.kind === "image-model" &&
      !(config.imageModels ?? []).some((model) => model.id === current.modelId)
    ) {
      return { kind: "image-models" };
    }
    if (current.kind === "mcp-server" || current.kind === "mcp-kv") {
      const scope = MCP_SCOPE_OF[current.scope];
      const exists = servers.some(
        (entry) => entry.scope === scope && entry.server.id === current.serverName,
      );
      if (!exists) return { kind: "mcp", scope: current.scope };
    }
    if (
      (current.kind === "agent" ||
        current.kind === "agent-perms" ||
        current.kind === "agent-text") &&
      !findAgent(agents, current.agentId)
    ) {
      return { kind: "agents" };
    }
    return current;
  };
  const activeStep = normalize(step);

  const writers: WizardWriters = {
    addEndpoint,
    updateEndpoint,
    deleteEndpoint,
    readSettings,
    setSetting,
    readPlugins,
    setPluginEnabled,
    createModel,
    updateModel,
    deleteModel,
    resetModel,
    resetImageModel,
    createImageModel,
    updateImageModel,
    deleteImageModel,
    createAgent,
    updateAgent,
    deleteAgent,
    setAgentModel,
    setAgentThinking,
    saveMcp,
    deleteMcp,
    saveOnboardingKey,
  };

  const fields = createFieldBuilders({ config, writers, go });

  return {
    ...writers,
    ...fields,
    config,
    settings,
    plugins,
    pluginsNotice,
    settingChoiceLists,
    agents,
    servers,
    sessionsByAgent: props.sessionsByAgent ?? null,
    workspaceId,
    error,
    notice,
    draft,
    step,
    activeStep,
    snapshot,
    go,
    runWrite,
    close,
    setDraft,
    setError,
    setStep,
  };
}
