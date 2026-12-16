/**
 * 会话那一面的用例：真起一台宿主、真起一台假端点，协议那一层一格都不 mock。
 *
 * 十几条，分两半：一半是读口（一格里是什么、那条流进来之后跟不跟得上），一半是动作（每个按钮落到哪
 * 一条过程上）。每条都断言到格：镜像里那一格的取值、回执里那个数、宿主那一侧读回来的那一行 —— 不是
 * 「拿到了一个对象」。
 *
 * ## 宿主是怎么起来的
 *
 * 与 `server-client/host.test.ts` 一样：拉起那一趟走 `openHost` → `ensureHost`，而「宿主那一份可执行
 * 文件在哪」显式交给 `openHost`（`entry`）—— `ensureHost` 自己那一格是 `process.argv[1]`（`launchPlan`：
 * 没有升级 pin 时 `spawn(process.execPath, [script, "serve", …])`），在 vitest 的 fork 里那是 vitest
 * 自己的工作脚本。入口用 `require.resolve("@ai-zen/agents-host")` 拿（包自己的 `exports` 的 `.` 就是
 * `dist/cli.js`），不拼路径，也不去改进程的 `argv[1]`（那是全局的）。
 *
 * ## 假端点的剧本是按次数发的
 *
 * 一次请求取一条台词，所以每条用例的剧本要与它真实的请求次序对齐：
 *
 * - 起名那一趟（`session.retitle`）与交接文档那一趟（`summary`）各是一次**额外**请求，而
 *   `autoTitle: false` 关掉了「一轮结束自动起名」那一趟（它是按次数发的剧本里最容易被忽略的一次）。
 * - 取消与两道闸那两条要「跑到一半」，所以正文长一点、`chunks` 多切几片：正文一口气全到的话，`abort()`
 *   到的时候这一轮早就收完了。
 * - 委派那一条（子代理那一栏）是**三次**请求：主这一轮先回一条带工具调用的、子代理自己再问一次、
 *   然后主这一轮接着回。
 *
 * ## 收干净
 *
 * 每一摊在 `afterEach` 里收：先 dispose 掉开着的那几个会话（停流），再关连接，再按数据根把还活着的宿主
 * 杀掉（`pgrep -f` 认 `--ai-zen-dir <这一份数据根>`），最后关假端点、删临时目录，末尾断言这一份数据根
 * 上一台都不剩（宿主是 `detached` 起的常驻进程，vitest 会跟着它挂着不退）。
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { startFakeLlm } from "@ai-zen/fake-llm";
import type { FakeLlm, ScriptTurn } from "@ai-zen/fake-llm";
import type { AgentNS } from "@ai-zen/agents-core";
import { pathsFor } from "@ai-zen/agents-sdk/host";
import { afterEach, describe, expect, it } from "vitest";

import { openHost } from "./server-client/index.js";
import type { HostHandles, SessionMirrorSnapshot } from "./server-client/index.js";
import { ChatSession } from "./session.js";
import { benchClock, until as benchUntil } from "./test-support/clock.js";
import { seedEntities } from "./test-support/entities.js";
import { writeSettingsFile } from "./test-support/settings.js";

/**
 * 宿主真正的入口：包自己的 `exports` 的 `.` 就指 `dist/cli.js`（`bin` 那一格也是它），所以解析它，
 * 不拼路径。
 */
const HOST_CLI = createRequire(import.meta.url).resolve("@ai-zen/agents-host");

/** 假端点回的那一句：断言里逐字比，所以带一句不会被谁改写的话 */
const REPLY = "假答复：这一句来自假端点";
/** 用户说的那一句 */
const USER_TEXT = "你好，宿主";
/** 取消那一条用的长正文：切 24 片、每片之间隔 40ms，于是跑到一半还有的是正文没吐 */
const LONG_REPLY = "数数。".repeat(80);
/** 交接文档那一趟的正文：宿主的下限是 400 字节（`handoff/Document.ts` 的 `MIN_HANDOFF_BYTES`） */
const DOCUMENT = `# 交接文档\n\n${"这一段做完了什么、接下来该做什么，都写在这里。\n".repeat(12)}`;
/** 起名那一趟的答复 */
const TITLE = "假会话名";
/** 用户自己起的名字（验证这一层不改坏名字） */
const USER_NAME = "用户起的名字";
/** 排队那一条说的那一句：预览要逐字对它（正文里没有空白要折） */
const QUEUED_TEXT = "压着的那一句";
/** 子代理说的那一句（它从不入库，所以主那一份里永远找不到它） */
const SUB_AGENT_TEXT = "子代理说的一句话";
/** 头像那一张图的字节：假端点不回图，这里只用它走一遍上传那一格 */
const IMAGE_BYTES = Buffer.from("假装这是一张图", "utf-8");
/** 叫醒之后再说的一句 */
const AGAIN_TEXT = "叫醒之后再说一句";

/** 一轮普通对话的台词 */
const REPLY_TURN: ScriptTurn = {
  role: "assistant",
  content: REPLY,
  usage: { inputTokens: 3, outputTokens: 2 },
};

/** 一摊：临时根、数据根、项目目录、假端点、开着的连接与会话 */
interface Bench {
  readonly root: string;
  readonly dataRoot: string;
  readonly project: string;
  readonly fake: FakeLlm;
  readonly hosts: HostHandles[];
  readonly chats: ChatSession[];
}

const benches: Bench[] = [];

afterEach(async () => {
  for (const bench of benches.splice(0).reverse()) await dispose(bench);
});

