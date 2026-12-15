import { useRef, useState, type Dispatch, type SetStateAction } from "react";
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
  DefaultsChange,
  GlobalChange,
  NewEndpointDraft,
  WizardCloseResult,
  WizardHost,
  WizardStep,
} from "./types.js";
import { createFieldBuilders, type FieldBuilders, type FieldWriters } from "./fields.js";
import { primaryModelOf } from "../../config-editor.js";
import { readConfig as readSettingsConfig, preferencesOf } from "../../settings.js";
import { t } from "../../i18n/index.js";

export interface WizardWriters extends FieldWriters {
  addEndpoint: (endpoint: EndpointDefinition, message: string) => Promise<string | null>;
  deleteEndpoint: (endpointId: string, message: string) => Promise<string | null>;
  setDefaults: (change: DefaultsChange, message: string) => Promise<string | null>;
  setGlobal: (change: GlobalChange, message: string) => Promise<string | null>;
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

export interface WizardEngine extends WizardWriters, FieldBuilders {
  config: AppConfig;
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
  const api = host.api;
  const workspaceId = props.workspaceId;

  const [config, setConfig] = useState<AppConfig>(props.config);
  const [definitions, setDefinitions] = useState<AgentDefinition[]>(props.agents);
  const [servers, setServers] = useState<McpEntry[]>(props.servers);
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
    const outcome = await attempt(() => readSettingsConfig(api));
    if (!outcome.ok) return;
    setConfig(outcome.result);
  };

  /**
   * 端点 / 模型 / 图片模型那几笔的回执只带清单（`config.get` 那一半）：**偏好不跟着换**。
   *
   * 为何不整份换成 `parseConfigDocument(...) + 默认`：那几笔过程不碰偏好，回执里也没有偏好；
   * 那时若把偏好一块换成刚读到的默认，屏上的默认项会先跳回默认、等下一次 `settings.get` 才改回来。
   * 清单那一半换掉，偏好那一半维持手里的那一份。
   */
  const mergeDocument = (document: Record<string, unknown>) => {
    const parsed = parseConfigDocument(document);
    setConfig((prev) => ({ ...prev, ...parsed }));
  };

  const addEndpoint: WizardWriters["addEndpoint"] = async (endpoint, message) => {
    // 展一份再交：过程表那一格收的是「一条形如文档的普通记录」，而这里手里是接口形状的值
    const outcome = await attempt(() =>
      api["config.endpoints.create"].mutate({ endpoint: { ...endpoint } }),
    );
    if (!outcome.ok) return outcome.message;
    mergeDocument(outcome.result.config);
    record(message);
    return null;
  };

  const updateEndpoint: FieldWriters["updateEndpoint"] = async (id, change, message) => {
    const outcome = await attempt(() =>
      api["config.endpoints.update"].mutate({ id, change: { ...change } }),
    );
    if (!outcome.ok) return outcome.message;
    mergeDocument(outcome.result.config);
    record(message);
    return null;
  };

  const deleteEndpoint: WizardWriters["deleteEndpoint"] = async (endpointId, message) => {
    const outcome = await attempt(() => api["config.endpoints.delete"].mutate({ id: endpointId }));
    if (!outcome.ok) return outcome.message;
    mergeDocument(outcome.result.config);
    record(message);
    return null;
  };

  const setDefaults: WizardWriters["setDefaults"] = async (change, message) => {
    // 偏好那一半走 `settings.set`（一格一笔，`null` 就是恢复默认、那一格从文件里删掉）：旧那一条
    // `config.defaults.update` 一次能带五格，新形状一格一笔，所以这里按「给出来的那几格」逐格发
    const keys = Object.entries(change).filter(([, value]) => value !== undefined);
    for (const [key, value] of keys) {
      const outcome = await attempt(() => api["settings.set"].mutate({ key, value }));
      if (!outcome.ok) return outcome.message;
      setConfig((prev) => ({ ...prev, ...preferencesOf(outcome.result.settings) }));
    }
    record(message);
    return null;
  };

  const setGlobal: WizardWriters["setGlobal"] = async (change, message) => {
    const keys = Object.entries(change).filter(([, value]) => value !== undefined);
    for (const [key, value] of keys) {
      const outcome = await attempt(() => api["settings.set"].mutate({ key, value }));
      if (!outcome.ok) return outcome.message;
      setConfig((prev) => ({ ...prev, ...preferencesOf(outcome.result.settings) }));
    }
    record(message);
    return null;
  };

  const createModel: WizardWriters["createModel"] = async (model, message) => {
    const outcome = await attempt(() =>
      api["config.models.create"].mutate({ model: { ...model } }),
    );
    if (!outcome.ok) return outcome.message;
    mergeDocument(outcome.result.config);
    record(message);
    return null;
  };

  const updateModel: FieldWriters["updateModel"] = async (id, change, message) => {
    const outcome = await attempt(() =>
      api["config.models.update"].mutate({ id, change: { ...change } }),
    );
    if (!outcome.ok) return outcome.message;
    mergeDocument(outcome.result.config);
    record(message);
    return null;
  };

  const deleteModel: WizardWriters["deleteModel"] = async (modelId, message) => {
    const outcome = await attempt(() => api["config.models.delete"].mutate({ id: modelId }));
    if (!outcome.ok) return outcome.message;
    mergeDocument(outcome.result.config);
    record(message);
    return null;
  };

