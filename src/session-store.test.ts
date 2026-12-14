/**
 * 会话那一面（`ChatSession`）在「宿主说了什么」可控时的那一册：来的片落到哪一格、每个动作发出去的是
 * 哪一条过程、入参里省掉了哪一格、失败了长什么样。
 *
 * 为什么还要这一册（`src/session.test.ts` 那一册已经真起了一台宿主 + 一台假端点）：那一册钉的是
 * 「打开、投递、收流、取消、撤回、交接、起名、子代理那一栏在真宿主上连得上」。这一册钉的是只有用
 * 假宿主才造得出来的那些时刻 —— 起手那两份补读失败、流半路收了场（`lost` → `unknown`）、
 * 那一行被删掉（`_session { session: null }`）、某一格「不给就不发」与「给了 `null` 照发」、
 * 失败了是不是原样抛。旧那 1531 行的用例按这一版的形状逐段判过之后留下的就是这些：已经落在
 * `src/session.test.ts` 里的那些（打开 → 投递 → 收流 → 那一排读口）一条都没有再抄一遍。
 */
import { describe, expect, it } from "vitest";

import { AgentNS, sumUsage, addUsage } from "@ai-zen/agents-core";

import { ChatSession } from "./session.js";
import type { SessionMirrorSnapshot } from "./server-client/index.js";
import { fakeHost, formRow, noticeRow, sessionRow } from "./test-support/fake-connection.js";
import type { FakeHost } from "./test-support/fake-connection.js";

const SESSION = "sess-1";
const WORKSPACE = "ws-1";

const userMessage = (id: string, text: string): AgentNS.Message => ({
  id,
  createdAt: 1,
  role: AgentNS.Role.User,
  content: text,
  status: AgentNS.MessageStatus.Completed,
  source: { kind: "user" },
});

const assistantMessage = (
  id: string,
  overrides: Partial<AgentNS.Message> = {},
): AgentNS.Message => ({
  id,
  createdAt: 2,
  role: AgentNS.Role.Assistant,
  content: "答案",
  status: AgentNS.MessageStatus.Completed,
  ...overrides,
});

const usage = (completion: number): AgentNS.Usage => ({
  prompt_tokens: 10,
  completion_tokens: completion,
  total_tokens: 10 + completion,
});

/** 打开那一段（默认 `sess-1`，一行有活物、闸开着） */
async function open(
  host: FakeHost,
  onUpdate: (snapshot: SessionMirrorSnapshot) => void = () => {},
  sessionId = SESSION,
): Promise<ChatSession> {
  return await ChatSession.open(host.handles, sessionId, onUpdate);
}

/** 放到下一拍，让挂起的微任务跑完 */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("ChatSession.open：三步里的补读与那一格 `state`", () => {
  it("起手那两份补读读不到就抛：打不开的镜像不该假装打得开", async () => {
    const noForms = fakeHost({
      reply: (procedure) => (procedure === "form.list" ? new Error("form.list 没成") : undefined),
    });
    await expect(open(noForms)).rejects.toThrow("form.list 没成");

    const noNotices = fakeHost({
      reply: (procedure) =>
        procedure === "notice.list" ? new Error("notice.list 没成") : undefined,
    });
    await expect(open(noNotices)).rejects.toThrow("notice.list 没成");
  });

  it("打开时读回的表与通知进镜像（`form.list` / `notice.list` 各读一次，按这一段读）", async () => {
    const host = fakeHost({
      reply: (procedure) => {
        if (procedure === "form.list") return [formRow("q-1", "要交接吗？", SESSION)];
        if (procedure === "notice.list")
          return { notices: [noticeRow("n-1", SESSION, "这一段的事")] };
        return undefined;
      },
    });

    const chat = await open(host);

    expect(host.calls.filter((call) => call.procedure === "notice.list")).toEqual([
      { procedure: "notice.list", verb: "query", params: { sessionId: SESSION } },
    ]);
    expect(chat.forms.map((form) => form.id)).toEqual(["q-1"]);
    expect(chat.notices.map((notice) => notice.message)).toEqual(["这一段的事"]);
  });

  it("`state` 只认 `state_update` 那一片（三档都在流上）：行上那一格不参与折", async () => {
    const host = fakeHost();
    const chat = await open(host);

    // 行上那一格说 `working`（宿主那一侧只有整行真变了才重发它）：这一层不拿它当「此刻在不在跑」
    host.emit(SESSION, {
      sessionUpdate: "_session",
      session: sessionRow(SESSION, { state: "working" }),
    });
    expect(chat.state).toBe("idle");

    host.emit(SESSION, { sessionUpdate: "state_update", state: "running" });
    expect(chat.state).toBe("working");

    // `pending`（有活压着没跑）那一档宿主也从同一条流上发（`agents@d234862b` 起）：听那一片，不自己折
    host.emit(SESSION, { sessionUpdate: "state_update", state: "pending" });
    expect(chat.state).toBe("pending");

    host.emit(SESSION, { sessionUpdate: "state_update", state: "idle" });
    expect(chat.state).toBe("idle");
    chat.dispose();
  });
});

