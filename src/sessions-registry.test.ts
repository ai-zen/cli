/**
 * 会话登记表用例：一段会话归进程所有，屏幕只是借它来看。
 *
 * 这一层要钉的是「订阅还在不在、登记摘没摘」：切走之后旧那一段还在不在收片、进程收摊时每一段有没有被
 * 松手、别处删掉一段之后登记表里还留不留着它。这些行为都长在会话那一层的订阅上，拿假会话去测等于把
 * 被验证的那一半换成桩 —— 所以这里用的是真会话（`ChatSession`）+ 一台假宿主：真会话、真镜像、
 * 真的一条 `session.update` 流，只有「宿主说了什么」是直接写进去的。
 *
 * 两处与旧版不一样，都是这一版的形状变了：
 *   1. 没有全局事件流：`session.removed` 那一路今天落在这一段的流最后一片 `_session { session: null }`
 *      上，所以「别处删了它」那几条按片造（没有 `expectOwnRemoval`）；
 *   2. 表单不在这一层作答（旧版每条会话持一个 `onForm` 槽位）：表在镜像里（`chat.forms`），答走
 *      `chat.answerForm`，所以「作答那一手按会话各持一个」那几条作废。
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathsFor } from "@ai-zen/agents-sdk/host";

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

/** 这一层报出去的话（记忆那一趟的出口 —— 从构造参数上递） */
const warnings: string[] = [];
const warn = (line: string) => void warnings.push(line);

const zen = useTempAiZenDir("aiz-registry-");

beforeEach(() => {
  zen.pin();
  // 这一组断言的是中文文案（`phaseLine` 出来的那一句），显式锁语言
  setLocale("zh");
  warnings.length = 0;
  // 会话记忆是落盘的（`last-session.json`）：每条用例从「本机没记过」开始
  rmSync(pathsFor(zen.dir).cliDir, { recursive: true, force: true });
});

afterEach(() => setLocale(DEFAULT_LOCALE));

afterAll(() => zen.cleanup());

/** 一屏：收到过哪几份快照（判「这一屏看见没有」就看它） */
interface Screen {
  readonly sink: SessionSink;
  readonly snapshots: SessionMirrorSnapshot[];
  /** 最后一份快照 */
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

/** 一台有两段会话的假宿主（`sess-1` 与 `sess-2`，同一项目） */
function hostOf(...ids: string[]): FakeHost {
  const list = ids.length === 0 ? ["sess-1", "sess-2"] : ids;
  return fakeHost({
    sessions: list.map((id) => sessionRow(id, { name: id === "sess-1" ? "第一段" : id })),
  });
}

/** 那条用户消息 */
const userMessage = (id: string, text: string): AgentNS.Message => ({
  id,
  createdAt: 1,
  role: AgentNS.Role.User,
  content: text,
  status: AgentNS.MessageStatus.Completed,
  source: { kind: "user" },
});

/** 那条助手消息（缺省「正在写」） */
const assistantMessage = (
  id: string,
  overrides: Partial<AgentNS.Message> = {},
): AgentNS.Message => ({
  id,
  createdAt: 2,
  role: AgentNS.Role.Assistant,
  content: "答案",
  status: AgentNS.MessageStatus.Writing,
  ...overrides,
});

/** 「这一批在动」的三片：一条用户消息、一条只有推理还没正文的回话、忙闲翻成 `running` */
function working(host: FakeHost, sessionId: string): void {
  host.emit(sessionId, {
    sessionUpdate: "user_message",
    message: userMessage(`u-${sessionId}`, "干活"),
  });
  // 正文那一格还空着、推理已经有字：`phaseLine` 于是说「思考」而不是「输出」
  host.emit(sessionId, {
    sessionUpdate: "agent_message",
    message: assistantMessage(`a-${sessionId}`, { content: "", reasoning: { text: "想一想" } }),
  });
  host.emit(sessionId, { sessionUpdate: "state_update", state: "running" });
}

describe("SessionRegistry：一段会话只开一次", () => {
  it("同一个 sessionId 再借一次：拿回**同一个**会话（不重开、也不丢订阅）", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    const first = await registry.enter({ sessionId: "sess-1" }, screen().sink);
    const second = await registry.enter({ sessionId: "sess-1" }, screen().sink);

    expect(second).toBe(first);
    // 只开过一次：`session.open` 一次、流一条（第二回直接取现成的）
    expect(host.calls.filter((call) => call.procedure === "session.open")).toHaveLength(1);
    expect(host.streams()).toEqual(["sess-1"]);
    registry.disposeAll();
  });

  it("两个屏幕先后借同一段：听众换成后来的那个（旧屏的 `detach` 不会把新屏的听众摘掉）", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    const oldScreen = screen();
    const newScreen = screen();
    await registry.enter({ sessionId: "sess-1" }, oldScreen.sink);
    await registry.enter({ sessionId: "sess-1" }, newScreen.sink);

    // 重挂载的时序：新屏的 `enter` 先写进听众，旧屏的 cleanup 后跑
    registry.detach(oldScreen.sink);
    const before = newScreen.snapshots.length;
    host.emit("sess-1", { sessionUpdate: "state_update", state: "running" });

    expect(newScreen.snapshots.length).toBeGreaterThan(before);
    expect(newScreen.last()?.status).toEqual({ state: "running" });
    registry.disposeAll();
  });
});

