import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathsFor } from "@ai-zen/agents-sdk";

import { AgentNS } from "@ai-zen/agents-core";

import { DEFAULT_LOCALE, setLocale } from "./i18n/index.js";
import { useTempAiZenDir } from "./test-support/temp-dir.js";
import { fakeHost, noticeRow, sessionRow } from "./test-support/fake-connection.js";
import type { FakeHost, FakeSessionRow } from "./test-support/fake-connection.js";
import { ChatSession } from "./session.js";
import { SessionRegistry } from "./sessions-registry.js";
import type { LiveSession, SessionSink } from "./sessions-registry.js";
import type { SessionMirrorSnapshot } from "./server-client/index.js";
import { recallSession, rememberSession } from "./workspace.js";

const WORKSPACE = "ws-1";

const warnings: string[] = [];
const warn = (line: string) => void warnings.push(line);

const zen = useTempAiZenDir("aiz-registry-");

beforeEach(() => {
  zen.pin();
  setLocale("zh");
  warnings.length = 0;
  rmSync(join(pathsFor(zen.dir).generationDir, "cli"), { recursive: true, force: true });
});

afterEach(() => setLocale(DEFAULT_LOCALE));

afterAll(() => zen.cleanup());

interface Screen {
  readonly sink: SessionSink;
  readonly snapshots: SessionMirrorSnapshot[];
  last(): SessionMirrorSnapshot | undefined;
}

function screen(): Screen {
  const snapshots: SessionMirrorSnapshot[] = [];
  return {
    snapshots,
    sink: (snapshot) => void snapshots.push(snapshot),
    last: () => snapshots[snapshots.length - 1],
  };
}

function hostOf(...ids: string[]): FakeHost {
  const list = ids.length === 0 ? ["sess-1", "sess-2"] : ids;
  return fakeHost({
    sessions: list.map((id) => sessionRow(id, { name: id === "sess-1" ? "第一段" : id })),
  });
}

const userMessage = (id: string, text: string): AgentNS.Message => ({
  id,
  created_at: 1,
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
  created_at: 2,
  role: AgentNS.Role.Assistant,
  content: "答案",
  status: AgentNS.MessageStatus.Writing,
  ...overrides,
});

function working(host: FakeHost, session_id: string): void {
  host.emit(session_id, {
    sessionUpdate: "user_message",
    message: userMessage(`u-${session_id}`, "干活"),
  });
  host.emit(session_id, {
    sessionUpdate: "agent_message",
    message: assistantMessage(`a-${session_id}`, { content: "", reasoning: { text: "想一想" } }),
  });
  host.emit(session_id, { sessionUpdate: "state_update", state: "working" });
}

describe("SessionRegistry：一段会话只开一次", () => {
  it("同一个 sessionId 再借一次：拿回**同一个**会话（不重开、也不丢订阅）", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    const first = await registry.enter({ session_id: "sess-1" }, screen().sink);
    const second = await registry.enter({ session_id: "sess-1" }, screen().sink);

    expect(second).toBe(first);
    expect(host.calls.filter((call) => call.procedure === "session.open")).toHaveLength(1);
    expect(host.streams()).toEqual(["sess-1"]);
    registry.disposeAll();
  });

  it("两个屏幕先后借同一段：听众换成后来的那个（旧屏的 `detach` 不会把新屏的听众摘掉）", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    const oldScreen = screen();
    const newScreen = screen();
    await registry.enter({ session_id: "sess-1" }, oldScreen.sink);
    await registry.enter({ session_id: "sess-1" }, newScreen.sink);

    registry.detach(oldScreen.sink);
    const before = newScreen.snapshots.length;
    host.emit("sess-1", { sessionUpdate: "state_update", state: "working" });

    expect(newScreen.snapshots.length).toBeGreaterThan(before);
    expect(newScreen.last()?.status).toEqual({ state: "working" });
    registry.disposeAll();
  });
});

