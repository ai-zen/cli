import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkAgentSwitch, listAgentChoices } from "./agent-switch.js";
import type { AgentList } from "./agents-store.js";
import type { AgentDefinition, AppConfig, EndpointDefinition, ModelDefinition } from "./config.js";
import { DEFAULT_LOCALE, setLocale, t } from "./i18n/index.js";

beforeEach(() => setLocale("zh"));
afterEach(() => setLocale(DEFAULT_LOCALE));

function modelOf(id: string, name: string, endpoint_id: string): ModelDefinition {
  return {
    id,
    name,
    endpoint_id,
    family: "deepseek-chat",
    default_params: {},
  };
}

const ENDPOINT: EndpointDefinition = {
  id: "ep-main",
  name: "主端点",
  base_url: "https://example.test/v1",
  api_key: "sk-live-1234",
};

function configOf(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    endpoints: [ENDPOINT],
    models: [modelOf("m1", "模型一", "ep-main"), modelOf("m2", "模型二", "ep-main")],
    image_models: [],
    language: "en",
    auto_title: true,
    max_tool_output: 32768,
    aborted_strategy: "keep",
    default_agent: "default",
    default_model: null,
    default_image_model: null,
    default_migration_model: null,
    naming_model: null,
    view_mode: "detailed",
    bell_on_idle: true,
    ...overrides,
  };
}

function definitionOf(overrides: Partial<AgentDefinition> = {}): AgentDefinition {
  return {
    id: "default",
    name: "默认 Agent",
    model_id: "m1",
    model_params: {},
    token_thresholds: { handoff: 1000, guard: 2000 },
    messages: [],
    created_at: "2026-10-01T00:00:00.000Z",
    updated_at: "2026-10-01T00:00:00.000Z",
    ...overrides,
  };
}

function agentListOf(agents: AgentDefinition[]): AgentList {
  return { agents, default_agent_id: "default" };
}

const AGENTS = agentListOf([
  definitionOf(),
  definitionOf({ id: "coder", name: "编程 Agent", model_id: "m2" }),
]);

describe("listAgentChoices：选择器的行", () => {
  it("列出全部助手，带上它会用的模型名", () => {
    const list = agentListOf([
      definitionOf(),
      definitionOf({ id: "coder", name: "编程 Agent", model_id: "m2" }),
    ]);

    const choices = listAgentChoices(configOf(), list);

    expect(choices.map((choice) => choice.id)).toEqual(["default", "coder"]);
    expect(choices[1]).toMatchObject({
      name: "编程 Agent",
      model_id: "m2",
      model_name: "模型二",
    });
  });

  it("助手定义没绑模型时，显示全局兜底那一级的模型（只是显示）", () => {
    const bare = agentListOf([definitionOf({ model_id: undefined })]);

    expect(listAgentChoices(configOf({ default_model: "m2" }), bare)[0]).toMatchObject({
      model_id: "m2",
      model_name: "模型二",
    });
  });

  it("模型已经被删掉时回落成 id（不编一个名字）", () => {
    const list = agentListOf([definitionOf({ model_id: "gone" })]);

    expect(listAgentChoices(configOf(), list)[0]).toMatchObject({
      model_id: "gone",
      model_name: "gone",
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

    const check = checkAgentSwitch({ config, list: AGENTS, target_agent_id: "coder" });

    expect(check).toEqual({
      ok: true,
      summary: t("agentSwitch.summary", {
        name: "编程 Agent",
        id: "coder",
        model: "模型二",
        model_id: "m2",
      }),
    });
    expect(config).toEqual(before);
  });

  it("助手不存在时回一句原因（而不是抛错让上层去猜）", () => {
    const check = checkAgentSwitch({
      config: configOf(),
      list: AGENTS,
      target_agent_id: "ghost",
    });

    expect(check).toEqual({
      ok: false,
      name: "ghost",
      reason: t("agentSwitch.err.agentMissing", { id: "ghost" }),
    });
  });
});