describe("SessionRegistry：切走的那一段继续跑", () => {
  it("换到另一段之后：旧会话没被松手，还在收片、状态跟着变", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    const firstScreen = screen();
    const first = await registry.enter({ sessionId: "sess-1" }, firstScreen.sink);

    // 第二段（`/load` 选中别的、或 `/new` 开出来的）
    await registry.enter({ sessionId: "sess-2" }, screen().sink);
    registry.detach(firstScreen.sink);

    // 旧那一段还在动：宿主推三片，它的读数当场变（订阅还在）
    working(host, "sess-1");
    expect(first.state).toBe("working");
    expect(first.messages.map((message) => message.id)).toEqual(["u-sess-1", "a-sess-1"]);
    // 而且登记表看得见它 —— 屏幕上没人看，不代表它不在
    expect(registry.list().map((row) => row.sessionId)).toEqual(["sess-1", "sess-2"]);
    expect(registry.list()[0]?.state).toBe("working");
    // 「在忙什么」是读的时候从忙闲 + 消息现推的
    expect(registry.list()[0]?.phaseText).toContain("思考");
    registry.disposeAll();
  });

  it("`/new` 的那一段：用当前这一段那个项目开，旧那一段一个字节都不动", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    const first = await registry.enter({ sessionId: "sess-1" }, screen().sink);
    // `/ws` 刚选过别的项目：下一个新会话落在它里面，而这一段会话不动
    registry.selectWorkspace("ws-other");

    const newId = await registry.newSegment();

    expect(newId).toBe("sess-new");
    // 建行只有 `session.create` 这一条路，项目认 `/ws` 选过的那个；助手由宿主定（不指名）
    const created = host.calls.filter((call) => call.procedure === "session.create").at(-1);
    expect(created?.params).toEqual({ workspaceId: "ws-other" });
    // 建出来的那一段当场就开出来了（流挂上、`/sessions` 与切回去都有它）
    expect(host.streams()).toContain("sess-new");
    // 新的那一段立刻在登记表里，旧那一段：会话没换、订阅还在、也没被松手
    expect(
      registry
        .list()
        .map((row) => row.sessionId)
        .sort(),
    ).toEqual(["sess-1", "sess-new"]);
    expect(first.sessionId).toBe("sess-1");
    expect(first.workspaceId).toBe(WORKSPACE);
    working(host, "sess-1");
    expect(registry.list()[0]?.phaseText).toContain("思考");
    registry.disposeAll();
  });

  it("`/ws` 没选过：新会话开在当前这一段那个项目里", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    await registry.enter({ sessionId: "sess-1" }, screen().sink);

    await registry.newSegment();

    const created = host.calls.filter((call) => call.procedure === "session.create").at(-1);
    expect(created?.params).toEqual({ workspaceId: WORKSPACE });
    registry.disposeAll();
  });

  it("一段都没进过就 `/new`：直接说清楚（不替谁猜一个项目）", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);

    await expect(registry.newSegment()).rejects.toThrow(/当前没有会话/);
    expect(host.procedures()).toEqual([]);
  });
});

