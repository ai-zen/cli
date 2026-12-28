import { AgentNS } from "@ai-zen/agents-core";
import { describe, expect, it } from "vitest";

import type { AgentDefinition, AppConfig } from "./config.js";
import type { MessageStream } from "./server-client/index.js";
import type { RateSample } from "./session-rate.js";
import { IDLE_RATE } from "./session-rate.js";
import type { ChatSession } from "./session.js";
import type { RateReading, SessionStatusInput, SessionStatusSource } from "./session-status.js";
import { SessionRateSampler, sessionStatusOf } from "./session-status.js";

const IDLE: RateSample = IDLE_RATE;

const CONFIG: AppConfig = {
  endpoints: [],
  models: [
    {
      id: "m1",
      name: "模型一",
      endpoint_id: "e1",
      vision: true,
      reasoning_levels: ["low", "high"],
    },
    { id: "m2", name: "模型二", endpoint_id: "e1", reasoning_levels: [] },
    { id: "m3", endpoint_id: "e1" },
  ],
  image_models: [],
  language: "en",
  auto_title: true,
  max_tool_output: 32768,
  aborted_strategy: "keep",
  default_agent: "default",
  default_model: "m3",
  default_image_model: null,
  default_migration_model: null,
  naming_model: null,
  view_mode: "detailed",
  bell_on_idle: true,
};

const definitionOf = (overrides: Partial<AgentDefinition> = {}): AgentDefinition => ({
  id: "default",
  model_id: "m2",
  ...overrides,
});

const sessionOf = (overrides: Partial<SessionStatusSource> = {}): SessionStatusSource => ({
  messages: [],
  state: "idle",
  streamOf: () => NO_STREAM,
  alive: true,
  input_paused: false,
  output_paused: false,
  model_id: null,
  reasoning_level: null,
  total_tokens: 20345,
  last_tokens: 1284,
  ...overrides,
});

const inputOf = (overrides: Partial<SessionStatusInput> = {}): SessionStatusInput => ({
  session: sessionOf(),
  config: CONFIG,
  definition: definitionOf(),
  rate: IDLE,
  ...overrides,
});