describe("SessionRegistry：切走的那一段继续跑", () => {
  it("换到另一段之后：旧会话没被松手，还在收片、状态跟着变", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    const firstScreen = screen();
    const first = await registry.enter({ session_id: "sess-1" }, firstScreen.sink);

    await registry.enter({ session_id: "sess-2" }, screen().sink);
    registry.detach(firstScreen.sink);

    working(host, "sess-1");
    expect(first.state).toBe("working");
    expect(first.messages.map((message) => message.id)).toEqual(["u-sess-1", "a-sess-1"]);
    expect(registry.list().map((row) => row.session_id)).toEqual(["sess-1", "sess-2"]);
    expect(registry.list()[0]?.state).toBe("working");
    expect(registry.list()[0]?.phaseText).toContain("思考");
    registry.disposeAll();
  });

  it("出错透传：state_update 带 error 时清单的 errored=true，下一次正常状态更新清掉", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    await registry.enter({ session_id: "sess-1" }, screen().sink);
    expect(registry.list()[0]?.errored).toBe(false);

    host.emit("sess-1", {
      sessionUpdate: "state_update",
      state: "idle",
      stopReason: "error",
      error: { code: "upstream", message: "上游挂了" },
    });
    expect(registry.list()[0]?.errored).toBe(true);

    host.emit("sess-1", { sessionUpdate: "state_update", state: "working" });
    expect(registry.list()[0]?.errored).toBe(false);
    registry.disposeAll();
  });

  it("`/new` 的那一段：开在当前这一段那个项目里，旧那一段一个字节都不动", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    const first = await registry.enter({ session_id: "sess-1" }, screen().sink);

    const newId = await registry.newSegment();

    expect(newId).toBe("sess-new");
    const created = host.calls.filter((call) => call.procedure === "session.create").at(-1);
    expect(created?.params).toEqual({ workspace_id: WORKSPACE });
    expect(host.streams()).toContain("sess-new");
    expect(
      registry
        .list()
        .map((row) => row.session_id)
        .sort(),
    ).toEqual(["sess-1", "sess-new"]);
    expect(first.session_id).toBe("sess-1");
    expect(first.workspace_id).toBe(WORKSPACE);
    working(host, "sess-1");
    expect(registry.list()[0]?.phaseText).toContain("思考");
    registry.disposeAll();
  });

  it("`/ws` 没选过：新会话开在当前这一段那个项目里", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    await registry.enter({ session_id: "sess-1" }, screen().sink);

    await registry.newSegment();

    const created = host.calls.filter((call) => call.procedure === "session.create").at(-1);
    expect(created?.params).toEqual({ workspace_id: WORKSPACE });
    registry.disposeAll();
  });

  it("一段都没进过就 `/new`：开在界面给的那个项目里", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);

    const newId = await registry.newSegment(WORKSPACE);

    expect(newId).toBe("sess-new");
    const created = host.calls.filter((call) => call.procedure === "session.create").at(-1);
    expect(created?.params).toEqual({ workspace_id: WORKSPACE });
    registry.disposeAll();
  });

  it("连项目都不知道就 `/new`：说清楚要先进工作区（不替谁猜一个项目）", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);

    await expect(registry.newSegment()).rejects.toThrow(/工作区/);
    expect(host.procedures()).toEqual([]);
  });
});

describe("SessionRegistry：活跃会话清单", () => {
  it("每一行都是会话的**活值**：忙闲、死活、在忙什么、排队条数、几点开的", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    await registry.enter({ session_id: "sess-1" }, screen().sink);

    expect(registry.list()[0]).toEqual({
      session_id: "sess-1",
      name: "第一段",
      state: "idle",
      alive: true,
      errored: false,
      phaseText: null,
      inboxPending: 0,
      created_at: Date.parse("2026-01-01T00:00:00.000Z"),
    } satisfies LiveSession);

    working(host, "sess-1");
    host.emit("sess-1", {
      sessionUpdate: "_inbox",
      entries: [{ message_id: "u-9", created_at: 5, priority: "high", content: "压着的" }],
    });
    expect(registry.list()[0]).toMatchObject<Partial<LiveSession>>({
      state: "working",
      alive: true,
      inboxPending: 1,
    });
    expect(registry.list()[0]?.phaseText).toContain("思考");
    registry.disposeAll();
  });

  it("正文在流里、message.content 还空着：清单的阶段读 streamOf（不误报等待首字）", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    await registry.enter({ session_id: "sess-1" }, screen().sink);

    host.emit("sess-1", {
      sessionUpdate: "agent_message",
      message: assistantMessage("a-stream", { content: "" }),
    });
    host.emit("sess-1", { sessionUpdate: "state_update", state: "working" });
    host.emit("sess-1", {
      sessionUpdate: "agent_message_chunk",
      message_id: "a-stream",
      content: { type: "text", text: "正在输出" },
    });

    expect(registry.list()[0]?.phaseText).toContain("输出中");
    registry.disposeAll();
  });

  it("流收了场：`status` 清空、`alive` 是 false，`state` 是 `null`（不是「闲」）", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    const chat = await registry.enter({ session_id: "sess-1" }, screen().sink);
    host.emit("sess-1", { sessionUpdate: "state_update", state: "working" });
    expect(registry.list()[0]?.state).toBe("working");

    host.setGone(true);
    host.endStream("sess-1", "lost", new Error("路了"));

    expect(chat.status).toBeNull();
    expect(chat.alive).toBe(false);
    expect(registry.list()[0]).toMatchObject({ state: null, alive: false, phaseText: null });
    registry.disposeAll();
  });
});