describe("SessionRegistry：活跃会话清单", () => {
  it("每一行都是会话的**活值**：忙闲、死活、在忙什么、排队条数、几点开的", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    await registry.enter({ sessionId: "sess-1" }, screen().sink);

    expect(registry.list()[0]).toEqual({
      sessionId: "sess-1",
      name: "第一段",
      state: "idle",
      alive: true,
      phaseText: null,
      // 派生值：会话那边 `inboxPending` = `inbox.length`
      inboxPending: 0,
      // 这一段的起点：会话行上那一格（毫秒，与这一面其余时刻同一个刻度）
      createdAt: Date.parse("2026-01-01T00:00:00.000Z"),
    } satisfies LiveSession);

    working(host, "sess-1");
    host.emit("sess-1", {
      sessionUpdate: "_inbox",
      entries: [{ messageId: "u-9", createdAt: 5, priority: "high", content: "压着的" }],
    });
    expect(registry.list()[0]).toMatchObject<Partial<LiveSession>>({
      state: "working",
      alive: true,
      inboxPending: 1,
    });
    expect(registry.list()[0]?.phaseText).toContain("思考");
    registry.disposeAll();
  });

  it("流收了场（`unknown`）：`state` 是 `null`，不是「闲」", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    const chat = await registry.enter({ sessionId: "sess-1" }, screen().sink);
    // 先让它跑起来，再把那一条路打断：断线之后「此刻正在发生」不再能读成事实
    host.emit("sess-1", { sessionUpdate: "state_update", state: "running" });
    expect(registry.list()[0]?.state).toBe("working");

    host.endStream("sess-1", "lost", new Error("路了"));

    // 镜下那一格是 `unknown`（`ChatSession.status`），而这一面不把它当运行态
    expect(chat.status).toEqual({ state: "unknown" });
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
    await registry.enter({ sessionId: "sess-1" }, background.sink);
    const current = screen();
    await registry.enter({ sessionId: "sess-2" }, current.sink);
    // sess-1 变成后台：屏幕已经走了
    registry.detach(background.sink);
    const currentBefore = current.snapshots.length;

    host.emit("sess-1", {
      sessionUpdate: "_notice",
      notice: noticeRow("n-1", "sess-1", "会话一那边有话要说", "warning"),
    });
    // 后台那一段的句子不往当前屏（sess-2）上冒
    expect(current.snapshots.length).toBe(currentBefore);

    const backToFirst = screen();
    await registry.enter({ sessionId: "sess-1" }, backToFirst.sink);
    // 挂上来那一份快照里就有它（通知攒在镜像里，屏不必自己去读一遍）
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
    const primed = await registry.open({ sessionId: "sess-1" });

    const front = screen();
    const entered = await registry.enter({ sessionId: primed.sessionId }, front.sink);

    expect(entered).toBe(primed);
    // 开一次：`session.open` 一次、流一条（两次开会话就是两条流）
    expect(host.calls.filter((call) => call.procedure === "session.open")).toHaveLength(1);
    expect(host.streams()).toEqual(["sess-1"]);
    // 听众真的接上了：片到它那儿
    const before = front.snapshots.length;
    host.emit("sess-1", { sessionUpdate: "state_update", state: "running" });
    expect(front.snapshots.length).toBeGreaterThan(before);
    registry.disposeAll();
  });
});

describe("SessionRegistry：进程收摊", () => {
  it("每一段各松手一次（收两遍也不会重复关）", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    await registry.enter({ sessionId: "sess-1" }, screen().sink);
    await registry.enter({ sessionId: "sess-2" }, screen().sink);

    registry.disposeAll();
    registry.disposeAll();

    // 关过之后清单就空了：收摊之后再 `enter` 是新的一段，不会拿到已经关掉的旧对象
    expect(registry.list()).toEqual([]);
    // 两条流都停了（松手是幂等的，第二遍没有事做）
    expect(host.streams()).toEqual([]);
  });

  it("关掉之后那一段不再收片（订阅真的摘干净了）", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    const chat = await registry.enter({ sessionId: "sess-1" }, screen().sink);

    registry.disposeAll();
    working(host, "sess-1");

    // 一条都没进来：三片都落在一条已经停了的流上
    expect(chat.messages).toEqual([]);
    expect(chat.state).toBe("idle");
  });
});