describe("会话动作层", () => {
  it("打开一段没唤醒的会话：行在、用户说过的话一条都没有、排队区空，之后投一句能收到回话", async () => {
    const bench = await makeBench([REPLY_TURN]);
    const host = await openOn(bench);
    const { sessionId } = await createSession(host, bench.project);

    // 拉起那一行的判据：第一格是宿主入口，不是 vitest 自己，也不是命令行自己（`dist/index.js`）
    // —— 入口解析错了的现象只是「发现文件一直不出现」，所以这一格要直接读那个进程的命令行
    const launched = launchArgs(
      (JSON.parse(await readFile(pathsFor(bench.dataRoot).hostFile, "utf8")) as { pid: number })
        .pid,
    );
    expect(launched[0]).toBe(process.execPath);
    expect(launched[1]).toBe(HOST_CLI);
    expect(launched[2]).toBe("serve");
    expect(launched).not.toContain(process.argv[1]);

    // 起手那一份：这一段在库里有行，但没有活物（`session.create` 不叫醒）
    const before = await host.api["session.open"].query({ sessionId });
    expect(before.session.alive).toBe(false);
    // 库上已经有两条了，都是宿主在建会话那一刻写下的：
    // - 头一条是**定义里那句提示词**（`agents` `fd616b83` —— 以前它不进库、造执行体时现读现铺，改定义
    //   就把这一段妥着的头换掉；现在它是这一段历史开头那一格，改定义只影响之后新开的会话）；
    // - 后一条是人开的会话那一句**用户级记忆**（`agents` `f99fc7a8`，把 `memory.md` 读成一条 `hidden`
    //   的 system 消息）。
    // 两条都不算「用户说过的话」：下面那一句按角色筛掉它们之后是空的
    expect(before.messages.map((message) => message.role)).toEqual(["system", "system"]);
    expect(before.messages[0]?.source).toEqual({ kind: "system", label: "助手定义" });
    expect(before.messages[1]?.hidden).toBe(true);
    expect(before.messages[1]?.source).toEqual({ kind: "system", label: "记忆" });
    expect(before.messages.filter((message) => message.role !== "system")).toEqual([]);
    expect(before.inbox).toEqual([]);

    const snapshots: SessionMirrorSnapshot[] = [];
    const chat = await openChat(
      bench,
      await ChatSession.open(host, sessionId, (s) => snapshots.push(s)),
    );
    try {
      expect(chat.sessionId).toBe(sessionId);
      expect(chat.snapshot.session?.id).toBe(sessionId);
      // 叫醒之后补读的那一份里有一条系统提示词（它随活物装配才有，见 `attach` 的注释）；用户说过的
      // 话一条都还没有，排队区也空
      expect(chat.snapshot.messages.filter((message) => message.role !== "system")).toEqual([]);
      expect(chat.snapshot.inbox).toEqual([]);
      // 「先 wake 再订」那一步的结果：这一段此刻有活物
      expect(chat.snapshot.alive).toBe(true);

      // 投一句：投得进去本身就是判据（投递不复活会话，没醒着就是 not-found）
      const receipt = await chat.send(USER_TEXT);
      expect(receipt.sessionId).toBe(sessionId);
      await until(
        () => assistantOf(chat)?.status === "completed",
        "投进去之后等不到那一条定稿的回话",
      );
      expect(assistantOf(chat)?.content).toBe(REPLY);
      // 收到 `agent_message` 这件事也落在 `onUpdate` 上（界面靠它重画，不是靠自己去翻镜像）
      expect(
        snapshots.some((snapshot) =>
          snapshot.messages.some((message) => message.role === "assistant"),
        ),
      ).toBe(true);
    } finally {
      chat.dispose();
    }
  });

  it("投递与镜像：镜像里的消息与宿主的 history 逐条同 id，回执的 messageId 就是那条 user 消息", async () => {
    const bench = await makeBench([REPLY_TURN]);
    const host = await openOn(bench);
    const { sessionId } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, sessionId, () => {}));
    try {
      const receipt = await chat.send(USER_TEXT);
      await until(() => assistantOf(chat)?.status === "completed", "等不到那一条定稿的回话");

      const history = await host.api["session.history"].query({ sessionId });
      // 逐条同 id：同一条消息一轮里会来好几帧（出生、还在写、定稿），镜像里只该占一行
      expect(chat.snapshot.messages.map((message) => message.id)).toEqual(
        history.messages.map((message) => message.id),
      );
      // 系统提示词那一格两边都没有 id（它是装配出来的，不是一条落库的消息），所以它在两边同一位
      expect(chat.snapshot.messages.find((message) => message.role === "user")?.id).toBe(
        receipt.messageId,
      );
      expect(
        chat.snapshot.messages.find((message) => message.id === receipt.messageId)?.content,
      ).toBe(USER_TEXT);
      // 那一轮以 `end_turn` 收尾，闸没关
      expect(chat.snapshot.status).toEqual({ state: "idle", stopReason: "end_turn" });
      expect(chat.snapshot.outputPaused).toBe(false);
    } finally {
      chat.dispose();
    }
  });

  it("取消：跑到一半按下停，收尾是 idle + cancelled，那一条消息的 status 是 abort（镜像里读得到）", async () => {
    const bench = await makeBench([REPLY_TURN]);
    // **把端点卡住**：这一轮发出去的那条请求会被端点收下、但一个字都不回（`hold` 卡在写响应头之前，
    // 调用方看到的就是「发出去没动静」）。于是「这一轮还在跑」成了这条用例**自己决定**的事实 ——
    // 不再靠「正文切成 40 片、每片隔 60ms」那个时间窗。
    //
    // 为什么把时间窗换掉：上一版就是那么写的，还加大过一次（20 片 30ms → 40 片 60ms，约 2.4 秒），
    // 机器一忙照样红 —— 红的时候 `stopReason` 是 `end_turn`：`abort()` 还没到宿主，那一轮自己跑完了。
    // 那是判据建在时序上的必然结果（这条用例要的是「跑到一半」，而「跑多久」由别人决定），所以改成
    // 谁先跑完不再由时间说了算：模型那一路没被放开之前，这一轮不可能自己结束。
    bench.fake.hold(true);
    const host = await openOn(bench);
    const { sessionId } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, sessionId, () => {}));
    try {
      await chat.send("数一数");
      // 两件事都到了才算真的跑起来了：这一段自己说在跑，且那一条请求真的到了端点（在等模型）
      await until(() => chat.status?.state === "running", "等不到这一轮跑起来");
      await until(() => bench.fake.requests.length === 1, "等不到那一条请求到端点");
      await chat.abort();
      await until(() => chat.status?.state === "idle", "等不到收尾那一片 idle");

      // 收尾那一片说的是「调用方叫停的」，不是「它自己出错了」
      expect(chat.status).toEqual({ state: "idle", stopReason: "cancelled" });
      // 那一条消息自己的判定：被中断
      expect(assistantOf(chat)?.status).toBe("abort");
      // 中断顺带关掉输出闸（宿主那一侧的口径：掐掉这一轮之后不自动往下取）。闸是另一条出口
      // （`_paused` 那一片），它与收尾那一片谁先到不一定 —— 所以等它，不假定它已经到了
      await until(() => chat.outputPaused === true, "等不到输出闸关上那一片");
    } finally {
      // 放开卡着的那一条：`close()` 也会放开它，但这条用例是故意留一条没被应答的请求，
      // 收尾时明写一笔，读的人不至于以为 `hold(true)` 忘了配一个 `hold(false)`
      bench.fake.hold(false);
      chat.dispose();
    }
  });

  it("两道闸：输出闸关着时投进去的那一句不跑，resumeInboxOutput 之后它才跑起来", async () => {
    const bench = await makeBench([REPLY_TURN]);
    const host = await openOn(bench);
    const { sessionId } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, sessionId, () => {}));
    try {
      await chat.gates({ outputPaused: true });
      // 回执那一份视图已经折进镜像：不必等 `_paused` 那一片（闸本来关着时它也不会来）
      expect(chat.outputPaused).toBe(true);
      expect(chat.inputPaused).toBe(false);

      await chat.send(USER_TEXT);
      // 给它足够长的时间真跑一遍：假端点那一条请求是当场答的，跑起来了几十毫秒内就有回话
      await sleep(900);
      expect(chat.snapshot.messages.some((message) => message.role === "assistant")).toBe(false);
      // 它没被丢掉，只是排在队里
      expect(chat.snapshot.inbox).toHaveLength(1);
      // 一次请求都没发出去：闸关着是不取新活，不是「取走了再拦住」
      expect(bench.fake.requests).toHaveLength(0);

      await chat.resumeInboxOutput();
      expect(chat.outputPaused).toBe(false);
      await until(() => assistantOf(chat)?.status === "completed", "continue 之后等不到它跑起来");
      expect(assistantOf(chat)?.content).toBe(REPLY);
      expect(chat.snapshot.inbox).toEqual([]);
      expect(bench.fake.requests).toHaveLength(1);
    } finally {
      chat.dispose();
    }
  });

  it("撤回：removed 是那一条起的条数、content 是那一条的正文原样，镜像里那几条按跨度摘掉", async () => {
    const bench = await makeBench([REPLY_TURN]);
    const host = await openOn(bench);
    const { sessionId } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, sessionId, () => {}));
    try {
      await chat.send(USER_TEXT);
      await until(() => assistantOf(chat)?.status === "completed", "等不到那一条定稿的回话");

      const before = chat.snapshot.messages;
      const at = before.findIndex((message) => message.role === "user");
      expect(at).toBeGreaterThanOrEqual(0);
      const userMessage = before[at]!;
      // 从那一条起还有几条（它自己 + 它之后那些）
      const span = before.length - at;

      const rewound = await chat.rewind(userMessage.id);
      expect(rewound.content).toBe(USER_TEXT);
      expect(rewound.removed).toBe(span);
      // 那一句里没有图：认出来的素材引用是空的（有图时那几张要跟着回填输入框）
      expect(rewound.assetIds).toEqual([]);

      await until(
        () => chat.snapshot.messages.length === before.length - rewound.removed,
        "等不到 `_message_removed` 把那几条摘掉",
      );
      // 剩下的两段都是 system：定义那句提示词，与宿主注入的用户级记忆（后者排在用户第一句**之前**，
      // 而撤回撤的是从选中那条起往后，所以它留着）。用户那句话与它换来的回话都没了
      expect(chat.snapshot.messages.map((message) => message.role)).toEqual(["system", "system"]);
    } finally {
      chat.dispose();
    }
  });

  it("代价与删除：cost 的 messages 是账上那几条，remove 之后 session.list 里没有它", async () => {
    const bench = await makeBench([REPLY_TURN]);
    const host = await openOn(bench);
    const { sessionId } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, sessionId, () => {}));
    try {
      await chat.send(USER_TEXT);
      await until(() => assistantOf(chat)?.status === "completed", "等不到那一条定稿的回话");

      const history = await host.api["session.history"].query({ sessionId });
      const cost = await chat.cost();
      // 账上记的就是库里那几行，这一段此刻那四条全在账上：定义里那句提示词（`agents` `fd616b83` 把头
      // 部落了库）、宿主注入的用户级记忆（`agents` `f99fc7a8`）、一问一答
      expect(cost.messages).toBe(history.messages.length);
      expect(cost.messages).toBe(4);
      expect(cost.assets).toBe(0);

      const removed = await chat.remove();
      // 删掉的是账上那四条：一问一答 ＋ 头部那句提示词 ＋ 那条 hidden 的记忆
      expect(removed).toEqual({ messages: 4, assets: 0, inbox: 0, sessions: 1 });
      const listed = await host.api["session.list"].query({});
      expect(listed.sessions.map((row) => row.id)).not.toContain(sessionId);
      expect(listed.sessions).toEqual([]);
    } finally {
      chat.dispose();
    }
  });

  it("素材与换模型：一份上去了、一份太重收成 warning，换模型之后镜像里那一行跟着换", async () => {
    const bench = await makeBench([REPLY_TURN]);
    const host = await openOn(bench);
    const { sessionId } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, sessionId, () => {}));
    try {
      const uploaded = await chat.upload([
        { name: "小的.txt", mime: "text/plain", bytes: Buffer.from("你好", "utf-8") },
        // 5MB：宿主的单张上限是 4MB（`asset/procedures.ts` 的 `MAX_ASSET_BYTES`），这一份会被拒
        {
          name: "大的.bin",
          mime: "application/octet-stream",
          bytes: Buffer.alloc(5 * 1024 * 1024),
        },
        { name: "又一份.txt", mime: "text/plain", bytes: Buffer.from("还在", "utf-8") },
      ]);
      // 一次失败不拖累其余：三份里两份上去了，没上去的那份收成一句 warning（带文件名与宿主那一句）
      expect(uploaded.assets.map((asset) => asset.name)).toEqual(["小的.txt", "又一份.txt"]);
      expect(uploaded.warnings).toHaveLength(1);
      expect(uploaded.warnings[0]).toContain("大的.bin");
      expect(uploaded.warnings[0]).toContain("4MB");

      // 换模型：回执是一行（不是视图），所以这一层把它叠到镜像那份视图上
      await chat.setModel({ modelId: "fake-model-2" });
      expect(chat.snapshot.session?.modelId).toBe("fake-model-2");
      // 活物那几格没被那一行盖掉
      expect(chat.snapshot.alive).toBe(true);
      expect(chat.snapshot.outputPaused).toBe(false);
      // 宿主那一侧也真是这一台
      const reopened = await host.api["session.open"].query({ sessionId });
      expect(reopened.session.modelId).toBe("fake-model-2");
    } finally {
      chat.dispose();
    }
  });

  it("交接与起名：handingOff 起手是 false、跑一趟中回过 true 再回 false，名字能被 retitle 换掉", async () => {
    const bench = await makeBench([
      REPLY_TURN,
      // 交接文档那一趟（`summary`：一次非流式调用，正文直接当文档）
      { role: "assistant", content: DOCUMENT },
      // 起名那一趟
      { role: "assistant", content: TITLE },
    ]);
    const host = await openOn(bench);
    const { sessionId } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, sessionId, () => {}));
    try {
      // 交接要有话说：先聊一句，名字的来源于是从 default 走到某一档
      await chat.send(USER_TEXT);
      await until(() => assistantOf(chat)?.status === "completed", "等不到那一条定稿的回话");

      expect((await chat.handoffStatus()).handingOff).toBe(false);
      // 「从什么时候开始交接」这一格是客户端记的：没在交接时是 null
      expect(chat.handoffSince).toBeNull();
      const started = await chat.handoffStart({ kind: "document", mode: "summary" });
      expect(started.sessionId).toBe(sessionId);

      // 交接是一整次模型调用：轮询到「去过 true、又回到 false」，上界给足（假端点是当场答的）
      const seen: boolean[] = [];
      /** 跑一趟中「从什么时候开始」那一格看过的值 */
      const since: (number | null)[] = [];
      await until(
        () => {
          seen.push(chat.handingOff);
          since.push(chat.handoffSince);
          return seen.includes(true) && chat.handingOff === false && chat.handoffSince === null;
        },
        "等不到 handingOff 一去一回",
        30_000,
      );
      expect(seen).toContain(true);
      expect(chat.handingOff).toBe(false);
      expect(chat.snapshot.handingOff).toBe(false);
      // 交接中那一格是一个毫秒时刻（就是看见它开始的那一刻），收口之后回到 null
      const during = since.filter((at): at is number => typeof at === "number");
      expect(during.length).toBeGreaterThan(0);
      expect(Math.abs(during[0]! - Date.now())).toBeLessThan(60_000);
      expect(chat.handoffSince).toBeNull();
      expect((await chat.handoffStatus()).handingOff).toBe(false);

      // 失败也会回 false，所以「真写成了」要另看一格：宿主那一条成品通知
      const { notices } = await host.api["notice.list"].query({ sessionId });
      expect(notices.map((notice) => notice.code)).toContain("handoff_document");

      // 名字：这一档（不是用户起的）能被 retitle 换掉，镜像里跟着换
      const titled = await chat.retitle();
      expect(titled.name).toBe(TITLE);
      expect(chat.snapshot.session?.name).toBe(TITLE);
      expect(chat.snapshot.session?.nameSource).toBe("auto");

      // 用户自己改的名字这一层不许动：`session.rename` 是宿主的事，这里只证明打开与动作都不写名字
      await host.api["session.rename"].mutate({ sessionId, name: USER_NAME });
      const reopened = await host.api["session.open"].query({ sessionId });
      expect(reopened.session.name).toBe(USER_NAME);
      expect(reopened.session.nameSource).toBe("user");
    } finally {
      chat.dispose();
    }
  });

  it("读口逐格：打开之后每一格都等于宿主那一份，一轮之后状态、用量、那条在等的回话都跟着动", async () => {
    const bench = await makeBench([REPLY_TURN]);
    const host = await openOn(bench);
    const { sessionId, workspaceId } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, sessionId, () => {}));
    try {
      const opened = await host.api["session.open"].query({ sessionId });
      // 行上那几格：一格一格比宿主那一份，不比「有没有值」
      expect(chat.view?.id).toBe(sessionId);
      expect(chat.name).toBe(opened.session.name);
      expect(chat.nameSource).toBe(opened.session.nameSource);
      expect(chat.pinned).toBe(opened.session.pinned);
      expect(chat.modelId).toBe(opened.session.modelId);
      expect(chat.modelId).toBe("fake-model");
      expect(chat.thinkingLevel).toBe(opened.session.thinkingLevel);
      expect(chat.agentId).toBe(opened.session.agentId);
      expect(chat.workspaceId).toBe(workspaceId);
      expect(chat.createdAt).toBe(opened.session.createdAt);
      // 还没人说过话、没有在交接、两道闸开着、排队区空、没有表在等
      expect(chat.alive).toBe(true);
      expect(chat.state).toBe("idle");
      expect(chat.handingOff).toBe(false);
      expect(chat.inputPaused).toBe(false);
      expect(chat.outputPaused).toBe(false);
      expect(chat.inbox).toEqual([]);
      expect(chat.inboxPending).toBe(0);
      expect(chat.forms).toEqual([]);
      expect(chat.subAgents).toEqual([]);
      expect(chat.totalTokens).toBeNull();
      expect(chat.lastTokens).toBeNull();
      expect(chat.openedMessageId).toBeNull();

      // 投一句、等回话落地（`waitForReply` 看的是基线之后那一条，不是「有没有助手消息」）
      await chat.send(USER_TEXT);
      await chat.waitForReply();
      const answer = lastAssistant(chat);
      expect(answer?.status).toBe("completed");
      expect(answer?.content).toBe(REPLY);

      // 一条流进来之后：那几格与宿主那一侧读回来的仍是同一份
      const history = await host.api["session.history"].query({ sessionId });
      expect(chat.messages.map((message) => message.id)).toEqual(
        history.messages.map((message) => message.id),
      );
      const row = (await host.api["session.list"].query({ workspaceId })).sessions.find(
        (item) => item.id === sessionId,
      );
      expect(chat.name).toBe(row?.name);
      expect(chat.modelId).toBe(row?.modelId);
      // 行上 `updatedAt` 由开跑那一次 `touch()` 推上去，而那一格**不在流上重发**（宿主只存行上真的
      // 有一格变了才发那一片整行）—— 所以镜像里那一格停在打开那一刻，而 `session.list` 那一行是新的
      expect(chat.updatedAt).toBe(opened.session.updatedAt);
      expect(row?.updatedAt).toBeGreaterThanOrEqual(opened.session.updatedAt);
      // 状态：流上那一片说 idle + end_turn，折出来那三档说 idle
      expect(chat.status).toEqual({ state: "idle", stopReason: "end_turn" });
      expect(chat.state).toBe("idle");
      // 用量：这一轮那一条的 `usage`（假端点报 3 + 2），总账与最近一轮是同一个数（只有这一轮）
      const used = answer?.usage?.total_tokens;
      expect(typeof used).toBe("number");
      expect(chat.lastTokens).toBe(used);
      expect(chat.totalTokens).toBe(used);
      // 「受理了、等第一个字」那条回话就是这一条
      expect(chat.openedMessageId).toBe(answer?.id);
      // 片那一路：这一条已经吐出来的那一段。与 `messages` 那一格不是同一件事 —— 那一个整条整条换，
      // 这一个一片片长（速率那一格数的就是它）
      expect(chat.streamOf(answer!.id!).text).toBe(REPLY);
    } finally {
      chat.dispose();
    }
  });

  it("state 三档与排队区：working → pending（队列里还压着一条）→ idle，那一条说清是谁说的", async () => {
    const bench = await makeBench(
      [
        { role: "assistant", content: LONG_REPLY, usage: { inputTokens: 3, outputTokens: 2 } },
        REPLY_TURN,
      ],
      // 一次请求的正文切 24 片、每片之间隔 40ms：第二批关着闸这一段里，第一批还在吐字
      { chunks: 24, chunkDelayMs: 40 },
    );
    const host = await openOn(bench);
    const { sessionId } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, sessionId, () => {}));
    try {
      expect(chat.state).toBe("idle");

      await chat.send("数一数");
      await until(() => chat.state === "working", "等不到这一轮跑起来");

      // 关输出闸（从下一批生效），再塞一句缓档：它排在队里，这一批跑完之后压着不取
      await chat.gates({ outputPaused: true });
      const queued = await chat.send(QUEUED_TEXT, { priority: "low", source: "background" });

      // `pending` 这一档今天由流自己报（`state_update` 的第三档）：等那一片，再断言这一层把它翻成了
      // 界面那个名字（旧版那一档叫 `queued`）
      await until(() => chat.status?.state === "pending", "等不到流上那一片 pending", 30_000);
      expect(chat.state).toBe("pending");
      expect(chat.inboxPending).toBe(1);
      const item = chat.inbox[0]!;
      expect(item.messageId).toBe(queued.messageId);
      expect(item.priority).toBe("low");
      // 来源是宿主那一份三态对象：给的那串标签原样落进来（写死「后台任务」那一档已经退场），
      // 不是「用户自己说的」
      expect(item.source).toEqual({ kind: "system", label: "background" });
      expect(item.preview).toBe(QUEUED_TEXT);

      // 开输出闸：压着的那一条被取走，跑完落成 idle
      await chat.resumeInboxOutput();
      await until(
        () => chat.state === "idle" && chat.inboxPending === 0,
        "等不到它把那一条取走跑完",
        30_000,
      );
      expect(chat.messages.filter((message) => message.role === "assistant")).toHaveLength(2);
      expect(chat.inbox).toEqual([]);
    } finally {
      chat.dispose();
    }
  });

  it("子代理那一栏：按委派那次工具调用的 id 归位，名字从主那一份消息里认得出来", async () => {
    const bench = await makeBench([
      {
        role: "assistant",
        // 委派：工具名是出厂那份子代理定义上的 `function.name`，id 由剧本显式给（分栏靠它）
        toolCalls: [
          { id: "call_delegate", name: "sub_agent_default", arguments: { task: "读一下这两行" } },
        ],
      },
      // 子代理自己那一次请求
      { role: "assistant", content: SUB_AGENT_TEXT },
      // 主这一轮接着回
      REPLY_TURN,
    ]);
    const host = await openOn(bench);
    const { sessionId } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, sessionId, () => {}));
    try {
      await chat.send(USER_TEXT);
      await until(
        () => chat.subAgents.length === 1 && chat.subAgents[0]!.done,
        "等不到子代理那一栏定稿",
        30_000,
      );

      const column = chat.subAgents[0]!;
      expect(column.toolCallId).toBe("call_delegate");
      // 名字是委派那一次工具调用的（主那一份消息里 `tool_calls[].function.name`）
      expect(column.name).toBe("sub_agent_default");
      // 那一栏里那几条就是 `subAgentMessages` 交回的那几条
      expect(chat.subAgentMessages("call_delegate").map((message) => message.id)).toEqual(
        column.messages.map((message) => message.id),
      );
      expect(column.messages.some((message) => message.content === SUB_AGENT_TEXT)).toBe(true);
      // 子代理手上那一条从不进这一段的正文（两边没有同一个 id 的消息）：主那一份里只有那一条工具结果
      // —— 它揾的是子代理的答案，不是子代理那条消息本身
      expect(
        column.messages.every((message) => !chat.messages.some((item) => item.id === message.id)),
      ).toBe(true);
      // 而委派那一次调用在主那一份里 —— 名字就是从那里认出来的
      expect(
        chat.messages.some((message) =>
          (message.tool_calls ?? []).some((call) => call.id === "call_delegate"),
        ),
      ).toBe(true);
      // 认不出那一次调用就没有名字，不编一个
      expect(chat.subAgents.length).toBe(1);
      expect(chat.subAgentMessages("没有这一次委派")).toEqual([]);
    } finally {
      chat.dispose();
    }
  });

  it("改名、置顶、清排队区：三格都落到过程上，镜像里那一行跟着换", async () => {
    const bench = await makeBench([REPLY_TURN]);
    const host = await openOn(bench);
    const { sessionId } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, sessionId, () => {}));
    try {
      await chat.rename(USER_NAME);
      expect(chat.name).toBe(USER_NAME);
      // 用户起的名字：此后自动起名不再碰这一段
      expect(chat.nameSource).toBe("user");
      expect((await host.api["session.open"].query({ sessionId })).session.name).toBe(USER_NAME);

      await chat.pin(true);
      expect(chat.pinned).toBe(true);
      // 不给那一格就是翻转（宿主那一侧的口径）
      await chat.pin();
      expect(chat.pinned).toBe(false);

      // 排队区：关着输出闸塞一句进队，清掉之后镜像里那一条也没了
      await chat.gates({ outputPaused: true });
      await chat.send(USER_TEXT, { priority: "low" });
      await until(() => chat.inboxPending === 1, "等不到那一条进排队区");
      expect(await chat.clearInbox()).toBe(1);
      await until(() => chat.inboxPending === 0, "等不到清排队区那一片 `_inbox`");
      // 库里也没了
      expect((await host.api["session.inbox"].query({ sessionId })).entries).toEqual([]);
    } finally {
      chat.dispose();
    }
  });

  it("刷新项目、列文件：两条都不写这一段，回执原样交回；读清单那一条回的是宿主那一份", async () => {
    const bench = await makeBench([REPLY_TURN]);
    await writeFile(join(bench.project, "hello.txt"), "只有一行\n", "utf-8");
    const host = await openOn(bench);
    const { sessionId, workspaceId } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, sessionId, () => {}));
    try {
      const reloaded = await chat.reload();
      expect(reloaded.workspaceId).toBe(workspaceId);
      // 这一段有活物：回执那一格说的是「刷新之前有没有活物」，也就是这一趟要不要重装
      expect(reloaded.live).toBe(true);
      expect(Array.isArray(reloaded.notRefreshed)).toBe(true);
      // 刷新项目不动这一段的正文与那一行
      expect(chat.messages.filter((message) => message.role !== "system")).toEqual([]);
      expect(chat.alive).toBe(true);

      // 列文件：第一次问可能是 `scanning`（宿主那边走一棵树要一会儿），走完才是 `ready`
      const files = await listedPaths(chat);
      expect(files).toContain("hello.txt");
      // 只有文件，`kind` 一律是 file（目录那一档宿主今天不报）
      const first = (await chat.listWorkspaceFiles()).entries.find(
        (entry) => entry.path === "hello.txt",
      );
      expect(first?.name).toBe("hello.txt");
      expect(first?.kind).toBe("file");
      // 问一句子串：筛在宿主那边做
      expect(await listedPaths(chat, "hello")).toContain("hello.txt");
      expect(await listedPaths(chat, "找不到的那一段")).toEqual([]);
    } finally {
      chat.dispose();
    }
  });

  it("关掉再叫醒：流收场之后那几格是空的，叫醒把行、历史与那一条流一起接回来", async () => {
    const bench = await makeBench([REPLY_TURN, REPLY_TURN]);
    const host = await openOn(bench);
    const { sessionId } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, sessionId, () => {}));
    try {
      await chat.send(USER_TEXT);
      await until(() => lastAssistant(chat)?.status === "completed", "等不到那一条定稿的回话");

      await chat.close();
      await until(() => chat.alive === false, "等不到关掉那一片 `_session`");
      // 关掉之后那两格没有可答的：不是「闲着」
      expect(chat.state).toBeNull();
      expect(chat.outputPaused).toBeNull();
      // 投递不复活会话
      await expect(chat.send(AGAIN_TEXT)).rejects.toMatchObject({ code: "session-missing" });

      await chat.wake();
      expect(chat.alive).toBe(true);
      expect(chat.state).toBe("idle");
      // 历史还在（close 只是作废活物，行与历史留着）
      expect(chat.messages.some((message) => message.content === USER_TEXT)).toBe(true);
      // 叫醒之后这一条流照旧来片：再投一句，回话照样落地
      await chat.send(AGAIN_TEXT);
      await until(
        () => chat.messages.filter((message) => message.role === "assistant").length === 2,
        "叫醒之后等不到第二条定稿的回话",
      );
    } finally {
      chat.dispose();
    }
  });

  it("带图的 send：一点文字加一张图投出去，正文是「文字一段、图一段」，图那一格带的是 assetId", async () => {
    const bench = await makeBench([REPLY_TURN]);
    const host = await openOn(bench);
    const { sessionId } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, sessionId, () => {}));
    try {
      const receipt = await chat.send("看看这张", {
        images: [{ mime: "image/png", base64: IMAGE_BYTES.toString("base64") }],
      });
      expect(receipt.warnings).toEqual([]);
      // 那一句落在镜像里（那一句的 `user_message` 那一片是异步来的），正文是两段：先文字，随后是刚上去那一张图
      await until(
        () => chat.messages.some((message) => message.id === receipt.messageId),
        "等不到那一句的 `user_message` 那一片",
      );
      const sent = chat.messages.find((message) => message.id === receipt.messageId);
      const sections = sent?.content;
      expect(Array.isArray(sections)).toBe(true);
      const list = Array.isArray(sections) ? sections : [];
      expect(list[0]).toMatchObject({ type: "text", text: "看看这张" });
      const image = list.find((section) => section.type === "image");
      expect(image).toMatchObject({ type: "image" });
      // 那一份素材真在宿主的素材域里（按 id 取得到字节）
      const assetId = image !== undefined && image.type === "image" ? image.assetId : "";
      expect(assetId).not.toBe("");
      const got = await host.api["asset.get"].query({ assetId });
      expect(got.mime).toBe("image/png");
    } finally {
      chat.dispose();
    }
  });

  it("带图的排队条目：预览写「[图片]」，摊开来看不到「[文件]」", async () => {
    const bench = await makeBench(
      // 闸关着，只会有一次请求（那一条压着不动）
      [{ role: "assistant", content: LONG_REPLY, usage: { inputTokens: 3, outputTokens: 2 } }],
      // 切 24 片、每片隔 40ms：第一批关着闸这一段里，它还在吐字，压进去的那一句就排在队里
      { chunks: 24, chunkDelayMs: 40 },
    );
    const host = await openOn(bench);
    const { sessionId } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, sessionId, () => {}));
    try {
      await chat.send(USER_TEXT);
      await until(() => chat.state === "working", "等不到这一轮跑起来");

      // 关输出闸，再投一句带图的：`_inbox` 那一片带的是投递那一刻的正文（一段字 + 一张图），
      // 图那一段线上只有 `{ type: "image", assetId }` 这一种形状
      await chat.gates({ outputPaused: true });
      await chat.send(QUEUED_TEXT, {
        priority: "low",
        images: [{ mime: "image/png", base64: IMAGE_BYTES.toString("base64") }],
      });
      await until(() => chat.inboxPending === 1, "等不到那一条进排队区");

      const item = chat.inbox[0]!;
      expect(item.preview).toBe(`${QUEUED_TEXT} [图片]`);
      // 判旧名字 `image_url` 的症状就是这一句：带上来的图被印成「文件」
      expect(item.preview).not.toContain("文件");
    } finally {
      chat.dispose();
    }
  });
});