describe("SessionRegistry：后台会话的通知不抢当前屏", () => {
  it("没人看那一段时落在它自己的镜像上，切过去（`enter`）那份快照里就有它", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    const background = screen();
    await registry.enter({ session_id: "sess-1" }, background.sink);
    const current = screen();
    await registry.enter({ session_id: "sess-2" }, current.sink);
    registry.detach(background.sink);
    const currentBefore = current.snapshots.length;

    host.emit("sess-1", {
      sessionUpdate: "_notice",
      notice: noticeRow("n-1", "sess-1", "会话一那边有话要说", "warning"),
    });
    expect(current.snapshots.length).toBe(currentBefore);

    const backToFirst = screen();
    await registry.enter({ session_id: "sess-1" }, backToFirst.sink);
    expect(backToFirst.snapshots[0]?.notices.map((notice) => notice.message)).toEqual([
      "会话一那边有话要说",
    ]);
    registry.disposeAll();
  });
});

describe("SessionRegistry：启动期先开会话（`open`），屏幕随后只接听众", () => {
  it("`open` 之后屏幕 `enter` 同一段：只开一次（不重开、不重订阅）", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    const primed = await registry.open({ session_id: "sess-1" });

    const front = screen();
    const entered = await registry.enter({ session_id: primed.session_id }, front.sink);

    expect(entered).toBe(primed);
    expect(host.calls.filter((call) => call.procedure === "session.open")).toHaveLength(1);
    expect(host.streams()).toEqual(["sess-1"]);
    const before = front.snapshots.length;
    host.emit("sess-1", { sessionUpdate: "state_update", state: "working" });
    expect(front.snapshots.length).toBeGreaterThan(before);
    registry.disposeAll();
  });
});

describe("SessionRegistry：进程收摊", () => {
  it("每一段各松手一次（收两遍也不会重复关）", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    await registry.enter({ session_id: "sess-1" }, screen().sink);
    await registry.enter({ session_id: "sess-2" }, screen().sink);

    registry.disposeAll();
    registry.disposeAll();

    expect(registry.list()).toEqual([]);
    expect(host.streams()).toEqual([]);
  });

  it("关掉之后那一段不再收片（订阅真的摘干净了）", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    const chat = await registry.enter({ session_id: "sess-1" }, screen().sink);

    registry.disposeAll();
    working(host, "sess-1");

    expect(chat.messages).toEqual([]);
    expect(chat.state).toBe("idle");
  });
});

describe("SessionRegistry：摘掉的那一段不再挂在登记里", () => {
  it("摘掉之后登记表里没有它，它那一条流也真的停了（片推过来一个字节都不变）", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    const first = await registry.enter({ session_id: "sess-1" }, screen().sink);
    await registry.enter({ session_id: "sess-2" }, screen().sink);

    registry.drop("sess-1");

    expect(registry.list().map((row) => row.session_id)).toEqual(["sess-2"]);
    expect(host.streams()).toEqual(["sess-2"]);
    working(host, "sess-1");
    expect(first.messages).toEqual([]);
    expect(first.state).toBe("idle");
  });

  it("摘的是唯一的一段：登记表清空，不报错，进程收摊不会重复关它", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    await registry.enter({ session_id: "sess-1" }, screen().sink);

    expect(() => registry.drop("sess-1")).not.toThrow();
    expect(registry.list()).toEqual([]);

    registry.disposeAll();
    expect(host.streams()).toEqual([]);
  });

  it("那一段本来就不在本进程的登记里（别的客户端删的）：空操作，不报错", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    await registry.enter({ session_id: "sess-1" }, screen().sink);

    expect(() => registry.drop("sess-other")).not.toThrow();
    expect(registry.list().map((row) => row.session_id)).toEqual(["sess-1"]);
    registry.disposeAll();
  });
});

