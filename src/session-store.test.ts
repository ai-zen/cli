import { describe, expect, it } from "vitest";

import { AgentNS } from "@ai-zen/agents-core";

import { ChatSession } from "./session.js";
import type { SessionMirrorSnapshot } from "./server-client/index.js";
import { until } from "./test-support/clock.js";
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

async function open(
  host: FakeHost,
  onUpdate: (snapshot: SessionMirrorSnapshot) => void = () => {},
  sessionId = SESSION,
): Promise<ChatSession> {
  return await ChatSession.open(host.handles, sessionId, onUpdate);
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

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
        if (procedure === "form.list") return { forms: [formRow("q-1", "要交接吗？", SESSION)] };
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

    host.emit(SESSION, {
      sessionUpdate: "_session",
      session: sessionRow(SESSION, { state: "working" }),
    });
    expect(chat.state).toBe("idle");

    host.emit(SESSION, { sessionUpdate: "state_update", state: "running" });
    expect(chat.state).toBe("working");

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
    expect(chat.inputPaused).toBeNull();
    expect(chat.outputPaused).toBeNull();

    host.emit(SESSION, { sessionUpdate: "_handoff", handingOff: true });
    expect(chat.handingOff).toBe(true);
    expect(typeof chat.handoffSince).toBe("number");
    host.emit(SESSION, { sessionUpdate: "_handoff", handingOff: false });
    expect(chat.handoffSince).toBeNull();
    chat.dispose();
  });

  it("流收了场（host 已判死）：`status` 是 `unknown`、`alive` 是 false，而 `state` 是 `null`（不是「闲」）", async () => {
    const host = fakeHost();
    const chat = await open(host);
    host.emit(SESSION, { sessionUpdate: "state_update", state: "running" });
    expect(chat.state).toBe("working");

    host.setGone(true);
    host.endStream(SESSION, "lost", new Error("路了"));
    await flush();

    expect(chat.status).toEqual({ state: "unknown" });
    expect(chat.alive).toBe(false);
    expect(chat.snapshot.end).toMatchObject({ kind: "lost" });
    expect(chat.state).toBeNull();
    chat.dispose();
  });

  it("订阅短暂出错（host 未判死）：不标 lost，自动重订并把漏掉的快照补回来", async () => {
    let openMessages: readonly AgentNS.Message[] = [];
    const host = fakeHost({
      reply: (procedure) => {
        if (procedure !== "session.open") return undefined;
        return { session: sessionRow(SESSION), messages: openMessages, inbox: [] };
      },
    });
    const chat = await open(host);
    host.emit(SESSION, { sessionUpdate: "state_update", state: "running" });
    expect(chat.state).toBe("working");

    openMessages = [userMessage("u-lost", "断线时漏掉的那句")];
    host.endStream(SESSION, "lost", new Error("连接抖了一下"));
    await flush();
    expect(chat.snapshot.end).toBeNull();

    await until(
      () => host.streams().includes(SESSION) && chat.messages.some((m) => m.id === "u-lost"),
      "等不到自动重订与快照补齐",
      4_000,
    );
    expect(chat.snapshot.end).toBeNull();
    expect(chat.status?.state).not.toBe("unknown");

    host.emit(SESSION, {
      sessionUpdate: "agent_message",
      message: assistantMessage("a-after"),
    });
    await flush();
    expect(chat.messages.some((m) => m.id === "a-after")).toBe(true);
    expect(chat.snapshot.end).toBeNull();
    chat.dispose();
  });

  it("重订时会话没在跑（session-missing）：先 wake 再订上，不标 lost", async () => {
    const host = fakeHost();
    const chat = await open(host);
    host.putRow(
      sessionRow(SESSION, {
        alive: false,
        state: undefined,
        queued: 0,
        inputPaused: undefined,
        outputPaused: undefined,
      }),
    );

    host.endStream(SESSION, "lost", new Error("连接抖了一下"));

    await until(
      () =>
        host.streams().includes(SESSION) &&
        host.calls.some((call) => call.procedure === "session.wake"),
      "等不到唤醒后重订",
      4_000,
    );
    expect(chat.snapshot.end).toBeNull();
    expect(chat.alive).toBe(true);
    chat.dispose();
  });

  it("host 判死之后才收场成 lost，也不再重订", async () => {
    const host = fakeHost();
    const chat = await open(host);
    host.setGone(true);
    host.endStream(SESSION, "lost", new Error("宿主没了"));
    await flush();

    expect(chat.snapshot.end).toMatchObject({ kind: "lost" });
    await sleep(400);
    expect(
      host.calls.filter((call) => call.procedure === "session.update" && call.verb === "subscribe"),
    ).toHaveLength(1);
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
    expect((push?.params as { content: unknown }).content).toEqual([
      { type: "text", text: "看这两张" },
      { type: "image", assetId: "a-1" },
      { type: "image", assetId: "a-2" },
    ]);
    expect(host.procedures()).not.toContain("asset.upload");
    chat.dispose();
  });

  it("宿主拒了：错原样抛上去（旧版把它折成一条通知，调用方以为发出去了）", async () => {
    const host = fakeHost({
      reply: (procedure) =>
        procedure === "session.push" ? new Error("还有一张表单没答（form_pending）") : undefined,
    });
    const chat = await open(host);

    await expect(chat.send("你好")).rejects.toThrow("form_pending");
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

    host.emit(SESSION, { sessionUpdate: "user_message", message: userMessage("u-new", "你好") });
    host.emit(SESSION, {
      sessionUpdate: "agent_message",
      message: assistantMessage("a-1", { status: AgentNS.MessageStatus.Writing }),
    });
    host.emit(SESSION, { sessionUpdate: "state_update", state: "running" });
    await flush();
    expect(done).toBe(false);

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
            { type: "image", assetId: "a-1" },
            { type: "file", file_id: "f-1" },
          ],
        },
      ],
    });

    const [first, second] = chat.inbox;
    expect(first?.preview).toBe(`${"字".repeat(120)}…`);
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
        if (procedure === "form.list") return { forms: [formRow("q-1", "要交接吗？", SESSION)] };
        if (procedure === "form.answer") return { form: formRow("q-1", "要交接吗？", SESSION) };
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

    host.emit(SESSION, { sessionUpdate: "_session", session: null });
    const before = host.calls.length;
    await expect(chat.listWorkspaceFiles()).rejects.toThrow(/no longer exists/);
    expect(host.calls).toHaveLength(before);
    chat.dispose();
  });

  it("那几格「不给就不发」与「给了 `null` 照发」：`handoffStart()` / `pin()` / `setModel`", async () => {
    const host = fakeHost({
      reply: (procedure) => {
        if (procedure === "handoff.start") {
          return { session: sessionRow(SESSION, { handingOff: true }) };
        }
        if (procedure === "session.pin" || procedure === "session.setModel") {
          return { session: sessionRow(SESSION) };
        }
        return undefined;
      },
    });
    const chat = await open(host);

    await chat.handoffStart();
    expect(host.calls.filter((call) => call.procedure === "handoff.start").at(-1)?.params).toEqual({
      sessionId: SESSION,
    });

    await chat.pin();
    expect(host.calls.filter((call) => call.procedure === "session.pin").at(-1)?.params).toEqual({
      sessionId: SESSION,
    });

    await chat.setModel({ thinkingLevel: null });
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

    await expect(chat.abort()).rejects.toThrow("abort 没成");
    await expect(chat.clearInbox()).rejects.toThrow("not_found");
    chat.dispose();
  });
});