/** 镜像里最后一条助手消息（委派那一条也在里面，所以不能拿「第一条助手消息」当回话） */
function lastAssistant(chat: ChatSession): AgentNS.Message | undefined {
  const answers = chat.messages.filter((message) => message.role === "assistant");
  return answers[answers.length - 1];
}

/** 项目文件清单走完那一趟（第一次问可能还在扫）：回的是路径那几格 */
async function listedPaths(chat: ChatSession, query?: string): Promise<string[]> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const listed = await chat.listWorkspaceFiles(query);
    if (listed.state === "ready") return listed.entries.map((entry) => entry.path);
    await sleep(100);
  }
  throw new Error("项目文件清单一直停在 scanning");
}

/** 这一摊上开一摊：临时根下三样位置 + 一台假端点 + 一份能解析出模型的配置 */
async function makeBench(
  script: readonly ScriptTurn[],
  options: { chunks?: number; chunkDelayMs?: number } = {},
): Promise<Bench> {
  const root = await mkdtemp(join(tmpdir(), "ai-zen-cli-session-"));
  const dataRoot = join(root, "data");
  const project = join(root, "project");
  // 这一代的东西在 `<数据根>/v2/` 下（`pathsFor` 是唯一出处），那一层要先建出来
  await mkdir(dirname(pathsFor(dataRoot).configFile), { recursive: true });
  await mkdir(project, { recursive: true });

  const fake = await startFakeLlm({
    port: 0,
    verify: false,
    script,
    ...(options.chunks === undefined ? {} : { chunks: options.chunks }),
    ...(options.chunkDelayMs === undefined ? {} : { chunkDelayMs: options.chunkDelayMs }),
  });
  // 配置写在起宿主之前：`session.create` 要解析一台模型（行 > 定义 > `defaultModel`），解析不出就不落行。
  // `autoTitle` 关掉：起名那一趟会再向模型要一句，而剧本是按次数发的
  // 三份实体住在库里（第二期 2a 之后它们在 `Store` 的三组，`TRD.md` §18.6）：写在 `config.json`
  // 那三个数组里宿主已经不读了
  seedEntities(pathsFor(dataRoot).databaseFile, {
    endpoints: [{ id: "fake", name: "假端点", apiKey: "fake-key", baseUrl: fake.baseUrl }],
    models: [
      { id: "fake-model", name: "假模型", endpointId: "fake", modelName: "fake-model" },
      // 第二台只为了让换模型那一条有可换的东西（同一个假端点，名字不同）
      { id: "fake-model-2", name: "假模型二号", endpointId: "fake", modelName: "fake-model" },
    ],
  });
  // 偏好那一半在 settings.json（`TRD.md` §18.3）：写在 config.json 里宿主已经不读了
  await writeSettingsFile(pathsFor(dataRoot).settingsFile, {
    defaultModel: "fake-model",
    defaultAgent: "default",
    autoTitle: false,
  });

  const bench: Bench = { root, dataRoot, project, fake, hosts: [], chats: [] };
  benches.push(bench);
  return bench;
}

