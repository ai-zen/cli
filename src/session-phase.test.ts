import { afterEach, describe, expect, it } from "vitest";
import { messagePhaseLine, phaseLine } from "./session-phase.js";
import type { PhaseFacts } from "./session-phase.js";
import { DEFAULT_LOCALE, setLocale } from "./i18n/index.js";
import { AgentNS } from "@ai-zen/agents-core";

afterEach(() => setLocale(DEFAULT_LOCALE));

function assistant(overrides: Partial<AgentNS.Message> = {}): AgentNS.Message {
  return {
    id: "m1",
    created_at: overrides.created_at ?? 1,
    role: AgentNS.Role.Assistant,
    status: AgentNS.MessageStatus.Writing,
    ...overrides,
  };
}

const user = (): AgentNS.Message => ({
  id: "u1",
  created_at: 1,
  role: AgentNS.Role.User,
  content: "hi",
});

const tool_call = (name?: string, id = "t1"): AgentNS.ToolCall => ({
  id,
  function: name === undefined ? {} : { name },
});

const toolResult = (callId: string): AgentNS.Message => ({
  id: `r-${callId}`,
  created_at: 1,
  role: AgentNS.Role.Tool,
  tool_call_id: callId,
  content: "ok",
});

const NO_STREAM = { text: "", reasoning: "" };
const streamSource = (text: string, reasoning: string) => () => ({ text, reasoning });

const inline = (messages: AgentNS.Message[]) => ({
  status: "working" as const,
  messages,
});

const line = (
  facts: Omit<PhaseFacts, "handing_off" | "opened_message_id" | "streamOf"> & {
    handing_off?: boolean;
    opened_message_id?: string | null;
    streamOf?: PhaseFacts["streamOf"];
  },
) =>
  phaseLine({ handing_off: false, opened_message_id: null, streamOf: () => NO_STREAM, ...facts });