describe("sessionStatusOf（四样派生值）", () => {
  it("模型：行上覆盖了就看那一台，名字与「收不收图」都从配置那一行来", () => {
    const status = sessionStatusOf(inputOf({ session: sessionOf({ model_id: "m1" }) }));
    expect(status.model).toEqual({
      model_id: "m1",
      name: "模型一",
      vision: true,
      source: "session",
    });
  });

  it("模型：这一行没覆盖时按定义上绑的那台算 —— 名字与收不收图都跟过去，来源是 agent", () => {
    const status = sessionStatusOf(inputOf());
    expect(status.model.model_id).toBeNull();
    expect(status.model.name).toBe("模型二");
    expect(status.model.vision).toBe(false);
    expect(status.model.source).toBe("agent");
  });

  it("模型：定义也没绑就落到全局默认；三处都没有就没有名字可显示（不编一个 id 冒充）", () => {
    const byDefault = sessionStatusOf(
      inputOf({ definition: definitionOf({ model_id: undefined }) }),
    );
    expect(byDefault.model.name).toBe("m3");
    expect(byDefault.model.source).toBe("default");

    const nothing = sessionStatusOf(
      inputOf({
        definition: undefined,
        config: { ...CONFIG, default_model: null },
        session: sessionOf({ model_id: null }),
      }),
    );
    expect(nothing.model).toEqual({ model_id: null, name: "", vision: false, source: "default" });
  });

  it("模型：配置里查不到那一条时，名字退到行上那个 id、且一律报「不收图」", () => {
    const status = sessionStatusOf(inputOf({ session: sessionOf({ model_id: "没有这一台" }) }));
    expect(status.model.name).toBe("没有这一台");
    expect(status.model.vision).toBe(false);
  });

  it("思考档：可选档位来自有效那台模型，选中的是行上那一格", () => {
    const manual = sessionStatusOf(
      inputOf({ session: sessionOf({ model_id: "m1", reasoning_level: "high" }) }),
    );
    expect(manual.thinking).toEqual({
      levels: ["low", "high"],
      selected: "high",
      source: "manual",
      params: {},
    });

    const following = sessionStatusOf(inputOf({ session: sessionOf({ model_id: "m1" }) }));
    expect(following.thinking).toEqual({
      levels: ["low", "high"],
      selected: null,
      source: "following_default",
      params: {},
    });
  });

  it("思考档：那一台模型没有档位就是「不可调」；行上写着档位而模型里没有那一档就是「自定义」", () => {
    const fixed = sessionStatusOf(
      inputOf({ session: sessionOf({ model_id: "m2", reasoning_level: "high" }) }),
    );
    expect(fixed.thinking).toEqual({
      levels: [],
      selected: "high",
      source: "not_adjustable",
      params: {},
    });

    const custom = sessionStatusOf(
      inputOf({ session: sessionOf({ model_id: "m1", reasoning_level: "max" }) }),
    );
    expect(custom.thinking).toEqual({
      levels: ["low", "high"],
      selected: "max",
      source: "custom",
      params: {},
    });
  });

  it("状态栏五块：顺序是那一份的，五块里的每一格都是会话读口上的原值", () => {
    const rate: RateSample = { live: 12.5, average: null, running: true };
    const status = sessionStatusOf(
      inputOf({
        session: sessionOf({
          model_id: "m1",
          reasoning_level: "low",
          state: "working",
          alive: true,
          input_paused: false,
          output_paused: true,
        }),
        rate,
      }),
    );
    expect(status.blocks.map((block) => block.id)).toEqual([
      "identity",
      "gates",
      "usage",
      "rate",
      "keys",
    ]);
    const gates = status.blocks.find((block) => block.id === "gates");
    expect(gates?.id === "gates" && gates.facts).toEqual({
      status: "working",
      input_paused: false,
      output_paused: true,
      alive: true,
    });
    const usage = status.blocks.find((block) => block.id === "usage");
    expect(usage?.id === "usage" && usage.facts).toEqual({
      last_tokens: 1284,
      total_tokens: 20345,
      context_window: null,
    });
    const rateBlock = status.blocks.find((block) => block.id === "rate");
    expect(rateBlock?.id === "rate" && rateBlock.facts.rate).toBe(rate);
    expect(rateBlock?.id === "rate" && rateBlock.facts.working).toBe(true);
    const identity = status.blocks.find((block) => block.id === "identity");
    expect(identity?.id === "identity" && identity.facts.model).toEqual(status.model);
    expect(identity?.id === "identity" && identity.facts.thinking).toEqual(status.thinking);
  });

  it("`pending` 不算「手上在跑」：压着几条没在跑时，状态栏那两块说的是这件事", () => {
    const status = sessionStatusOf(inputOf({ session: sessionOf({ state: "pending" }) }));
    const gates = status.blocks.find((block) => block.id === "gates");
    expect(gates?.id === "gates" && gates.facts.status).toBe("pending");
    const rate = status.blocks.find((block) => block.id === "rate");
    expect(rate?.id === "rate" && rate.facts.working).toBe(false);
  });

  it("会话那一面逐格满足这一层的入参（那边改一个名字，这里就红）", () => {
    const accepts = (session: ChatSession): SessionStatusSource => session;
    expect(typeof accepts).toBe("function");
  });

  it("纯函数：同一个输入算两次一样，且不改入参", () => {
    const input = inputOf({ session: sessionOf({ model_id: "m1", reasoning_level: "low" }) });
    const before = JSON.stringify(input);
    expect(sessionStatusOf(input)).toEqual(sessionStatusOf(input));
    expect(JSON.stringify(input)).toBe(before);
  });

  it("配置换了（`/model` 之后重新读的那一份）下一次算就是新的：这一层不缓存", () => {
    const session = sessionOf({ model_id: "m1" });
    const renamed = {
      ...CONFIG,
      models: CONFIG.models.map((model) =>
        model.id === "m1" ? { ...model, name: "改过名的模型" } : model,
      ),
    };
    expect(sessionStatusOf(inputOf({ session })).model.name).toBe("模型一");
    expect(sessionStatusOf(inputOf({ session, config: renamed })).model.name).toBe("改过名的模型");
  });
});

const said = (overrides: Partial<AgentNS.Message> = {}): AgentNS.Message => ({
  id: "a-1",
  created_at: 1,
  role: AgentNS.Role.Assistant,
  status: AgentNS.MessageStatus.Writing,
  content: "",
  ...overrides,
});

const used = (completion: number): AgentNS.Usage => ({
  prompt_tokens: 0,
  completion_tokens: completion,
  total_tokens: completion,
});