  const resetModel: WizardWriters["resetModel"] = async (modelId, message) => {
    const outcome = await attempt(() => api["config.models.reset"].mutate({ id: modelId }));
    if (!outcome.ok) return outcome.message;
    mergeDocument(outcome.result.config);
    record(message);
    return null;
  };

  const resetImageModel: WizardWriters["resetImageModel"] = async (modelId, message) => {
    const outcome = await attempt(() => api["config.imageModels.reset"].mutate({ id: modelId }));
    if (!outcome.ok) return outcome.message;
    mergeDocument(outcome.result.config);
    record(message);
    return null;
  };

  const createImageModel: WizardWriters["createImageModel"] = async (model, message) => {
    const outcome = await attempt(() =>
      api["config.imageModels.create"].mutate({ model: { ...model } }),
    );
    if (!outcome.ok) return outcome.message;
    mergeDocument(outcome.result.config);
    record(message);
    return null;
  };

  const updateImageModel: FieldWriters["updateImageModel"] = async (id, change, message) => {
    const outcome = await attempt(() =>
      api["config.imageModels.update"].mutate({ id, change: { ...change } }),
    );
    if (!outcome.ok) return outcome.message;
    mergeDocument(outcome.result.config);
    record(message);
    return null;
  };

  const deleteImageModel: WizardWriters["deleteImageModel"] = async (modelId, message) => {
    const outcome = await attempt(() => api["config.imageModels.delete"].mutate({ id: modelId }));
    if (!outcome.ok) return outcome.message;
    mergeDocument(outcome.result.config);
    record(message);
    return null;
  };

  const putDefinition = (definition: unknown) => {
    const converted = toDefinition(definition);
    setDefinitions((prev) => upsert(prev, converted));
  };

  const createAgent: WizardWriters["createAgent"] = async (definition, message) => {
    const outcome = await attempt(() =>
      api["config.agents.create"].mutate({ definition: { ...definition } }),
    );
    if (!outcome.ok) return outcome.message;
    putDefinition(outcome.result.definition);
    record(message);
    return null;
  };

  const updateAgent: FieldWriters["updateAgent"] = async (agentId, change, message) => {
    const outcome = await attempt(() =>
      api["config.agents.update"].mutate({ agentId, change: { ...change } }),
    );
    if (!outcome.ok) return outcome.message;
    putDefinition(outcome.result.definition);
    record(message);
    return null;
  };

  const deleteAgent: WizardWriters["deleteAgent"] = async (agentId, message) => {
    const outcome = await attempt(() => api["config.agents.delete"].mutate({ agentId }));
    if (!outcome.ok) return outcome.message;
    setDefinitions((prev) => prev.filter((definition) => definition.id !== agentId));
    record(message);
    await refreshConfig();
    return null;
  };

  const setAgentModel: FieldWriters["setAgentModel"] = async (agentId, modelId, message) => {
    const outcome = await attempt(() =>
      api["config.agents.update"].mutate({ agentId, change: { modelId } }),
    );
    if (!outcome.ok) return outcome.message;
    putDefinition(outcome.result.definition);
    record(message);
    return null;
  };

  const setAgentThinking: FieldWriters["setAgentThinking"] = async (agentId, change, message) => {
    const outcome = await attempt(() =>
      api["config.agents.update"].mutate({ agentId, change: { ...change } }),
    );
    if (!outcome.ok) return outcome.message;
    putDefinition(outcome.result.definition);
    record(message);
    return null;
  };

  const putServers = (next: readonly McpEntry[]) => setServers([...next]);

  const saveMcp: WizardWriters["saveMcp"] = async (scope, server, message, previousName) => {
    const outcome = await attempt(() =>
      api["config.mcp.update"].mutate({ workspaceId, scope: MCP_SCOPE_OF[scope], server }),
    );
    if (!outcome.ok) return outcome.message;
    putServers(outcome.result.servers);
    if (previousName !== undefined && previousName !== server.id) {
      const removal = await attempt(() =>
        api["config.mcp.delete"].mutate({
          workspaceId,
          scope: MCP_SCOPE_OF[scope],
          name: previousName,
        }),
      );
      if (!removal.ok) return removal.message;
      putServers(removal.result.servers);
    }
    record(message);
    return null;
  };

  const deleteMcp: WizardWriters["deleteMcp"] = async (scope, name, message) => {
    const outcome = await attempt(() =>
      api["config.mcp.delete"].mutate({ workspaceId, scope: MCP_SCOPE_OF[scope], name }),
    );
    if (!outcome.ok) return outcome.message;
    putServers(outcome.result.servers);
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
      const defaultsFailure = await setDefaults(
        { defaultModel: primary.id },
        t("wiz.onboard.primarySet", { model: modelName }),
      );
      if (defaultsFailure) return defaultsFailure;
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
    // 上手那一条链得连着写几笔（建端点 → 建那一条模型 → 回清单选它）：`closeOnSave` 在那条链上
    // 只在收笔那一下关屏（`after === "stay"`）。其余各处（配置中心，`onboarding` 不在）照旧：
    // 写一笔就关，`after` 不看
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
    setDefaults,
    setGlobal,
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