describe("phaseLine（契约事实 → 阶段那一句话）", () => {
  it("手上没活 → `null`（不占行）", () => {
    setLocale("zh");
    expect(line({ status: "idle", messages: [] })).toBeNull();
    expect(line({ status: null, messages: [assistant()] })).toBeNull();
  });

  it("有活压着但没在跑（pending）→ 也不占行；那条 fact 归排队区与状态栏闸门说", () => {
    setLocale("zh");
    expect(line({ status: "pending", messages: [user(), assistant()] })).toBeNull();
  });

  it("忙、但这一批的消息还没落下来 → 连接中…", () => {
    setLocale("zh");
    expect(line({ status: "working", messages: [] })).toBe("连接中…");
    expect(line({ status: "working", messages: [user()] })).toBe("连接中…");
  });

  it("阶段行从不喊「排队」：那件事归排队区，这里按手上实际在干什么说", () => {
    setLocale("zh");
    const said = [
      line({ status: "working", messages: [] }),
      line({ status: "working", messages: [user()] }),
      line({ status: "working", messages: [user(), assistant()], opened_message_id: null }),
      line(inline([user(), assistant({ reasoning: { text: "想一想" } })])),
      line(inline([user(), assistant({ content: "答案" })])),
    ];
    for (const phase of said) expect(phase).not.toContain("排队");
    expect(said).toEqual(["连接中…", "连接中…", "连接中…", "思考中…", "输出中…"]);
  });

  it("请求已 open、助手那条还空着 → 等待首字…（服务端受理了，还没吐字）", () => {
    setLocale("zh");
    expect(line({ ...inline([user(), assistant()]), opened_message_id: "m1" })).toBe("等待首字…");
  });

  it("占位在、但这一轮还没 open → 连接中…（还在建连，与服务端排队不是一回事）", () => {
    setLocale("zh");
    expect(line({ ...inline([user(), assistant()]), opened_message_id: null })).toBe("连接中…");
    expect(line({ ...inline([user(), assistant()]), opened_message_id: "别的" })).toBe("连接中…");
  });

  it("思考与正文分开：只有 reasoning 说思考中，有正文才说输出中", () => {
    setLocale("zh");
    expect(line(inline([user(), assistant({ reasoning: { text: "想一想" } })]))).toBe("思考中…");
    expect(
      line(inline([user(), assistant({ reasoning: { text: "想一想" }, content: "答案是" })])),
    ).toBe("输出中…");
  });

  it("拼工具参数时只说「调用工具…」，不念工具名（名字到没到都一样）", () => {
    setLocale("zh");
    const withName = line(inline([user(), assistant({ tool_calls: [tool_call("read_file")] })]));
    const withoutName = line(inline([user(), assistant({ tool_calls: [tool_call()] })]));
    expect(withName).toBe("调用工具…");
    expect(withoutName).toBe("调用工具…");
    expect(withName ?? "").not.toContain("read_file");
  });

  it("参数拼完（`finish_reason: tool_calls`）→ 只说「等待工具返回…」，单件并行一个说法", () => {
    setLocale("zh");
    expect(
      line(
        inline([
          user(),
          assistant({
            tool_calls: [tool_call("grep")],
            finish_reason: AgentNS.FinishReason.ToolCalls,
          }),
        ]),
      ),
    ).toBe("等待工具返回…");
    const parallel = line(
      inline([
        user(),
        assistant({
          tool_calls: [tool_call("edit", "t1"), tool_call("exec", "t2")],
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
      tool_calls: [tool_call("edit", "t1"), tool_call("exec", "t2")],
      finish_reason: AgentNS.FinishReason.ToolCalls,
    });
    expect(line(inline([user(), call, toolResult("t1")]))).toBe("等待工具返回…");
    expect(line(inline([user(), call, toolResult("t1"), toolResult("t2")]))).toBe("等待工具返回…");
  });

  it("五句话都在，且彼此可分辨（都说「处理中…」的话用户分不清在思考、出字还是等工具）", () => {
    setLocale("zh");
    const lines = [
      line({ status: "working", messages: [] }),
      line(inline([user(), assistant({ reasoning: { text: "x" } })])),
      line(inline([user(), assistant({ content: "x" })])),
      line(inline([user(), assistant({ tool_calls: [tool_call()] })])),
      line(
        inline([
          user(),
          assistant({ tool_calls: [tool_call()], finish_reason: AgentNS.FinishReason.ToolCalls }),
        ]),
      ),
    ];
    expect(new Set(lines).size).toBe(5);
  });

  it("正文在流里、message.content 还空着 → 输出中…（不误报等待首字）", () => {
    setLocale("zh");
    expect(
      line({
        ...inline([user(), assistant()]),
        opened_message_id: "m1",
        streamOf: streamSource("正在输出", ""),
      }),
    ).toBe("输出中…");
  });

  it("推理在流里 → 思考中…；文本流盖过推理流；工具盖过两者", () => {
    setLocale("zh");
    expect(
      line({
        ...inline([user(), assistant()]),
        opened_message_id: "m1",
        streamOf: streamSource("", "想一想"),
      }),
    ).toBe("思考中…");
    expect(
      line({
        ...inline([user(), assistant()]),
        streamOf: streamSource("答案", "想一想"),
      }),
    ).toBe("输出中…");
    expect(
      line({
        ...inline([user(), assistant({ tool_calls: [tool_call("grep")] })]),
        streamOf: streamSource("答案", "想一想"),
      }),
    ).toBe("调用工具…");
    expect(
      line({
        ...inline([
          user(),
          assistant({
            tool_calls: [tool_call("grep")],
            finish_reason: AgentNS.FinishReason.ToolCalls,
          }),
        ]),
        streamOf: streamSource("答案", "想一想"),
      }),
    ).toBe("等待工具返回…");
  });

  it("英文界面同一套事实换一种说法", () => {
    setLocale("en");
    expect(line(inline([user(), assistant({ reasoning: { text: "x" } })]))).toBe("Thinking…");
    expect(
      line(
        inline([
          user(),
          assistant({
            tool_calls: [tool_call("grep")],
            finish_reason: AgentNS.FinishReason.ToolCalls,
          }),
        ]),
      ),
    ).toBe("Waiting for the tool…");
  });

  it("**正在交接**盖过其余一切：闲也在说、忙也在说（PRD 4.5）", () => {
    setLocale("zh");
    expect(line({ status: "idle", messages: [], handing_off: true })).toBe("正在交接…");
    expect(
      line({
        status: "working",
        messages: [assistant({ content: "x" })],
        handing_off: true,
      }),
    ).toBe("正在交接…");
    expect(line({ status: null, messages: [], handing_off: true })).toBe("正在交接…");
    setLocale("en");
    expect(line({ status: "idle", messages: [], handing_off: true })).toBe("Handing off…");
  });
});

describe("messagePhaseLine（进行中消息自己的状态行，读流）", () => {
  it("请求未开 → 连接中；已 open → 等待首字；推理/正文流照旧优先", () => {
    setLocale("zh");
    const pending = assistant({ content: undefined });
    expect(messagePhaseLine(pending, NO_STREAM, false)).toBe("连接中…");
    expect(messagePhaseLine(pending, NO_STREAM, true)).toBe("等待首字…");
    expect(messagePhaseLine(pending, { text: "", reasoning: "先想" }, false)).toBe("思考中…");
    expect(messagePhaseLine(pending, { text: "在说", reasoning: "先想" }, false)).toBe("输出中…");
  });

  it("工具调用 / 等工具返回优先于流内容与开关状态", () => {
    setLocale("zh");
    const calling = assistant({ tool_calls: [tool_call("grep")] });
    const waiting = assistant({
      tool_calls: [tool_call("grep")],
      finish_reason: AgentNS.FinishReason.ToolCalls,
    });
    expect(messagePhaseLine(calling, { text: "x", reasoning: "y" }, false)).toBe("调用工具…");
    expect(messagePhaseLine(waiting, { text: "x", reasoning: "y" }, true)).toBe("等待工具返回…");
  });

  it("已定稿或不是 assistant → null（不冒充进行中）", () => {
    setLocale("zh");
    expect(
      messagePhaseLine(
        assistant({ status: AgentNS.MessageStatus.Completed, content: "完" }),
        NO_STREAM,
        true,
      ),
    ).toBeNull();
    expect(messagePhaseLine(user(), NO_STREAM, true)).toBeNull();
  });
});