const NO_STREAM: MessageStream = { text: "", reasoning: "" };

const reading = (
  messages: readonly AgentNS.Message[],
  options: {
    readonly streams?: Readonly<Record<string, MessageStream>>;
    readonly state?: AgentNS.AgentState | null;
  } = {},
): RateReading => ({
  messages,
  state: options.state === undefined ? "working" : options.state,
  streamOf: (message_id) => options.streams?.[message_id] ?? NO_STREAM,
});

describe("SessionRateSampler（速率那一格）", () => {
  it("没在跑、也还没跑过的时候没有速率可报", () => {
    const sampler = new SessionRateSampler();
    expect(sampler.sample(reading([], { state: null }), 1_000)).toEqual(IDLE_RATE);
  });

  it("手上有一轮在跑：按看见的新字算实时速率（时间用注入的 now 钉住）", () => {
    const sampler = new SessionRateSampler();
    const older = said({ id: "a-0", content: "上一轮说的那一句" });
    sampler.sample(reading([older]), 2_000);
    sampler.sample(reading([older, said({ content: "好" })]), 2_000);
    const live = sampler.sample(
      reading([older, said({ content: "好，这一段的答案是这个" })]),
      2_600,
    );
    expect(live.running).toBe(true);
    expect(live.average).toBeNull();
    expect(live.live).toBeGreaterThan(0);
  });

  it("收口那一刻：用这一轮的 completion token 钉准，交回平均速率", () => {
    const sampler = new SessionRateSampler();
    const older = said({ id: "a-0", content: "上一轮", usage: used(100) });
    sampler.sample(reading([older]), 1_000);
    sampler.sample(reading([older, said({ content: "好" })]), 1_000);
    const done = sampler.sample(
      reading([older, said({ content: "好，这一段的答案是这个，还有一点", usage: used(40) })], {
        state: "idle",
      }),
      2_000,
    );
    expect(done.running).toBe(false);
    expect(done.live).toBeNull();
    expect(done.average).toBeCloseTo(40, 5);
  });

  it("下一轮从新的一行开始：游标与基线都重新落一遍，上一轮的平均不再被带着跑", () => {
    const sampler = new SessionRateSampler();
    sampler.sample(reading([]), 1_000);
    sampler.sample(
      reading([said({ content: "第一轮的回答", usage: used(30) })], { state: "idle" }),
      2_000,
    );
    expect(
      sampler.sample(reading([said({ content: "第一轮的回答", usage: used(30) })]), 5_000).running,
    ).toBe(true);
    const live = sampler.sample(
      reading([
        said({ content: "第一轮的回答", usage: used(30) }),
        said({ id: "a-2", content: "二" }),
      ]),
      5_500,
    );
    expect(live.running).toBe(true);
    expect(live.live).toBeGreaterThan(0);
  });

  it("消息被改短（改判那一拍）不会把旧字再算一遍", () => {
    const sampler = new SessionRateSampler();
    sampler.sample(reading([]), 1_000);
    sampler.sample(reading([said({ content: "一二三四五六七八九十" })]), 1_000);
    const after = sampler.sample(reading([said({ content: "一二" })]), 1_400);
    expect(after.running).toBe(true);
    expect(after.live ?? 0).toBeGreaterThanOrEqual(0);
  });

  it("同一轮里两次 chunk：速率按片那一路的增量走，不等整条消息那一帧", () => {
    const sampler = new SessionRateSampler();
    const empty = [said({ content: "" })];
    sampler.sample(reading(empty), 1_000);
    const first = sampler.sample(
      reading(empty, { streams: { "a-1": { text: "这一段答案", reasoning: "" } } }),
      1_200,
    );
    expect(first.running).toBe(true);
    expect(first.live).toBeNull();
    const second = sampler.sample(
      reading(empty, { streams: { "a-1": { text: "这一段答案，还有后面这半句", reasoning: "" } } }),
      1_600,
    );
    expect(second.live ?? 0).toBeGreaterThan(0);

    const settled = sampler.sample(
      reading([said({ content: "这一段答案，还有后面这半句" })], {
        streams: { "a-1": { text: "这一段答案，还有后面这半句", reasoning: "" } },
      }),
      1_600,
    );
    expect(settled.live).toBeCloseTo(second.live ?? 0, 5);
  });
});