/**
 * 在这一摊上开一条连接（关了也要记账：收尾统一关）。
 *
 * `entry` 显式给：不给的话拉起宿主那一趟读的是本进程的 `argv[1]`，在 vitest 的 fork 里那是 vitest
 * 自己的工作脚本（见文件头）。
 */
async function openOn(bench: Bench): Promise<HostHandles> {
  const host = await openHost({ dataRoot: bench.dataRoot, entry: HOST_CLI });
  bench.hosts.push(host);
  return host;
}

/** 记一笔：收尾要 dispose 掉它（不停流的话，那条 ws 会把进程挂住） */
function openChat(bench: Bench, chat: ChatSession): ChatSession {
  bench.chats.push(chat);
  return chat;
}

/**
 * 建一段会话，**不叫醒**它（这一册第一条要测的正是「打开一段没唤醒的会话」）。
 * 其余几条由 `ChatSession.open` 负责叫醒 —— 那是它的活，不是用例的。
 */
async function createSession(
  host: HostHandles,
  project: string,
): Promise<{ sessionId: string; workspaceId: string }> {
  const { workspace } = await host.api["workspace.ensure"].mutate({ cwd: project });
  const { session } = await host.api["session.create"].mutate({ workspaceId: workspace.id });
  return { sessionId: session.id, workspaceId: workspace.id };
}

