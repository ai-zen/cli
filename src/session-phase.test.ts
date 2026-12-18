/**
 * 阶段文案用例：几样契约事实 → 一句话。
 *
 * 新契约里没有阶段值（没有六态、没有 `generation`）：宿主只报忙闲，更细的「在想 / 在拼工具 /
 * 在等工具 / 在出字」由客户端按那条消息的 `status` / `reasoning` / `content` /
 * `tool_calls` 自己推。所以这里断言的是「事实 → 人话」这一层，一句话都不许变成可以存下来的一格。
 *
 * 「排队」不在这一层：队里那几句由屏上那块排队区逐条回显（见 `tui/components.tsx` 的 `InboxArea`）。
 */

import { afterEach, describe, expect, it } from "vitest";
import { phaseLine } from "./session-phase.js";
import type { PhaseFacts } from "./session-phase.js";
import { DEFAULT_LOCALE, setLocale } from "./i18n/index.js";
import { AgentNS } from "@ai-zen/agents-core";

afterEach(() => setLocale(DEFAULT_LOCALE));

/** 一条 AgentDefinition 消息（仅生成用例关心的那几格） */
function assistant(overrides: Partial<AgentNS.Message> = {}): AgentNS.Message {
  return {
    id: "m1",
    // `createdAt` 是 core 的必填格（夹具补齐，断言一个字不动）
    createdAt: overrides.createdAt ?? 1,
    role: AgentNS.Role.Assistant,
    status: AgentNS.MessageStatus.Writing,
    ...overrides,
  };
}

const user = (): AgentNS.Message => ({
  id: "u1",
  createdAt: 1,
  role: AgentNS.Role.User,
  content: "hi",
});

const toolCall = (name?: string, id = "t1"): AgentNS.ToolCall => ({
  id,
  function: name === undefined ? {} : { name },
});

const toolResult = (callId: string): AgentNS.Message => ({
  id: `r-${callId}`,
  createdAt: 1,
  role: AgentNS.Role.Tool,
  tool_call_id: callId,
  content: "ok",
});

/** 只关心消息那几格的现读事实 */
const inline = (messages: AgentNS.Message[]) => ({
  status: "working" as const,
  messages,
});

/**
 * 用例的默认入口：`handingOff` 缺省为 `false`（不在交接）。
 *
 * 只有交接那一条用例会显式把它写成 `true` —— 生产里两个调用点（会话屏、`/sessions`）都从
 * `session.handoffSince` 现取现传，不存在「忘了传」这一路径。
 */
const line = (
  facts: Omit<PhaseFacts, "handingOff" | "openedMessageId"> & {
    handingOff?: boolean;
    openedMessageId?: string | null;
  },
) => phaseLine({ handingOff: false, openedMessageId: null, ...facts });