describe("SessionRegistry：摘掉的那一段不再挂在登记里", () => {
  it("摘掉之后登记表里没有它，它那一条流也真的停了（片推过来一个字节都不变）", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    const first = await registry.enter({ sessionId: "sess-1" }, screen().sink);
    await registry.enter({ sessionId: "sess-2" }, screen().sink);

    registry.drop("sess-1");

    expect(registry.list().map((row) => row.sessionId)).toEqual(["sess-2"]);
    expect(host.streams()).toEqual(["sess-2"]);
    // 订阅真的解了：宿主再推那一段的片，它的读数一点不动
    working(host, "sess-1");
    expect(first.messages).toEqual([]);
    expect(first.state).toBe("idle");
  });

  it("摘的是唯一的一段：登记表清空，不报错，进程收摊不会重复关它", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    await registry.enter({ sessionId: "sess-1" }, screen().sink);

    expect(() => registry.drop("sess-1")).not.toThrow();
    expect(registry.list()).toEqual([]);

    registry.disposeAll();
    expect(host.streams()).toEqual([]);
  });

  it("那一段本来就不在本进程的登记里（别的客户端删的）：空操作，不报错", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    await registry.enter({ sessionId: "sess-1" }, screen().sink);

    expect(() => registry.drop("sess-other")).not.toThrow();
    expect(registry.list().map((row) => row.sessionId)).toEqual(["sess-1"]);
    registry.disposeAll();
  });
});

/**
 * 别处把一段会话删掉了（`session.delete`，或者删项目连带删掉的那几段）：今天这件事落在这一段的流
 * 最后一片 `_session { session: null }` 上。
 *
 * 登记表要做的只有两半：摘登记（连带停那一条流）与把那一份快照交给这一屏（它正画着这一段）。
 * 往哪换、说什么话不在这一层（那是屏 + 命令层的事），所以这里钉的就是这两半。
 */
describe("SessionRegistry：别处删掉的那一段", () => {
  const removed = (host: FakeHost, sessionId: string) =>
    host.emit(sessionId, { sessionUpdate: "_session", session: null });

  it("删的是**别的**那一段（后台）：只摘登记，不打扰这一屏", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    const background = screen();
    const current = screen();
    // 先开 sess-2 再开 sess-1：`current` 是最后进来那一段（sess-1）
    await registry.enter({ sessionId: "sess-2" }, background.sink);
    await registry.enter({ sessionId: "sess-1" }, current.sink);
    // 屏幕换了那一段：旧听众摘掉（这就是「后台那一段」的样子）
    registry.detach(background.sink);
    const currentBefore = current.snapshots.length;

    removed(host, "sess-2");

    // 登记里没有它了，它那一条流也停了
    expect(registry.list().map((row) => row.sessionId)).toEqual(["sess-1"]);
    expect(host.streams()).toEqual(["sess-1"]);
    // 这一屏什么都不该知道
    expect(current.snapshots.length).toBe(currentBefore);
    registry.disposeAll();
  });

  it("删的是这一屏正看着的那一段：摘登记，交出去的最后一份快照是 `session: null`", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);
    const current = screen();
    await registry.enter({ sessionId: "sess-1" }, current.sink);

    removed(host, "sess-1");

    expect(registry.list()).toEqual([]);
    expect(host.streams()).toEqual([]);
    // 那一份快照就是交给屏的那一下：`session === null` 是「这一行没了」唯一的那一格
    expect(current.last()?.session).toBeNull();
    registry.disposeAll();
  });

  it("一次连来三条（删项目那种）：每一条都摘登记，只有看着的那一段那一屏看见「没了」", async () => {
    const host = hostOf("sess-1", "sess-2", "sess-3");
    const registry = new SessionRegistry(host.handles, warn);
    await registry.enter({ sessionId: "sess-2" }, screen().sink);
    await registry.enter({ sessionId: "sess-3" }, screen().sink);
    // 这一屏看的还是 sess-1（后两段是后台开着的那几段）
    const watching = screen();
    await registry.enter({ sessionId: "sess-1" }, watching.sink);

    for (const id of ["sess-1", "sess-2", "sess-3"]) removed(host, id);

    // 三段都摘干净了
    expect(registry.list()).toEqual([]);
    expect(host.streams()).toEqual([]);
    // 只有「正看着的那一段」那一屏看见 `session: null` 那一下
    expect(watching.snapshots.filter((snapshot) => snapshot.session === null)).toHaveLength(1);
    registry.disposeAll();
  });
});