/** 镜像里那一条助手消息（一轮只有一条；委派那一栏另有去处） */
function assistantOf(chat: ChatSession): SessionMirrorSnapshot["messages"][number] | undefined {
  return chat.snapshot.messages.find((message) => message.role === "assistant");
}

/**
 * 等到 predicate 成立；超时就把「等的是什么」说出来（不然失败的只是那条迟到的断言）。
 *
 * 环与钟都在台面那一份里（`test-support/clock.ts`）；这一册只是把上限的缺省放宽到 20 秒 —— 它等的
 * 是真宿主 + 假端点跑完一轮，那一轮本来就比一个界面的重绘长得多。
 */
const until = (predicate: () => boolean, what: string, timeoutMs = 20_000): Promise<void> =>
  benchUntil(predicate, what, timeoutMs, 20);

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** 收一摊：dispose 会话 → 关连接 → 杀掉这一份数据根上的宿主、等到真的没了 → 关假端点 → 删临时目录 */
async function dispose(bench: Bench): Promise<void> {
  for (const chat of bench.chats.splice(0)) chat.dispose();
  for (const host of bench.hosts.splice(0)) {
    await host.close().catch(() => {
      // 已经断掉的那一条关起来会失败：用例要测的正是那种状态，收尾不该因此报错
    });
  }
  await untilNoHosts(bench.dataRoot);
  await bench.fake.close();
  await rm(bench.root, { recursive: true, force: true });
  // 收尾自己的断言：这一摊跑完，这一份数据根上不该还有宿主活着（不然 vitest 会挂着不退）
  expect(hostPids(bench.dataRoot)).toEqual([]);
}