describe("SessionRegistry：别处删掉的那一段", () => {
  const removed = (host: FakeHost, session_id: string) =>
    host.emit(session_id, { sessionUpdate: "_session", session: null });

  it("删的是**别的**那一段（后台）：只摘登记，不打扰这一屏", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    const background = screen();
    const current = screen();
    await registry.enter({ session_id: "sess-2" }, background.sink);
    await registry.enter({ session_id: "sess-1" }, current.sink);
    registry.detach(background.sink);
    const currentBefore = current.snapshots.length;

    removed(host, "sess-2");

    expect(registry.list().map((row) => row.session_id)).toEqual(["sess-1"]);
    expect(host.streams()).toEqual(["sess-1"]);
    expect(current.snapshots.length).toBe(currentBefore);
    registry.disposeAll();
  });

  it("删的是这一屏正看着的那一段：摘登记，交出去的最后一份快照是 `session: null`", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    const current = screen();
    await registry.enter({ session_id: "sess-1" }, current.sink);

    removed(host, "sess-1");

    expect(registry.list()).toEqual([]);
    expect(host.streams()).toEqual([]);
    expect(current.last()?.session).toBeNull();
    registry.disposeAll();
  });

  it("一次连来三条（删项目那种）：每一条都摘登记，只有看着的那一段那一屏看见「没了」", async () => {
    const host = hostOf("sess-1", "sess-2", "sess-3");
    const registry = new SessionRegistry(host.handles, warn);
    await registry.enter({ session_id: "sess-2" }, screen().sink);
    await registry.enter({ session_id: "sess-3" }, screen().sink);
    const watching = screen();
    await registry.enter({ session_id: "sess-1" }, watching.sink);

    for (const id of ["sess-1", "sess-2", "sess-3"]) removed(host, id);

    expect(registry.list()).toEqual([]);
    expect(host.streams()).toEqual([]);
    expect(watching.snapshots.filter((snapshot) => snapshot.session === null)).toHaveLength(1);
    registry.disposeAll();
  });
});

describe("SessionRegistry：接着上次那一句聊（`last-session.json`）", () => {
  it("开一段新的：这个项目那一格记下它", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.enter({ workspace_id: WORKSPACE }, screen().sink);

    expect(chat.session_id).toBe("sess-new");
    expect(await recallSession(WORKSPACE, warn)).toBe("sess-new");
    registry.disposeAll();
  });

  it("按 id 打开别的一段也会挪动「上次打开的是哪一段」（那就是用户此刻在看的）", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);

    await registry.enter({ session_id: "sess-2" }, screen().sink);

    expect(await recallSession(WORKSPACE, warn)).toBe("sess-2");
    registry.disposeAll();
  });

  it("`resume`：本项目记着的那一段优先（不建行）", async () => {
    await rememberSession(WORKSPACE, "sess-2", warn);
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.enter({ workspace_id: WORKSPACE, resume: true }, screen().sink);

    expect(chat.session_id).toBe("sess-2");
    expect(host.procedures()).not.toContain("session.create");
    registry.disposeAll();
  });

  it("记着的那一段在宿主上没了：照样开一段新的，但要报一句「没能续接」", async () => {
    await rememberSession(WORKSPACE, "sess-gone", warn);
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.enter({ workspace_id: WORKSPACE, resume: true }, screen().sink);

    expect(chat.session_id).toBe("sess-new");
    expect(host.procedures()).toContain("session.create");
    const said = warnings.join("\n");
    expect(said).toContain("无法续接上一次的会话");
    expect(said).toContain("sess-gone");
    expect(said).toContain("不在库里");
    expect(await recallSession(WORKSPACE, warn)).toBe("sess-new");
    registry.disposeAll();
  });

  it("`remember: false`：不写「上次打开的那一段」（一次性调用不该挪续接位置）", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);

    await registry.enter({ session_id: "sess-2", remember: false }, screen().sink);

    expect(await recallSession(WORKSPACE, warn)).toBeNull();
    registry.disposeAll();
  });

  it("没进入项目就开新会话：直接说清楚（不拿本机 cwd 去猜）", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);

    await expect(registry.enter({}, screen().sink)).rejects.toThrow(/工作区/);
    expect(host.procedures()).toEqual([]);
  });

  it("记忆读坏了不是「没记过」：报一句、按没记过开一段新的（坏记忆不许把启动卡住）", async () => {
    mkdirSync(join(pathsFor(zen.dir).generationDir, "cli"), { recursive: true });
    writeFileSync(
      join(pathsFor(zen.dir).generationDir, "cli", "last-session.json"),
      "{ 坏了",
      "utf-8",
    );
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.enter({ workspace_id: WORKSPACE, resume: true }, screen().sink);

    expect(chat.session_id).toBe("sess-new");
    expect(warnings.join("\n")).toContain("last-session.json");
    registry.disposeAll();
  });

  it("记忆里另一个项目那一格，这一次开完新的之后原样留着", async () => {
    await rememberSession("ws-other", "sess-keep", warn);
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);

    await registry.enter({ workspace_id: WORKSPACE }, screen().sink);

    expect(await recallSession("ws-other", warn)).toBe("sess-keep");
    expect(await recallSession(WORKSPACE, warn)).toBe("sess-new");
    registry.disposeAll();
  });
});