describe("SessionRegistry：接着上次那一句聊（`last-session.json`）", () => {
  it("开一段新的：这个项目那一格记下它", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.enter({ workspaceId: WORKSPACE }, screen().sink);

    expect(chat.sessionId).toBe("sess-new");
    expect(await recallSession(WORKSPACE, warn)).toBe("sess-new");
    registry.disposeAll();
  });

  it("按 id 打开别的一段也会挪动「上次打开的是哪一段」（那就是用户此刻在看的）", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);

    await registry.enter({ sessionId: "sess-2" }, screen().sink);

    expect(await recallSession(WORKSPACE, warn)).toBe("sess-2");
    registry.disposeAll();
  });

  it("`resume`：本项目记着的那一段优先（不建行）", async () => {
    await rememberSession(WORKSPACE, "sess-2", warn);
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.enter({ workspaceId: WORKSPACE, resume: true }, screen().sink);

    expect(chat.sessionId).toBe("sess-2");
    expect(host.procedures()).not.toContain("session.create");
    registry.disposeAll();
  });

  it("记着的那一段在宿主上没了：照样开一段新的，但要报一句「没能续接」", async () => {
    await rememberSession(WORKSPACE, "sess-gone", warn);
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.enter({ workspaceId: WORKSPACE, resume: true }, screen().sink);

    // 续接失败不拦启动：这一次照样开一段新的
    expect(chat.sessionId).toBe("sess-new");
    expect(host.procedures()).toContain("session.create");
    // 但「旧消息不见了」不能没有解释：报一句，带上那一段的 id 与宿主原话
    const said = warnings.join("\n");
    expect(said).toContain("没能续接上一次那一段");
    expect(said).toContain("sess-gone");
    expect(said).toContain("不在库里");
    // 记的那一格换成新的了（下一次续接的是这一段）
    expect(await recallSession(WORKSPACE, warn)).toBe("sess-new");
    registry.disposeAll();
  });

  it("`remember: false`：不写「上次打开的那一段」（一次性调用不该挪续接位置）", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);

    await registry.enter({ sessionId: "sess-2", remember: false }, screen().sink);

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
    mkdirSync(pathsFor(zen.dir).cliDir, { recursive: true });
    writeFileSync(join(pathsFor(zen.dir).cliDir, "last-session.json"), "{ 坏了", "utf-8");
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.enter({ workspaceId: WORKSPACE, resume: true }, screen().sink);

    expect(chat.sessionId).toBe("sess-new");
    expect(warnings.join("\n")).toContain("last-session.json");
    registry.disposeAll();
  });

  it("记忆里另一个项目那一格，这一次开完新的之后原样留着", async () => {
    await rememberSession("ws-other", "sess-keep", warn);
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);

    await registry.enter({ workspaceId: WORKSPACE }, screen().sink);

    expect(await recallSession("ws-other", warn)).toBe("sess-keep");
    expect(await recallSession(WORKSPACE, warn)).toBe("sess-new");
    registry.disposeAll();
  });
});

/**
 * 续接优先打开**人类建的**那一段（`lineage === null`），而不是子会话。
 *
 * 依据是行上现成的那一格 `lineage`：`null` = 人类建的，非 `null` = 那一段的子会话（值是开它的那段
 * 会话 id）。先把这个项目的行 `session.list` 问一份，再按行判；一个子会话都拉不起来时不拦启动。
 */
