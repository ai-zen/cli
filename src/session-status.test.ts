/**
 * 会话状态组装的用例：四样派生值（模型 / 思考档 / 状态栏五块 / 速率采样）。
 *
 * 这一份不连宿主 —— 那四样的输入全在手上（会话那几格的读口 + 已解析的配置 + 一条定义），所以用例直接
 * 把输入摆出来，一条断言一格里是什么。三条纪律钉在这里：
 *
 * 1. **哪台模型按宿主解析的那个次序**（这一行覆盖 > 定义绑的 > 全局默认）——「依定义跑的那一段在状态栏
 *    上是空名字」那一步接上了；
 * 2. **状态栏那五块里的每一格都是会话读口上的原值**，这一层不替它再算一遍、也不拿默认值填；
 * 3. **速率是度量不是快照**：喂两眼看它算出速度，时间用注入的 `now` 钉住，不靠等；数的是片拼起来那
 *    一路的增量（`streamOf`），不是整条消息那一格（一轮里只来几帧，两帧之间看着没动）。
 */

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

/** 一份配置：两台模型（一台收图、一台只有文本档），一条全局默认 */
const CONFIG: AppConfig = {
  endpoints: [],
  models: [
    {
      id: "m1",
      name: "模型一",
      endpointId: "e1",
      vision: true,
      reasoningLevels: ["low", "high"],
    },
    { id: "m2", name: "模型二", endpointId: "e1", reasoningLevels: [] },
    { id: "m3", endpointId: "e1" },
  ],
  imageModels: [],
  language: "en",
  autoTitle: true,
  maxToolOutput: 32768,
  abortedMessageStrategy: "keep",
  abortedToolRoundStrategy: "fill",
  defaultAgent: "default",
  defaultModel: "m3",
  defaultImageModel: null,
  defaultMigrationModel: null,
  namingModel: null,
  viewMode: "detailed",
};

const definitionOf = (overrides: Partial<AgentDefinition> = {}): AgentDefinition => ({
  id: "default",
  modelId: "m2",
  ...overrides,
});