describe("phaseLine（契约事实 → 阶段那一句话）", () => {
  it("手上没活 → `null`（不占行）", () => {
    setLocale("zh");
    expect(line({ status: "idle", messages: [] })).toBeNull();
    // 读数还没到也不许说「在忙什么」
    expect(line({ status: null, messages: [assistant()] })).toBeNull();
  });

  /**
   * `pending` 是「本批收口了、队列里还压着没取走」（内核那一档；旧版叫 `queued`）：它同样没有
   * 「此刻在干什么」可报 —— 说「在等工具返回」会把中断那一刻的阶段永远挂在屏上
   * （那件事已经结束了）。
   */
  it("有活压着但没在跑（pending）→ 也不占行；那条 fact 归排队区与状态栏闸门说", () => {
    setLocale("zh");
    expect(line({ status: "pending", messages: [user(), assistant()] })).toBeNull();
  });

  it("忙、但这一批的消息还没落下来 → 连接中…", () => {
    setLocale("zh");
    expect(line({ status: "working", messages: [] })).toBe("连接中…");
    // 用户那句刚落、AgentDefinition 那条还没冒出来：同样还在等
    expect(line({ status: "working", messages: [user()] })).toBe("连接中…");
  });

  /**
   * 「排队」不在这条线上：屏上那块排队区已经把队里那几句逐条回显了（「排队中 <原话>」），
   * 阶段行再报一次只是把同一件事说两遍。这一行只回答「这一任此刻在干什么」。
   */
  it("阶段行从不喊「排队」：那件事归排队区，这里按手上实际在干什么说", () => {
    setLocale("zh");
    const said = [
      line({ status: "working", messages: [] }), // 这一批还没落下来 → 连接中
      line({ status: "working", messages: [user()] }), // 用户那句刚落 → 连接中
      // 占位在、请求还没被受理 → 仍是连接中（与上一格分开是 `request-open` 的用处）
      line({ status: "working", messages: [user(), assistant()], openedMessageId: null }),
      line(inline([user(), assistant({ reasoning: { text: "想一想" } })])), // 在想
      line(inline([user(), assistant({ content: "答案" })])), // 在输出
    ];
    for (const phase of said) expect(phase).not.toContain("排队");
    expect(said).toEqual(["连接中…", "连接中…", "连接中…", "思考中…", "输出中…"]);
  });

  it("请求已 open、助手那条还空着 → 等待首字…（服务端受理了，还没吐字）", () => {
    setLocale("zh");
    expect(line({ ...inline([user(), assistant()]), openedMessageId: "m1" })).toBe("等待首字…");
  });

  it("占位在、但这一轮还没 open → 连接中…（还在建连，与服务端排队不是一回事）", () => {
    setLocale("zh");
    expect(line({ ...inline([user(), assistant()]), openedMessageId: null })).toBe("连接中…");
    // open 的是别的（上一轮）那条：这一轮仍然算没 open
    expect(line({ ...inline([user(), assistant()]), openedMessageId: "别的" })).toBe("连接中…");
  });

  it("思考与正文分开：只有 reasoning 说思考中，有正文才说输出中", () => {
    setLocale("zh");
    expect(line(inline([user(), assistant({ reasoning: { text: "想一想" } })]))).toBe("思考中…");
    expect(
      line(inline([user(), assistant({ reasoning: { text: "想一想" }, content: "答案是" })])),
    ).toBe("输出中…");
  });

  /**
   * 这两档只说「这一刻在干什么」，不报具体是哪一件：工具名在消息那一栏里本来就有，
   * 阶段那一格再念一遍只是把同一件事说两遍。
   */
  it("拼工具参数时只说「调用工具…」，不念工具名（名字到没到都一样）", () => {
    setLocale("zh");
    const withName = line(inline([user(), assistant({ tool_calls: [toolCall("read_file")] })]));
    const withoutName = line(inline([user(), assistant({ tool_calls: [toolCall()] })]));
    expect(withName).toBe("调用工具…");
    expect(withoutName).toBe("调用工具…");
    // 工具名不上屏：屏上那是消息栏的活，不是阶段格的
    expect(withName ?? "").not.toContain("read_file");
  });

  it("参数拼完（`finish_reason: tool_calls`）→ 只说「等待工具返回…」，单件并行一个说法", () => {
    setLocale("zh");
    expect(
      line(
        inline([
          user(),
          assistant({
            tool_calls: [toolCall("grep")],
            finish_reason: AgentNS.FinishReason.ToolCalls,
          }),
        ]),
      ),
    ).toBe("等待工具返回…");
    const parallel = line(
      inline([
        user(),
        assistant({
          tool_calls: [toolCall("edit", "t1"), toolCall("exec", "t2")],
          finish_reason: AgentNS.FinishReason.ToolCalls,
        }),
      ]),
    );
    expect(parallel).toBe("等待工具返回…");
    expect(parallel ?? "").not.toContain("edit");
  });

  it("工具结果回来一条还是全部回来 → 都是同一句「等待工具返回…」（不念工具名）", () => {
    setLocale("zh");
    const call = assistant({
      tool_calls: [toolCall("edit", "t1"), toolCall("exec", "t2")],
      finish_reason: AgentNS.FinishReason.ToolCalls,
    });
    // 回来一条：还剩一件在跑
    expect(line(inline([user(), call, toolResult("t1")]))).toBe("等待工具返回…");
    // 两条都回来了：下一次请求正在路上
    expect(line(inline([user(), call, toolResult("t1"), toolResult("t2")]))).toBe("等待工具返回…");
  });

  it("五句话都在，且彼此可分辨（都说「处理中…」的话用户分不清在思考、出字还是等工具）", () => {
    setLocale("zh");
    const lines = [
      line({ status: "working", messages: [] }), // 连上了
      line(inline([user(), assistant({ reasoning: { text: "x" } })])), // 在想
      line(inline([user(), assistant({ content: "x" })])), // 在输出
      line(inline([user(), assistant({ tool_calls: [toolCall()] })])), // 调工具
      line(
        inline([
          user(),
          assistant({ tool_calls: [toolCall()], finish_reason: AgentNS.FinishReason.ToolCalls }),
        ]),
      ), // 等工具回来
    ];
    expect(new Set(lines).size).toBe(5);
  });

  it("英文界面同一套事实换一种说法", () => {
    setLocale("en");
    expect(line(inline([user(), assistant({ reasoning: { text: "x" } })]))).toBe("Thinking…");
    expect(
      line(
        inline([
          user(),
          assistant({
            tool_calls: [toolCall("grep")],
            finish_reason: AgentNS.FinishReason.ToolCalls,
          }),
        ]),
      ),
    ).toBe("Waiting for the tool…");
  });

  it("**正在交接**盖过其余一切：闲也在说、忙也在说（PRD 4.5）", () => {
    setLocale("zh");
    // 独立交接那一路没有流可看，这一格会是 idle —— 仍然要说「正在交接」
    expect(line({ status: "idle", messages: [], handingOff: true })).toBe("正在交接…");
    // 自交接在写文档（忙）：不报「思考中 / 输出中」，只说正在交接
    expect(
      line({
        status: "working",
        messages: [assistant({ content: "x" })],
        handingOff: true,
      }),
    ).toBe("正在交接…");
    // 读数还没回来也一样（交接是宿主挂牌的事实，不靠忙闲判）
    expect(line({ status: null, messages: [], handingOff: true })).toBe("正在交接…");
    setLocale("en");
    expect(line({ status: "idle", messages: [], handingOff: true })).toBe("Handing off…");
  });
});