describe("ChatSession：流上的片进镜像逐格", () => {
  it("`_paused` 按 `side` 各换自己那一格（两道闸互不相干）", async () => {
    const host = fakeHost();
    const chat = await open(host);

    host.emit(SESSION, { sessionUpdate: "_paused", side: "output", paused: true });
    expect(chat.outputPaused).toBe(true);
    expect(chat.inputPaused).toBe(false);

    host.emit(SESSION, { sessionUpdate: "_paused", side: "input", paused: true });
    expect(chat.inputPaused).toBe(true);
    expect(chat.outputPaused).toBe(true);

    host.emit(SESSION, { sessionUpdate: "_paused", side: "output", paused: false });
    expect(chat.inputPaused).toBe(true);
    expect(chat.outputPaused).toBe(false);
    chat.dispose();
  });

  it("`_session` 整行换（alive 跟着它走），`_handoff` 只改交接那一格", async () => {
    const host = fakeHost();
    const chat = await open(host);
    expect(chat.alive).toBe(true);

    host.emit(SESSION, {
      sessionUpdate: "_session",
      session: sessionRow(SESSION, {
        alive: false,
        state: undefined,
        queued: 0,
        inputPaused: undefined,
        outputPaused: undefined,
      }),
    });
    expect(chat.alive).toBe(false);
    // 没有活物时那两格没有可答的（不是「闸开着」）
    expect(chat.inputPaused).toBeNull();
    expect(chat.outputPaused).toBeNull();

    host.emit(SESSION, { sessionUpdate: "_handoff", handingOff: true });
    expect(chat.handingOff).toBe(true);
    // 「从什么时候开始」这一格是这一层记的：宿主只报布尔
    expect(typeof chat.handoffSince).toBe("number");
    host.emit(SESSION, { sessionUpdate: "_handoff", handingOff: false });
    expect(chat.handoffSince).toBeNull();
    chat.dispose();
  });

  it("流收了场：`status` 是 `unknown`、`alive` 是 false，而 `state` 是 `null`（不是「闲」）", async () => {
    const host = fakeHost();
    const chat = await open(host);
    host.emit(SESSION, { sessionUpdate: "state_update", state: "running" });
    expect(chat.state).toBe("working");

    host.endStream(SESSION, "lost", new Error("路了"));
    await flush();

    // 流上那一格说的是「这条路上看不到它了」，不是第三种运行态
    expect(chat.status).toEqual({ state: "unknown" });
    expect(chat.alive).toBe(false);
    expect(chat.snapshot.end).toMatchObject({ kind: "lost" });
    // 三档那一格因此没有可答的：把它画成「闲」，界面上就是一个叫「闲」的灯
    expect(chat.state).toBeNull();
    chat.dispose();
  });

  it("松过手（`dispose`）之后不再往 `onUpdate` 上送", async () => {
    const host = fakeHost();
    const snapshots: SessionMirrorSnapshot[] = [];
    const chat = await open(host, (snapshot) => void snapshots.push(snapshot));
    chat.dispose();
    const before = snapshots.length;

    host.emit(SESSION, { sessionUpdate: "state_update", state: "running" });
    await flush();

    expect(snapshots).toHaveLength(before);
    expect(chat.state).toBe("idle");
  });
});