describe("SessionRegistry：续接优先人类建的那一段（`lineage`）", () => {
  const hostWith = (
    sessions: readonly FakeSessionRow[],
    reply?: (procedure: string, params: unknown) => unknown,
  ): FakeHost =>
    fakeHost({
      sessions,
      ...(reply === undefined ? {} : { reply }),
    });

  it("记着的那一段是子会话：开的是它的根（人类那一段），不建新行；记忆随后指着根", async () => {
    await rememberSession(WORKSPACE, "sess-child", warn);
    const host = hostWith([
      sessionRow("sess-root", { name: "人类建的那段" }),
      sessionRow("sess-child", { name: "子会话", lineage: "sess-root" }),
    ]);
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.enter({ workspace_id: WORKSPACE, resume: true }, screen().sink);

    expect(chat.session_id).toBe("sess-root");
    expect(host.procedures()).not.toContain("session.create");
    expect(host.calls.find((call) => call.procedure === "session.list")?.params).toEqual({
      workspace_id: WORKSPACE,
    });
    expect(await recallSession(WORKSPACE, warn)).toBe("sess-root");
    expect(warnings).toEqual([]);
    registry.disposeAll();
  });

  it("两层以上血缘（孙 → 子 → 根）：一路走到根", async () => {
    await rememberSession(WORKSPACE, "sess-grand", warn);
    const host = hostWith([
      sessionRow("sess-root"),
      sessionRow("sess-child", { lineage: "sess-root" }),
      sessionRow("sess-grand", { lineage: "sess-child" }),
    ]);
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.enter({ workspace_id: WORKSPACE, resume: true }, screen().sink);

    expect(chat.session_id).toBe("sess-root");
    expect(host.procedures()).not.toContain("session.create");
    expect(await recallSession(WORKSPACE, warn)).toBe("sess-root");
    registry.disposeAll();
  });

  it("记得的是子会话而根不在列表里（被删了）：开列表里第一个人类会话，不是子会话", async () => {
    await rememberSession(WORKSPACE, "sess-child", warn);
    const host = hostWith([
      sessionRow("sess-child", { lineage: "sess-root" }),
      sessionRow("sess-other", { name: "另一个人建的" }),
      sessionRow("sess-sib", { lineage: "sess-other" }),
    ]);
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.enter({ workspace_id: WORKSPACE, resume: true }, screen().sink);

    expect(chat.session_id).toBe("sess-other");
    expect(host.procedures()).not.toContain("session.create");
    expect(await recallSession(WORKSPACE, warn)).toBe("sess-other");
    registry.disposeAll();
  });

  it("列表里一个人类会话都没有（全是子会话、根也不在）：照旧开一段新的", async () => {
    await rememberSession(WORKSPACE, "sess-child", warn);
    const host = hostWith([
      sessionRow("sess-child", { lineage: "sess-root" }),
      sessionRow("sess-child-2", { lineage: "sess-root" }),
    ]);
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.enter({ workspace_id: WORKSPACE, resume: true }, screen().sink);

    expect(chat.session_id).toBe("sess-new");
    expect(host.procedures()).toContain("session.create");
    registry.disposeAll();
  });

  it("`lineage` 成环（A 的子是 B、B 的子是 A）：不死循环，落到第一个人类会话", async () => {
    await rememberSession(WORKSPACE, "sess-a", warn);
    const host = hostWith([
      sessionRow("sess-a", { lineage: "sess-b" }),
      sessionRow("sess-b", { lineage: "sess-a" }),
      sessionRow("sess-human", { name: "人类建的那段" }),
    ]);
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.enter({ workspace_id: WORKSPACE, resume: true }, screen().sink);

    expect(chat.session_id).toBe("sess-human");
    expect(host.procedures()).not.toContain("session.create");
    registry.disposeAll();
  });

  it("`lineage` 成环而列表里没有人类会话：同样不死循环，照旧开一段新的", async () => {
    await rememberSession(WORKSPACE, "sess-a", warn);
    const host = hostWith([
      sessionRow("sess-a", { lineage: "sess-b" }),
      sessionRow("sess-b", { lineage: "sess-a" }),
    ]);
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.enter({ workspace_id: WORKSPACE, resume: true }, screen().sink);

    expect(chat.session_id).toBe("sess-new");
    expect(host.procedures()).toContain("session.create");
    registry.disposeAll();
  });

  it("记着的那一段不在这一份列表里（被删了）：照旧按原路试它，打不开就 warn + 新开", async () => {
    await rememberSession(WORKSPACE, "sess-gone", warn);
    const host = hostWith([sessionRow("sess-1"), sessionRow("sess-2")]);
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.enter({ workspace_id: WORKSPACE, resume: true }, screen().sink);

    expect(chat.session_id).toBe("sess-new");
    expect(host.procedures()).toContain("session.create");
    expect(warnings.join("\n")).toContain("无法续接上一次的会话");
    registry.disposeAll();
  });

  it("`session.list` 那一次问话抛了：不拦启动，照旧按记着的那一段试开", async () => {
    await rememberSession(WORKSPACE, "sess-2", warn);
    const host = hostWith(
      [sessionRow("sess-1"), sessionRow("sess-2", { lineage: "sess-1" })],
      (procedure) =>
        procedure === "session.list" ? new Error("宿主没答 session.list") : undefined,
    );
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.enter({ workspace_id: WORKSPACE, resume: true }, screen().sink);

    expect(chat.session_id).toBe("sess-2");
    expect(host.procedures()).not.toContain("session.create");
    expect(warnings.join("\n")).toContain("无法获取该工作区的会话列表");
    registry.disposeAll();
  });

  it("`session.list` 抛了且记着的那一段也打不开：还是原来的 warn + 新开一段", async () => {
    await rememberSession(WORKSPACE, "sess-gone", warn);
    const host = hostWith([sessionRow("sess-1")], (procedure) =>
      procedure === "session.list" ? new Error("宿主没答 session.list") : undefined,
    );
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.enter({ workspace_id: WORKSPACE, resume: true }, screen().sink);

    expect(chat.session_id).toBe("sess-new");
    expect(host.procedures()).toContain("session.create");
    const said = warnings.join("\n");
    expect(said).toContain("无法获取该工作区的会话列表");
    expect(said).toContain("无法续接上一次的会话");
    registry.disposeAll();
  });

  it("本机没记过哪一段：不问问话 list，照旧开一段新的", async () => {
    const host = hostWith([sessionRow("sess-1")]);
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.enter({ workspace_id: WORKSPACE, resume: true }, screen().sink);

    expect(chat.session_id).toBe("sess-new");
    expect(host.procedures()).not.toContain("session.list");
    expect(host.procedures()).toContain("session.create");
    registry.disposeAll();
  });
});