/**
 * 等到这一份数据根上真的没有宿主了。
 *
 * 不是「看一眼空了就走」：「看见空的」要连着看见几次才算数 —— `SIGKILL` 之后内核回收那个进程有几毫秒
 * 的浮动，`pgrep` 在那一段里仍认得出它；中途又冒出来一台就再杀一次（这一册里没有任何东西会反复拉起宿主，
 * 所以这个环一定会停）。
 */
async function untilNoHosts(dataRoot: string, timeoutMs = 10_000): Promise<void> {
  const deadline = benchClock.now() + timeoutMs;
  let quiet = 0;
  while (benchClock.now() < deadline) {
    if (hostPids(dataRoot).length === 0) {
      quiet += 1;
      if (quiet >= 4) return;
    } else {
      quiet = 0;
      killHostsAt(dataRoot);
    }
    await benchClock.wait(40);
  }
  throw new Error(`这一份数据根上还有宿主没收掉：「${dataRoot}」（等了 ${timeoutMs}ms）`);
}

/**
 * 一个进程真正的命令行（`argv[0]` 是可执行文件）。
 *
 * 读 `/proc`：那是内核手里那一份 —— `openHost` 交回的把手不带子进程句柄（拉起来的那一台不归调用方
 * 管），所以「拉起的到底是哪一份」只能从这个进程自己身上读。别的平台没有 `/proc`，退回 `ps -o args=`。
 */
function launchArgs(pid: number): string[] {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8")
      .split("\0")
      .filter((part) => part.length > 0);
  } catch {
    const out = execFileSync("ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8" });
    return out.trim().split(/\s+/);
  }
}

/** 这一份数据根上还活着的宿主 pid：认 `--ai-zen-dir <这一份>` 那一格，别的数据根不算 */
function hostPids(dataRoot: string): number[] {
  try {
    const out = execFileSync("pgrep", ["-f", "--", `--ai-zen-dir ${dataRoot}`], {
      encoding: "utf8",
    });
    return out
      .split("\n")
      .map((line) => Number(line.trim()))
      .filter((pid) => Number.isInteger(pid) && pid > 0)
      .sort((left, right) => left - right);
  } catch {
    // `pgrep` 一条都没找到时以 1 退出：那正是「一台都没有」
    return [];
  }
}

function killHostsAt(dataRoot: string): void {
  for (const pid of hostPids(dataRoot)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // 已经退了
    }
  }
}