describe("ChatSession.send：投一句话", () => {
  it("打成 `session.push`，入参只有 `sessionId` 与 `content`（`messageId` 归宿主造）", async () => {
    const host = fakeHost();
    const chat = await open(host);

    const receipt = await chat.send("你好");

    const push = host.calls.filter((call) => call.procedure === "session.push").at(-1);
    // 旧版那一次投递还带 `workspaceId` / `agentId` / 客户端自己造的 `messageId`：三格都没有了
    expect(push?.params).toEqual({ sessionId: SESSION, content: "你好" });
    expect(receipt.sessionId).toBe(SESSION);
    expect(receipt.messageId).toBe(`${SESSION}-u-new`);
    expect(receipt.warnings).toEqual([]);
    chat.dispose();
  });

  it("`assetIds` 那一格：文字在前、素材在后，而且一张都不重传", async () => {
    const host = fakeHost();
    const chat = await open(host);

    await chat.send("看这两张", { assetIds: ["a-1", "a-2"] });

    const push = host.calls.filter((call) => call.procedure === "session.push").at(-1);
    // 正文里那一格是内核的 `{ type: "image", assetId }`（旧那一个本地键 `__asset_id` 已经没有了）
    expect((push?.params as { content: unknown }).content).toEqual([
      { type: "text", text: "看这两张" },
      { type: "image", assetId: "a-1" },
      { type: "image", assetId: "a-2" },
    ]);
    // id 就是那一次上传的凭证：再传一遍既浪费也不是同一份
    expect(host.procedures()).not.toContain("asset.upload");
    chat.dispose();
  });

  it("宿主拒了：`ClientError` 原样抛上去（旧版把它折成一条通知，调用方以为发出去了）", async () => {
    const host = fakeHost({
      reply: (procedure) =>
        procedure === "session.push" ? new Error("还有一张表单没答（form_pending）") : undefined,
    });
    const chat = await open(host);

    await expect(chat.send("你好")).rejects.toThrow("form_pending");
    // 没投出去就是没投出去：镜像里一条都没有
    expect(chat.messages).toEqual([]);
    chat.dispose();
  });
});

describe("ChatSession.waitForReply：等这一句有了下文", () => {
  it("还在写就不算完：忙闲回 `idle` 之后才返回", async () => {
    const host = fakeHost();
    const chat = await open(host);

    await chat.send("你好");
    let done = false;
    const waiting = chat.waitForReply().then(() => {
      done = true;
    });

    // 这一句写进 messages、回话那条开始写、忙闲翻成 `running`：还没完
    host.emit(SESSION, { sessionUpdate: "user_message", message: userMessage("u-new", "你好") });
    host.emit(SESSION, {
      sessionUpdate: "agent_message",
      message: assistantMessage("a-1", { status: AgentNS.MessageStatus.Writing }),
    });
    host.emit(SESSION, { sessionUpdate: "state_update", state: "running" });
    await flush();
    expect(done).toBe(false);

    // 写完 + 闲下来：完
    host.emit(SESSION, {
      sessionUpdate: "agent_message",
      message: assistantMessage("a-1", { status: AgentNS.MessageStatus.Completed }),
    });
    host.emit(SESSION, { sessionUpdate: "state_update", state: "idle" });
    await waiting;

    expect(done).toBe(true);
    chat.dispose();
  });

  it("没发过：当场返回（不把人挂死）", async () => {
    const host = fakeHost();
    const chat = await open(host);

    await expect(chat.waitForReply()).resolves.toBeUndefined();
    chat.dispose();
  });
});