describe("SessionRegistry：`open` 那一手也是借一段", () => {
  it("`open` 拿回来的就是 `ChatSession`（`snapshot` 上那一格读得到）", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.open({ session_id: "sess-1" });

    expect(chat).toBeInstanceOf(ChatSession);
    expect(chat.snapshot.session?.id).toBe("sess-1");
    working(host, "sess-1");
    expect(chat.state).toBe("working");
    registry.disposeAll();
  });
});

describe("SessionRegistry：值守跟着当前会话走", () => {
  it("进入置为值守、切走撤销、关闭或整批收摊也撤销", async () => {
    const host = hostOf("sess-1", "sess-2");
    const registry = new SessionRegistry(host.handles, warn);
    const attendCalls = () =>
      host.calls.filter((call) => call.procedure === "session.attend").map((call) => call.params);

    await registry.enter({ session_id: "sess-1" }, screen().sink);
    await registry.enter({ session_id: "sess-2" }, screen().sink);
    expect(attendCalls()).toEqual([
      { session_id: "sess-1", attended: true },
      { session_id: "sess-1", attended: false },
      { session_id: "sess-2", attended: true },
    ]);

    registry.drop("sess-2");
    expect(attendCalls().at(-1)).toEqual({ session_id: "sess-2", attended: false });

    await registry.enter({ session_id: "sess-1" }, screen().sink);
    expect(attendCalls().at(-1)).toEqual({ session_id: "sess-1", attended: true });
    const sent = attendCalls().length;
    registry.disposeAll();
    expect(attendCalls()).toHaveLength(sent);
  });
});