describe("SessionRegistry：续接优先人类建的那一段（`lineage`）", () => {
  /** 这个项目里那几行（`lineage` 缺省是 `null` = 人类建的） */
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

    const chat = await registry.enter({ workspaceId: WORKSPACE, resume: true }, screen().sink);

    // 开的是根：不把用户丢进子会话里
    expect(chat.sessionId).toBe("sess-root");
    // 不建新行
    expect(host.procedures()).not.toContain("session.create");
    // 行是问这个项目的（入参就是当前工作区，不多问也不少问）
    expect(host.calls.find((call) => call.procedure === "session.list")?.params).toEqual({
      workspaceId: WORKSPACE,
    });
    // 记着的那一格换成根了：下一次启动开的就是它
    expect(await recallSession(WORKSPACE, warn)).toBe("sess-root");
    // 一路顺：不该有谁说一句「不行了」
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

    const chat = await registry.enter({ workspaceId: WORKSPACE, resume: true }, screen().sink);

    expect(chat.sessionId).toBe("sess-root");
    expect(host.procedures()).not.toContain("session.create");
    expect(await recallSession(WORKSPACE, warn)).toBe("sess-root");
    registry.disposeAll();
  });

  it("记得的是子会话而根不在列表里（被删了）：开列表里第一个人类会话，不是子会话", async () => {
    await rememberSession(WORKSPACE, "sess-child", warn);
    const host = hostWith([
      // 第 0 行本身就是个子会话；它那位根不在这份列表里
      sessionRow("sess-child", { lineage: "sess-root" }),
      sessionRow("sess-other", { name: "另一个人建的" }),
      sessionRow("sess-sib", { lineage: "sess-other" }),
    ]);
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.enter({ workspaceId: WORKSPACE, resume: true }, screen().sink);

    // 退回第一个 `lineage === null` 的行（不是列表第一行）
    expect(chat.sessionId).toBe("sess-other");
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

    const chat = await registry.enter({ workspaceId: WORKSPACE, resume: true }, screen().sink);

    expect(chat.sessionId).toBe("sess-new");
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

    const chat = await registry.enter({ workspaceId: WORKSPACE, resume: true }, screen().sink);

    expect(chat.sessionId).toBe("sess-human");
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

    const chat = await registry.enter({ workspaceId: WORKSPACE, resume: true }, screen().sink);

    expect(chat.sessionId).toBe("sess-new");
    expect(host.procedures()).toContain("session.create");
    registry.disposeAll();
  });

  it("记着的那一段不在这一份列表里（被删了）：照旧按原路试它，打不开就 warn + 新开", async () => {
    await rememberSession(WORKSPACE, "sess-gone", warn);
    const host = hostWith([sessionRow("sess-1"), sessionRow("sess-2")]);
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.enter({ workspaceId: WORKSPACE, resume: true }, screen().sink);

    // 那一行的血缘判不出来：不拿列表里别的人类会话顶上（那就是另一件事了）
    expect(chat.sessionId).toBe("sess-new");
    expect(host.procedures()).toContain("session.create");
    expect(warnings.join("\n")).toContain("没能续接上一次那一段");
    registry.disposeAll();
  });

  it("`session.list` 那一次问话抛了：不拦启动，照旧按记着的那一段试开", async () => {
    await rememberSession(WORKSPACE, "sess-2", warn);
    const host = hostWith(
      // 行上确实是子会话，但列表这一问问不出来
      [sessionRow("sess-1"), sessionRow("sess-2", { lineage: "sess-1" })],
      (procedure) =>
        procedure === "session.list" ? new Error("宿主没答 session.list") : undefined,
    );
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.enter({ workspaceId: WORKSPACE, resume: true }, screen().sink);

    // 判不出血缘就按记着的那一段来（这里就是它自己）：启动不炸、也不新开
    expect(chat.sessionId).toBe("sess-2");
    expect(host.procedures()).not.toContain("session.create");
    // 但问话失败要有一句解释
    expect(warnings.join("\n")).toContain("没能问到这个项目的会话列表");
    registry.disposeAll();
  });

  it("`session.list` 抛了且记着的那一段也打不开：还是原来的 warn + 新开一段", async () => {
    await rememberSession(WORKSPACE, "sess-gone", warn);
    const host = hostWith([sessionRow("sess-1")], (procedure) =>
      procedure === "session.list" ? new Error("宿主没答 session.list") : undefined,
    );
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.enter({ workspaceId: WORKSPACE, resume: true }, screen().sink);

    expect(chat.sessionId).toBe("sess-new");
    expect(host.procedures()).toContain("session.create");
    const said = warnings.join("\n");
    expect(said).toContain("没能问到这个项目的会话列表");
    expect(said).toContain("没能续接上一次那一段");
    registry.disposeAll();
  });

  it("本机没记过哪一段：不问问话 list，照旧开一段新的", async () => {
    const host = hostWith([sessionRow("sess-1")]);
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.enter({ workspaceId: WORKSPACE, resume: true }, screen().sink);

    // 没有「上次那一段」就没有血缘可走：不问列表、直接把新那一段开出来
    expect(chat.sessionId).toBe("sess-new");
    expect(host.procedures()).not.toContain("session.list");
    expect(host.procedures()).toContain("session.create");
    registry.disposeAll();
  });
});

describe("SessionRegistry：`open` 那一手也是借一段", () => {
  it("`open` 拿回来的就是 `ChatSession`（`snapshot` 上那一格读得到）", async () => {
    const host = hostOf();
    const registry = new SessionRegistry(host.handles, warn);

    const chat = await registry.open({ sessionId: "sess-1" });

    expect(chat).toBeInstanceOf(ChatSession);
    expect(chat.snapshot.session?.id).toBe("sess-1");
    // 启动期开好的那一段没有听众：片照样折进镜像，只是没人接
    working(host, "sess-1");
    expect(chat.state).toBe("working");
    registry.disposeAll();
  });
});