const sessionOf = (overrides: Partial<SessionStatusSource> = {}): SessionStatusSource => ({
  messages: [],
  state: "idle",
  streamOf: () => NO_STREAM,
  alive: true,
  inputPaused: false,
  outputPaused: false,
  modelId: null,
  thinkingLevel: null,
  totalTokens: 20345,
  lastTokens: 1284,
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
    const status = sessionStatusOf(inputOf({ session: sessionOf({ modelId: "m1" }) }));
    expect(status.model).toEqual({
      modelId: "m1",
      name: "模型一",
      vision: true,
      source: "session",
    });
  });

  it("模型：这一行没覆盖时按定义上绑的那台算 —— 名字与收不收图都跟过去，来源是 agent", () => {
    const status = sessionStatusOf(inputOf());
    // 行上那一格仍然是 null：这一段自己没有覆盖模型
    expect(status.model.modelId).toBeNull();
    // 而真会跑的是定义上那一台
    expect(status.model.name).toBe("模型二");
    expect(status.model.vision).toBe(false);
    expect(status.model.source).toBe("agent");
  });

  it("模型：定义也没绑就落到全局默认；三处都没有就没有名字可显示（不编一个 id 冒充）", () => {
    const byDefault = sessionStatusOf(
      inputOf({ definition: definitionOf({ modelId: undefined }) }),
    );
    // m3 在配置里没有 `name`：显示 id，这是 `config.ts` 那一处「名字缺了按 id 补」的读法
    expect(byDefault.model.name).toBe("m3");
    expect(byDefault.model.source).toBe("session");

    const nothing = sessionStatusOf(
      inputOf({
        definition: undefined,
        config: { ...CONFIG, defaultModel: null },
        session: sessionOf({ modelId: null }),
      }),
    );
    expect(nothing.model).toEqual({ modelId: null, name: "", vision: false, source: "session" });
  });

  it("模型：配置里查不到那一条时，名字退到行上那个 id、且一律报「不收图」", () => {
    const status = sessionStatusOf(inputOf({ session: sessionOf({ modelId: "没有这一台" }) }));
    expect(status.model.name).toBe("没有这一台");
    expect(status.model.vision).toBe(false);
  });

  it("思考档：可选档位来自有效那台模型，选中的是行上那一格", () => {
    const manual = sessionStatusOf(
      inputOf({ session: sessionOf({ modelId: "m1", thinkingLevel: "high" }) }),
    );
    expect(manual.thinking).toEqual({
      levels: ["low", "high"],
      selected: "high",
      source: "manual",
      params: {},
    });

    const following = sessionStatusOf(inputOf({ session: sessionOf({ modelId: "m1" }) }));
    expect(following.thinking).toEqual({
      levels: ["low", "high"],
      selected: null,
      source: "following_default",
      params: {},
    });
  });

  it("思考档：那一台模型没有档位就是「不可调」；行上写着档位而模型里没有那一档就是「自定义」", () => {
    const fixed = sessionStatusOf(
      inputOf({ session: sessionOf({ modelId: "m2", thinkingLevel: "high" }) }),
    );
    expect(fixed.thinking).toEqual({
      levels: [],
      selected: "high",
      source: "not_adjustable",
      params: {},
    });

    const custom = sessionStatusOf(
      inputOf({ session: sessionOf({ modelId: "m1", thinkingLevel: "max" }) }),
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
          modelId: "m1",
          thinkingLevel: "low",
          state: "working",
          alive: true,
          inputPaused: false,
          outputPaused: true,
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
      inputPaused: false,
      outputPaused: true,
      alive: true,
    });
    const usage = status.blocks.find((block) => block.id === "usage");
    expect(usage?.id === "usage" && usage.facts).toEqual({
      lastTokens: 1284,
      totalTokens: 20345,
      // 测试那一份模型定义里没声明上下文窗口
      contextWindow: null,
    });
    // 速率那一块指着同一条采样（不是抄一份值），「手上有没有活」由 state 那一格说
    const rateBlock = status.blocks.find((block) => block.id === "rate");
    expect(rateBlock?.id === "rate" && rateBlock.facts.rate).toBe(rate);
    expect(rateBlock?.id === "rate" && rateBlock.facts.working).toBe(true);
    // 身份块就是上面那两格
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
    // 只是编译期的断言：主屏把那一段 `ChatSession` 原样交进来，不另抄一份适配
    const accepts = (session: ChatSession): SessionStatusSource => session;
    expect(typeof accepts).toBe("function");
  });

  it("纯函数：同一个输入算两次一样，且不改入参", () => {
    const input = inputOf({ session: sessionOf({ modelId: "m1", thinkingLevel: "low" }) });
    const before = JSON.stringify(input);
    expect(sessionStatusOf(input)).toEqual(sessionStatusOf(input));
    expect(JSON.stringify(input)).toBe(before);
  });

  it("配置换了（`/model` 之后重新读的那一份）下一次算就是新的：这一层不缓存", () => {
    const session = sessionOf({ modelId: "m1" });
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

/** 一条助手消息：`createdAt` 与 `usage` 是 core 的必填格，夹具补齐 */
const said = (overrides: Partial<AgentNS.Message> = {}): AgentNS.Message => ({
  id: "a-1",
  createdAt: 1,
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

/** 没有片来过的消息那两格（与 `SessionMirror.streamOf` 缺省的交回那份形状一样：两格空串） */
const NO_STREAM: MessageStream = { text: "", reasoning: "" };

/**
 * 速率采样要的那一份读口：整条消息那一格 + 某条消息已经吐出来的那一段 + 状态。
 *
 * `streams` 里没有提到的那条消息就是「还没有片来过」。宿主不发片的时候整份都不写，那时只有整条那一格
 * 在动 —— 下面几条老用例就是那种场合，新那一条走的是片那一路。
 */
const reading = (
  messages: readonly AgentNS.Message[],
  options: {
    readonly streams?: Readonly<Record<string, MessageStream>>;
    readonly state?: AgentNS.AgentState | null;
  } = {},
): RateReading => ({
  messages,
  // `null` 是「没有活物」，与「没给这一格」不是一回事（`??` 会把两个都算成缺省那一档）
  state: options.state === undefined ? "working" : options.state,
  streamOf: (messageId) => options.streams?.[messageId] ?? NO_STREAM,
});

describe("SessionRateSampler（速率那一格）", () => {
  it("没在跑、也还没跑过的时候没有速率可报", () => {
    const sampler = new SessionRateSampler();
    expect(sampler.sample(reading([], { state: null }), 1_000)).toEqual(IDLE_RATE);
  });

  it("手上有一轮在跑：按看见的新字算实时速率（时间用注入的 now 钉住）", () => {
    const sampler = new SessionRateSampler();
    // 这一轮开跑：手上已经有一条上一轮的回话（它的字不该算进这一轮）
    const older = said({ id: "a-0", content: "上一轮说的那一句" });
    sampler.sample(reading([older]), 2_000);
    sampler.sample(reading([older, said({ content: "好" })]), 2_000);
    const live = sampler.sample(
      reading([older, said({ content: "好，这一段的答案是这个" })]),
      2_600,
    );
    expect(live.running).toBe(true);
    expect(live.average).toBeNull();
    // 600ms 的窗口里多出来十来个字：速率是一个正数（具体多少由 `session-rate.ts` 的算法定）
    expect(live.live).toBeGreaterThan(0);
  });

  it("收口那一刻：用这一轮的 completion token 钉准，交回平均速率", () => {
    const sampler = new SessionRateSampler();
    const older = said({ id: "a-0", content: "上一轮", usage: used(100) });
    sampler.sample(reading([older]), 1_000);
    sampler.sample(reading([older, said({ content: "好" })]), 1_000);
    const done = sampler.sample(
      // 这一条自己的 `usage` 是这一轮的量（40）：总量 = 上一条的 100 + 这一条的 40
      reading([older, said({ content: "好，这一段的答案是这个，还有一点", usage: used(40) })], {
        state: "idle",
      }),
      2_000,
    );
    expect(done.running).toBe(false);
    expect(done.live).toBeNull();
    // 这一轮用了 40（`140 - 100`），跨度 1 秒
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
    // 第二条回话是新的一条：它自己的字从头数，不是拿上一条的长度当增量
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
    // 同一条消息变短：增量按「现在有多少」与「看见过多少」的较小那个切，凭空多出来的那些字不喂进去
    const after = sampler.sample(reading([said({ content: "一二" })]), 1_400);
    expect(after.running).toBe(true);
    expect(after.live ?? 0).toBeGreaterThanOrEqual(0);
  });

  it("同一轮里两次 chunk：速率按片那一路的增量走，不等整条消息那一帧", () => {
    const sampler = new SessionRateSampler();
    // 整条那一格从头到尾都是空的（还没到定稿那一帧）：这一轮的速率只能从片上数出来
    const empty = [said({ content: "" })];
    sampler.sample(reading(empty), 1_000);
    // 第一片：只有片那一路在长，这时候窗口还不够宽（`MIN_SPAN_MS`），还没有速率可报
    const first = sampler.sample(
      reading(empty, { streams: { "a-1": { text: "这一段答案", reasoning: "" } } }),
      1_200,
    );
    expect(first.running).toBe(true);
    expect(first.live).toBeNull();
    // 第二片：整条那一格仍然一个字没动，而片那一路又长了一截 —— 速率就在这一步出来
    const second = sampler.sample(
      reading(empty, { streams: { "a-1": { text: "这一段答案，还有后面这半句", reasoning: "" } } }),
      1_600,
    );
    expect(second.live ?? 0).toBeGreaterThan(0);

    // 定稿那一帧把同一段字再报一遍（整条那一格追上片那一路）：不重复计，速率不跳
    const settled = sampler.sample(
      reading([said({ content: "这一段答案，还有后面这半句" })], {
        streams: { "a-1": { text: "这一段答案，还有后面这半句", reasoning: "" } },
      }),
      1_600,
    );
    expect(settled.live).toBeCloseTo(second.live ?? 0, 5);
  });
});
