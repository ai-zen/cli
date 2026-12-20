import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkAgentSwitch, listAgentChoices } from "./agent-switch.js";
import type { AgentList } from "./agents-store.js";
import type { AgentDefinition, AppConfig, EndpointDefinition, ModelDefinition } from "./config.js";
import { DEFAULT_LOCALE, setLocale, t } from "./i18n/index.js";

beforeEach(() => setLocale("zh"));
afterEach(() => setLocale(DEFAULT_LOCALE));

function modelOf(id: string, name: string, endpointId: string): ModelDefinition {
  return {
    id,
    name,
    endpointId,
    family: "deepseek-chat",
    defaultParams: {},
  };
}

const ENDPOINT: EndpointDefinition = {
  id: "ep-main",
  name: "主端点",
  baseUrl: "https://example.test/v1",
  apiKey: "sk-live-1234",
};

function configOf(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    endpoints: [ENDPOINT],
    models: [modelOf("m1", "模型一", "ep-main"), modelOf("m2", "模型二", "ep-main")],
    imageModels: [],
    language: "en",
    autoTitle: true,
    maxToolOutput: 32768,
    abortedMessageStrategy: "keep",
    abortedToolRoundStrategy: "fill",
    defaultAgent: "default",
    defaultModel: null,
    defaultImageModel: null,
    defaultMigrationModel: null,
    namingModel: null,
    viewMode: "detailed",
    ...overrides,
  };
}

function definitionOf(overrides: Partial<AgentDefinition> = {}): AgentDefinition {
  return {
    id: "default",
    name: "默认 Agent",
    modelId: "m1",
    modelParams: {},
    tokenThresholds: { handoff: 1000, guard: 2000 },
    messages: [],
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    ...overrides,
  };
}

function agentListOf(agents: AgentDefinition[]): AgentList {
  return { agents, defaultAgentId: "default" };
}

const AGENTS = agentListOf([
  definitionOf(),
  definitionOf({ id: "coder", name: "编程 Agent", modelId: "m2" }),
]);

describe("listAgentChoices：选择器的行", () => {
  it("列出全部助手，带上它会用的模型名", () => {
    const list = agentListOf([
      definitionOf(),
      definitionOf({ id: "coder", name: "编程 Agent", modelId: "m2" }),
    ]);

    const choices = listAgentChoices(configOf(), list);

    expect(choices.map((choice) => choice.id)).toEqual(["default", "coder"]);
    expect(choices[1]).toMatchObject({
      name: "编程 Agent",
      modelId: "m2",
      modelName: "模型二",
    });
  });

  it("助手定义没绑模型时，显示全局兜底那一级的模型（只是显示）", () => {
    const bare = agentListOf([definitionOf({ modelId: undefined })]);

    expect(listAgentChoices(configOf({ defaultModel: "m2" }), bare)[0]).toMatchObject({
      modelId: "m2",
      modelName: "模型二",
    });
  });

  it("模型已经被删掉时回落成 id（不编一个名字）", () => {
    const list = agentListOf([definitionOf({ modelId: "gone" })]);

    expect(listAgentChoices(configOf(), list)[0]).toMatchObject({
      modelId: "gone",
      modelName: "gone",
    });
  });

  it("name 缺失时回落 id", () => {
    const choices = listAgentChoices(configOf(), agentListOf([definitionOf({ name: "" })]));
    expect(choices[0]!.name).toBe("default");
  });
});

describe("checkAgentSwitch：只校验、不写配置", () => {
  it("可行时给一句能给用户看的结果，且不改入参（纯函数）", () => {
    const config = configOf();
    const before = JSON.parse(JSON.stringify(config));

    const check = checkAgentSwitch({ config, list: AGENTS, targetAgentId: "coder" });

    expect(check).toEqual({
      ok: true,
      summary: t("agentSwitch.summary", {
        name: "编程 Agent",
        id: "coder",
        model: "模型二",
        modelId: "m2",
      }),
    });
    expect(config).toEqual(before);
  });

  it("助手不存在时回一句原因（而不是抛错让上层去猜）", () => {
    const check = checkAgentSwitch({
      config: configOf(),
      list: AGENTS,
      targetAgentId: "ghost",
    });

    expect(check).toEqual({
      ok: false,
      name: "ghost",
      reason: t("agentSwitch.err.agentMissing", { id: "ghost" }),
    });
  });
});