describe("ChatSession：用量那一格", () => {
  it("`totalTokens` 含委派那一栏；已经写进 `subAgentUsage` 的同一份委派不再算一遍", async () => {
    const host = fakeHost();
    const chat = await open(host);

    host.emit(SESSION, {
      sessionUpdate: "agent_message",
      message: assistantMessage("a-1", { usage: usage(4) }),
    });
    host.emit(SESSION, {
      sessionUpdate: "_subagent",
      toolCallId: "tool-1",
      message: assistantMessage("s-1", { usage: usage(6) }),
      done: true,
    });
    // 30 = 主线那条的 14 + 那一栏那条的 16（各自都含 10 个 prompt）
    expect(chat.totalTokens).toBe(30);

    // 同一次委派已经记在主那条工具消息的 `subAgentUsage` 上：那一栏就不再另加一遍
    host.emit(SESSION, {
      sessionUpdate: "agent_message",
      message: {
        id: "t-1",
        createdAt: 1,
        role: AgentNS.Role.Tool,
        tool_call_id: "tool-1",
        content: "ok",
        status: AgentNS.MessageStatus.Completed,
        subAgentUsage: usage(6),
      },
    });
    // 主线那一份现在是 14 + 16 = 30，那一栏被认过之后跳过 —— 仍是多少就是多少，不重复加
    expect(chat.totalTokens).toBe(sumUsage(chat.messages).total_tokens);
    expect(chat.totalTokens).toBe(addUsage(usage(4), usage(6)).total_tokens);
    chat.dispose();
  });
});

describe("ChatSession.inbox：排队区那一条的预览", () => {
  it("长正文截到 120 字加省略号；段数组里图写 `[图片]`、别的写 `[文件]`；来源缺的是用户本人", async () => {
    const host = fakeHost();
    const chat = await open(host);
    const long = "字".repeat(200);

    host.emit(SESSION, {
      sessionUpdate: "_inbox",
      entries: [
        { messageId: "u-1", createdAt: 5, priority: "high", content: long },
        {
          messageId: "u-2",
          createdAt: 6,
          priority: "low",
          content: [
            { type: "text", text: "看这个" },
            // 线上图片段只有 `{ type: "image", assetId }` 这一种形状（`image_url` 那一支已删）
            { type: "image", assetId: "a-1" },
            { type: "file", file_id: "f-1" },
          ],
        },
      ],
    });

    const [first, second] = chat.inbox;
    expect(first?.preview).toBe(`${"字".repeat(120)}…`);
    // 来源那一格线上缺的时候折成「用户本人说的」（旧版折成 `{ kind: "system" }`，那是错的）
    expect(first?.source).toEqual({ kind: "user" });
    expect(second?.preview).toBe("看这个 [图片] [文件]");
    expect(chat.inboxPending).toBe(2);
    chat.dispose();
  });
});

