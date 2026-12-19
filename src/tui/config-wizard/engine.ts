import { useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { SettingRowWithLayer } from "@ai-zen/agents-sdk";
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
import { primaryModelOf } from "../../config-editor.js";
import { readConfig as readSettingsConfig, preferencesOf } from "../../settings.js";
import type { PluginsListing } from "../../plugins.js";
import { t } from "../../i18n/index.js";

/**
 * 设置那一屏的候选清单（那三张）：那一行的 `choices` 说它是哪一张，这一份就是那一张此刻的样子。
 *
 * 形状就是 `SelectItem` 那一列（名字 + id），与旧的挑模型 / 挑定义那一档同一个口径；
 * `Partial<Record<…>>` 而不是三格都有：结构上允许「某一张没问到」（那会儿那一格画出一列空的）。
 */
export type SettingChoiceLists = Partial<
  Record<NonNullable<SettingRowWithLayer["choices"]>, readonly SelectItem<string>[]>
>;

/**
 * 一条清单行 → 一个候选。
 *
 * 名字那一格可以是 `undefined`（手写的文件里可能缺它，宿主按 `?? id` 补，这一侧照同一句读）：
 * `name || id` —— 与本仓几处挑模型 / 挑定义的口径一致。
 */
function choiceOf(row: unknown): SelectItem<string> {
  const one = row as { id?: unknown; name?: unknown };
  const id = typeof one.id === "string" ? one.id : "";
  const name = typeof one.name === "string" && one.name !== "" ? one.name : id;
  return { label: name, value: id };
}

export interface WizardWriters extends FieldWriters {
  addEndpoint: (endpoint: EndpointDefinition, message: string) => Promise<string | null>;
  deleteEndpoint: (endpointId: string, message: string) => Promise<string | null>;
  /**
   * 读设置那一张登记表（`settings.get`）：进设置那一屏那一瞬问一次，进屏那一瞬读。
   *
   * 读的是**登记那一份**（类型 / 取值集合 / 范围 / 一句人话），不是向导手里那份拼好的 `config` ——
   * 后者里没有那几格，屏也就画不出来。
   */
  readSettings: () => Promise<readonly SettingRowWithLayer[]>;
  /**
   * 写一格（`settings.set`）：`value` 给 `null` 就是恢复默认。
   *
   * 与旧那两条（`setDefaults` / `setGlobal`）只差一件事：它们按「一次改五格」那一份入参分派，而新
   * 形状一格一笔（`{ key, value }`）—— 所以这里就收那一笔。
   */
  setSetting: (key: string, value: unknown) => Promise<string | null>;
  /**
   * 读插件那一份表（`plugins.list`）：进插件那一屏那一瞬问一次。
   *
   * 与 `readSettings` 同一手法：那一屏自己不收过程，屏怎么画只看这一份表。
   */
  readPlugins: () => Promise<void>;
  /**
   * 切一颗插件的开关（`plugins.setEnabled`）：**回执是整份表**，直接坐上来（与 `setSetting` 同一
   * 做法）；失败把宿主那一句原话交回去上屏。`enabled` 传的是想要的**愿望**（`!row.enabled`）。
   */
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

export interface WizardEngine extends WizardWriters, FieldBuilders {
  config: AppConfig;
  /** 设置那一张登记表（`settings.get` 交回来的）；还没进过设置那一屏就是 `null` */
  settings: readonly SettingRowWithLayer[] | null;
  /** 插件那一份表（`plugins.list` 交回来的）＋它那份状态表读不出来的顶层那一格；`null` = 还没读 */
  plugins: PluginsListing | null;
  /** 读插件那一份表失败时那一句（宿主或连接给的），上屏用；没有就不说 */
  pluginsNotice: string | null;
  /** 那三张候选清单（`choices` 指向哪一张，就是哪一张此刻的样子）；`null` = 还没问 */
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
  const api = host.api;
  const workspaceId = props.workspaceId;

  const [config, setConfig] = useState<AppConfig>(props.config);
  const [definitions, setDefinitions] = useState<AgentDefinition[]>(props.agents);
  const [servers, setServers] = useState<McpEntry[]>(props.servers);
  /**
   * 设置那一屏用那一张登记表（`settings.get` 交回来的）。
   *
   * 配向导手里那一份 `config` 是「清单 + 偏好」拼的，而设置那一屏要的是**登记那一份**（类型 / 取值集合 /
   * 范围 / 一句人话）：两样不是一件事，屏不能拿拼好的那一份去画。`null` = 还没读（进那一屏那一瞬
   * 去读一次，写完之后用 `settings.set` 交回的那张）。
   */
  const [settings, setSettings] = useState<readonly SettingRowWithLayer[] | null>(null);
  /**
   * 插件那一份表（`plugins.list` 交回来的）：`null` = 还没读（进那一屏那一瞬去读）。
   *
   * 与 `settings` 同一手法：开关写回来的整份表直接换掉这一格，屏不自己叠一行到旧表上。
   */
  const [plugins, setPlugins] = useState<PluginsListing | null>(null);
  const [pluginsNotice, setPluginsNotice] = useState<string | null>(null);
  /**
   * 「带候选的那几格能挑哪几样」：那一行 `choices` 说它是哪一张清单，这里就是那一张此刻的样子
   * （`SettingChoices` → `{ label, value }` 那一列）。
   *
   * 为什么要另存一份：那张清单不是登记（`settings.get` 交回的是登记 + 现在的值），它是**这一台宿主上
   * 此刻真有的那几样**（定义 / 模型 / 图片模型）—— 所以得另外问（三张里哪一张问了就用哪一张）。
   * `null` = 还没读（进设置那一屏那一瞬跟上 `settings.get` 一起问）。
   */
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
    const outcome = await attempt(() => readSettingsConfig(api));
    if (!outcome.ok) return;
    setConfig(outcome.result);
  };

  /**
   * 端点 / 模型 / 图片模型那几条写口的回执：**只交自己那一份清单**（`models.*` 那一组，`TRD.md` §10）。
   *
   * 两种做法都错，所以只换一组：
   * - 把回执当整份文档读（旧那一条 `config.get` 交回的是 `{ config: {...三份...} }`）：新形状里没有
   *   「一下子交回三份」的那一条，读别的两组会读成空表，屏上另外两组的东西就没了；
   * - 顺带把偏好也换掉：那几条过程不碰偏好，回执里也没有偏好 —— 换了屏上的默认项会先跳回默认，
   *   等下一次 `settings.get` 才改回来。
   *
   * 所以：那一组换掉，其余两组与偏好维持手里的那一份。
   */
  const mergeGroup = (group: "endpoints" | "models" | "imageModels", rows: readonly unknown[]) => {
    setConfig((prev) => ({ ...prev, ...parseConfigDocument({ ...prev, [group]: rows }) }));
  };

  const addEndpoint: WizardWriters["addEndpoint"] = async (endpoint, message) => {
    // 展一份再交：过程表那一格收的是「一条形如文档的普通记录」，而这里手里是接口形状的值
    const outcome = await attempt(() =>
      api["models.endpoints.create"].mutate({ endpoint: { ...endpoint } }),
    );
    if (!outcome.ok) return outcome.message;
    mergeGroup("endpoints", outcome.result.endpoints);
    record(message);
    return null;
  };

  const updateEndpoint: FieldWriters["updateEndpoint"] = async (id, change, message) => {
    const outcome = await attempt(() =>
      api["models.endpoints.update"].mutate({ id, change: { ...change } }),
    );
    if (!outcome.ok) return outcome.message;
    mergeGroup("endpoints", outcome.result.endpoints);
    record(message);
    return null;
  };

  const deleteEndpoint: WizardWriters["deleteEndpoint"] = async (endpointId, message) => {
    const outcome = await attempt(() => api["models.endpoints.delete"].mutate({ id: endpointId }));
    if (!outcome.ok) return outcome.message;
    mergeGroup("endpoints", outcome.result.endpoints);
    record(message);
    return null;
  };

  /**
   * 读设置那一屏要的两样：登记 + 每一格现在的值（`settings.get`）与那三张候选清单（各一条列表读口）。
   * 两样**并发**问（同一次进屏那一瞬的那一屏要用它们一起画）。
   *
   * 三张清单每次都问（不问「这一版认不认得哪一张」）：那一格 `choices` 是宿主那一侧说的，客户端这一
   * 侧没有一张「我认哪几张」的名单 —— 有那一张就是两处清单，宿主添一张而这里没添时那一格画不出候选。
   *
   * 「候选是什么形状」在这一处折定：`{ label, value }`，名字没有就印 id（与旧的挑模型那一档同一句
   * 口径：`model.name || model.id`；定义那一份没有名字就印它的 id）。
   */
  const readSettings = async (): Promise<readonly SettingRowWithLayer[]> => {
    const [rows, agents, models, imageModels] = await Promise.all([
      attempt(() => api["settings.get"].query()),
      attempt(() => api["config.agents.list"].query()),
      attempt(() => api["models.text.list"].query()),
      attempt(() => api["models.image.list"].query()),
    ]);
    if (!rows.ok) {
      setError(rows.message);
      return [];
    }
    setSettings(rows.result.settings);
    setSettingChoiceLists({
      agents: agents.ok ? agents.result.map(choiceOf) : [],
      models: models.ok ? models.result.models.map(choiceOf) : [],
      imageModels: imageModels.ok ? imageModels.result.imageModels.map(choiceOf) : [],
    });
    return rows.result.settings;
  };

  /**
   * 写一格：回执那一份**整张表**直接坐上来（不自己把一格叠到旧表上 —— 叠法漏一格就安静地留着旧值）。
   *
   * 顺手把向导手里那份 `config` 的偏好半边也换成回执里那十一格（后面那几屏读的是它）。
   */
  const setSetting: WizardWriters["setSetting"] = async (key, value) => {
    // `value` 给 `null` 就是恢复默认：「必给」由那一层判（过程表上 `undefined` 不算恢复默认）——
    // 这里把它摊成 `unknown` 交上去，不在此处再判一遍。
    // 那一格的入参类型是 `{} | null`（线上那一份 schema 认的）：这一层只传，不判
    const value2 = value as object | null;
    const outcome = await attempt(() => api["settings.set"].mutate({ key, value: value2 }));
    if (!outcome.ok) return outcome.message;
    setSettings(outcome.result.settings);
    setConfig((prev) => ({ ...prev, ...preferencesOf(outcome.result.settings) }));
    acc.current.dirty = true;
    return null;
  };

  /**
   * 读插件那一份表（`plugins.list`）：进插件那一屏之前问一次。
   *
   * 失败时把那一句留在 `pluginsNotice` 上（`go` 会清 `error`，这里不能靠那一格），屏上原样显示；
   * 成功时整份表坐进 `plugins`（含顶层 `stateError` 那一格，那个不是失败，是宿主如实说的状态）。
   */
  const readPlugins: WizardWriters["readPlugins"] = async () => {
    const outcome = await attempt(() => api["plugins.list"].query());
    if (!outcome.ok) {
      // 上一次读到的那一份不留着：宿主这一趟答不上来，屏上不该还摆着旧表装作没事
      setPlugins(null);
      setPluginsNotice(outcome.message);
      return;
    }
    setPluginsNotice(null);
    setPlugins(outcome.result);
  };

  /**
   * 切一颗插件的开关：发 `{ id, enabled }`，回执里是**整份**表 —— 直接换掉 `plugins`（不自己把一行
   * 叠到旧表上）。`state` 是本次启动的结果，宿主不会因为这一次写就改它：那一格的「待重启」由屏按
   * `enabled` 与 `state` 两格自己判。
   */
  const setPluginEnabled: WizardWriters["setPluginEnabled"] = async (id, enabled) => {
    const outcome = await attempt(() => api["plugins.setEnabled"].mutate({ id, enabled }));
    if (!outcome.ok) return outcome.message;
    setPlugins(outcome.result);
    return null;
  };

  const createModel: WizardWriters["createModel"] = async (model, message) => {
    const outcome = await attempt(() => api["models.text.create"].mutate({ model: { ...model } }));
    if (!outcome.ok) return outcome.message;
    mergeGroup("models", outcome.result.models);
    record(message);
    return null;
  };

  const updateModel: FieldWriters["updateModel"] = async (id, change, message) => {
    const outcome = await attempt(() =>
      api["models.text.update"].mutate({ id, change: { ...change } }),
    );
    if (!outcome.ok) return outcome.message;
    mergeGroup("models", outcome.result.models);
    record(message);
    return null;
  };

  const deleteModel: WizardWriters["deleteModel"] = async (modelId, message) => {
    const outcome = await attempt(() => api["models.text.delete"].mutate({ id: modelId }));
    if (!outcome.ok) return outcome.message;
    mergeGroup("models", outcome.result.models);
    record(message);
    return null;
  };

  const resetModel: WizardWriters["resetModel"] = async (modelId, message) => {
    const outcome = await attempt(() => api["models.text.reset"].mutate({ id: modelId }));
    if (!outcome.ok) return outcome.message;
    mergeGroup("models", outcome.result.models);
    record(message);
    return null;
  };

  const resetImageModel: WizardWriters["resetImageModel"] = async (modelId, message) => {
    const outcome = await attempt(() => api["models.image.reset"].mutate({ id: modelId }));
    if (!outcome.ok) return outcome.message;
    mergeGroup("imageModels", outcome.result.imageModels);
    record(message);
    return null;
  };

  const createImageModel: WizardWriters["createImageModel"] = async (model, message) => {
    const outcome = await attempt(() => api["models.image.create"].mutate({ model: { ...model } }));
    if (!outcome.ok) return outcome.message;
    mergeGroup("imageModels", outcome.result.imageModels);
    record(message);
    return null;
  };

  const updateImageModel: FieldWriters["updateImageModel"] = async (id, change, message) => {
    const outcome = await attempt(() =>
      api["models.image.update"].mutate({ id, change: { ...change } }),
    );
    if (!outcome.ok) return outcome.message;
    mergeGroup("imageModels", outcome.result.imageModels);
    record(message);
    return null;
  };

  const deleteImageModel: WizardWriters["deleteImageModel"] = async (modelId, message) => {
    const outcome = await attempt(() => api["models.image.delete"].mutate({ id: modelId }));
    if (!outcome.ok) return outcome.message;
    mergeGroup("imageModels", outcome.result.imageModels);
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
      // 上手那一条链里“把这一家的首要模型落成默认”那一笔：一格一笔，失败原话交回去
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
