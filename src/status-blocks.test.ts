import { describe, expect, it } from "vitest";
import { statusBlocksOf, type StatusBlockFacts } from "./status-blocks.js";
import type { RateSample } from "./session-rate.js";

const IDLE: RateSample = { live: null, average: null, running: false };

function facts(overrides: Partial<StatusBlockFacts> = {}): StatusBlockFacts {
  return {
    model: { model_id: "m1", name: "模型一", vision: false, source: "agent" },
    thinking: { levels: [], selected: null, source: "not_adjustable", params: {} },
    last_tokens: 1284,
    total_tokens: 20345,
    context_window: 200_000,
    rate: IDLE,
    working: false,
    status: "idle",
    input_paused: false,
    output_paused: false,
    alive: true,
    ...overrides,
  };
}

describe("statusBlocksOf", () => {
  it("五块按摆放顺序给出：身份 → 四件事 → 用量 → 速率 → 快捷键", () => {
    expect(statusBlocksOf(facts()).map((block) => block.id)).toEqual([
      "identity",
      "gates",
      "usage",
      "rate",
      "keys",
    ]);
  });

  it("四件事各一格地传下去 —— 不合成、不推算（PRD 4.4）", () => {
    const blocks = statusBlocksOf(
      facts({ status: "working", input_paused: true, output_paused: true, alive: false }),
    );
    const gates = blocks.find((block) => block.id === "gates");
    expect(gates).toEqual({
      id: "gates",
      facts: { status: "working", input_paused: true, output_paused: true, alive: false },
    });
  });

  it("用量块带着会话层算好的两个数：本轮 / 累计", () => {
    const usage = statusBlocksOf(facts()).find((block) => block.id === "usage");
    expect(usage?.id === "usage" && usage.facts).toEqual({
      last_tokens: 1284,
      total_tokens: 20345,
      context_window: 200_000,
    });
  });

  it("还没答过时两个数是 `null`（不写 0 假装）：块照样在，内容由渲染层决定不占位", () => {
    const usage = statusBlocksOf(facts({ last_tokens: null, total_tokens: null })).find(
      (block) => block.id === "usage",
    );
    expect(usage?.id === "usage" && usage.facts).toEqual({
      last_tokens: null,
      total_tokens: null,
      context_window: 200_000,
    });
  });

  it("身份块只有两处活事实：模型 / 思考档（助手那一格已经从状态栏拿掉）", () => {
    const [identity] = statusBlocksOf(facts());
    expect(identity?.id).toBe("identity");
    if (identity?.id !== "identity") throw new Error("身份块不见了");
    expect(identity.facts.model.model_id).toBe("m1");
    expect(identity.facts.thinking.source).toBe("not_adjustable");
    expect(Object.keys(identity.facts).sort()).toEqual(["model", "thinking"]);
  });

  it("块里的值是同一份对象（不是抄一份值）—— 改一处事实，下一帧就看见", () => {
    const input = facts();
    const rate = statusBlocksOf(input).find((block) => block.id === "rate");
    expect(rate?.id === "rate" && rate.facts.rate === input.rate).toBe(true);
  });

  it("速率块同时带「手上有没有活」：生成中看实时、没活时看平均，那一格由事实带着", () => {
    const busyBlock = statusBlocksOf(facts({ working: true })).find((block) => block.id === "rate");
    expect(busyBlock?.id === "rate" && busyBlock.facts.working).toBe(true);
  });

  it("快捷键块没有宿主事实（写的是界面自己的话）", () => {
    const keys = statusBlocksOf(facts()).find((block) => block.id === "keys");
    expect(keys).toEqual({ id: "keys" });
  });

  it("上下文占用 / 目录 / 在跑的工具 仍然不进来（阶段行里已经有了）", () => {
    const ids = statusBlocksOf(facts()).map((block) => block.id);
    expect(ids).toHaveLength(5);
    expect(ids).not.toContain("context");
    expect(ids).not.toContain("folder");
    expect(ids).not.toContain("tools");
  });
});