describe("ChatSession：动作各自落到哪一条过程上", () => {
  it("撤回：回填正文里那几份素材按原顺序拆出来（同一张两次就是两次）", async () => {
    const host = fakeHost({
      reply: (procedure) =>
        procedure === "session.rewind"
          ? {
              content: [
                { type: "text", text: "看这两张" },
                { type: "image", assetId: "a-1" },
                { type: "image", assetId: "a-2" },
                { type: "image", assetId: "a-1" },
              ],
              removed: 3,
            }
          : undefined,
    });
    const chat = await open(host);

    const restored = await chat.rewind("u-2");

    expect(restored.assetIds).toEqual(["a-1", "a-2", "a-1"]);
    expect(restored.removed).toBe(3);
    expect(host.calls.filter((call) => call.procedure === "session.rewind")).toEqual([
      {
        procedure: "session.rewind",
        verb: "mutate",
        params: { sessionId: SESSION, messageId: "u-2" },
      },
    ]);
    chat.dispose();
  });

  it("答一张表：`form.answer` 的两格，答完那张表就从镜像里摘掉", async () => {
    const host = fakeHost({
      reply: (procedure) => {
        if (procedure === "form.list") return [formRow("q-1", "要交接吗？", SESSION)];
        if (procedure === "form.answer") return formRow("q-1", "要交接吗？", SESSION);
        return undefined;
      },
    });
    const chat = await open(host);
    expect(chat.forms.map((form) => form.id)).toEqual(["q-1"]);

    await chat.answerForm("q-1", { action: "accept", content: { mode: "self" } });

    expect(host.calls.filter((call) => call.procedure === "form.answer")).toEqual([
      {
        procedure: "form.answer",
        verb: "mutate",
        params: { formId: "q-1", answer: { action: "accept", content: { mode: "self" } } },
      },
    ]);
    // 面板不该在等 `_form` 那一片的时候还画着一张已经答过的表（按下去就是 form-missing）
    expect(chat.forms).toEqual([]);
    chat.dispose();
  });

  it("文件清单：没给 query 就不发那一格；那一行没了就抛，一条过程都不发", async () => {
    const host = fakeHost({
      reply: (procedure) =>
        procedure === "workspace.files"
          ? { state: "ready", files: ["src/tui/chat.tsx"] }
          : undefined,
    });
    const chat = await open(host);

    const listed = await chat.listWorkspaceFiles();
    expect(listed).toEqual({
      state: "ready",
      entries: [{ path: "src/tui/chat.tsx", name: "chat.tsx", kind: "file" }],
    });
    expect(
      host.calls.filter((call) => call.procedure === "workspace.files").at(-1)?.params,
    ).toEqual({ workspaceId: WORKSPACE });

    await chat.listWorkspaceFiles("tui");
    expect(
      host.calls.filter((call) => call.procedure === "workspace.files").at(-1)?.params,
    ).toEqual({ workspaceId: WORKSPACE, query: "tui" });

    // 这一行没了（别处删掉了这一段）：没有项目可读 —— 那不是一次「读不到」，是一次说不清的调用
    host.emit(SESSION, { sessionUpdate: "_session", session: null });
    const before = host.calls.length;
    await expect(chat.listWorkspaceFiles()).rejects.toMatchObject({ code: "session-missing" });
    expect(host.calls).toHaveLength(before);
    chat.dispose();
  });

  it("那几格「不给就不发」与「给了 `null` 照发」：`handoffStart()` / `pin()` / `setModel`", async () => {
    const host = fakeHost({
      reply: (procedure) => {
        if (procedure === "handoff.start") return { sessionId: SESSION };
        if (procedure === "session.pin" || procedure === "session.setModel") {
          return { session: sessionRow(SESSION) };
        }
        return undefined;
      },
    });
    const chat = await open(host);

    await chat.handoffStart();
    // 没给 `kind` / `mode` 就不发那两格（执行者与程度都交给宿主的缺省）
    expect(host.calls.filter((call) => call.procedure === "handoff.start").at(-1)?.params).toEqual({
      sessionId: SESSION,
    });

    await chat.pin();
    // 不给 `pinned` 就是翻转（宿主那一侧的口径）：这一层不替它填一个 `false`
    expect(host.calls.filter((call) => call.procedure === "session.pin").at(-1)?.params).toEqual({
      sessionId: SESSION,
    });

    await chat.setModel({ thinkingLevel: null });
    // `null` 与 `undefined` 在这一条路上不是一回事：前者是「跟随助手定义」，要照发
    expect(
      host.calls.filter((call) => call.procedure === "session.setModel").at(-1)?.params,
    ).toEqual({
      sessionId: SESSION,
      thinkingLevel: null,
    });
    chat.dispose();
  });

  it("动作失败原样抛（`abort` / `clearInbox`）：不吞、也不变成一条通知", async () => {
    const host = fakeHost({
      reply: (procedure) => {
        if (procedure === "session.cancel") return new Error("abort 没成");
        if (procedure === "session.clearInbox") return new Error("not_found");
        return undefined;
      },
    });
    const chat = await open(host);

    // 旧版 `abort` 是一手后台的活（不 await、失败只进通知栏）：今天回执是 Promise，失败是 `ClientError`
    await expect(chat.abort()).rejects.toThrow("abort 没成");
    // 吞成 0 条就是「假装清干净了」：`/free` 要的是真话
    await expect(chat.clearInbox()).rejects.toThrow("not_found");
    chat.dispose();
  });
});
