/**
 * 会话动作层的用例：真起一台宿主、真起一台假端点，协议那一层一格都不 mock。
 *
 * 七条，对的是七个动作（打开 / 投递 / 停 / 两道闸 / 撤回 / 代价与删除 / 交接与起名）。每条都断言到格：
 * 镜像里那一格的取值、回执里那个数、宿主那一侧读回来的那一行 —— 不是「拿到了一个对象」。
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
 * - 取消与两道闸那两条要「跑到一半」，所以正文长一点、`chunks` 多切几片：正文一口气全到的话，`cancel()`
 *   到的时候这一轮早就收完了。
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
import { join } from "node:path";

import { startFakeLlm } from "@ai-zen/fake-llm";
import type { FakeLlm, ScriptTurn } from "@ai-zen/fake-llm";
import { pathsFor } from "@ai-zen/agents-sdk/host";
import { afterEach, describe, expect, it } from "vitest";

import { openHost } from "./server-client/index.js";
import type { HostHandles, SessionMirrorSnapshot } from "./server-client/index.js";
import { ChatSession } from "./session.js";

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
    expect(before.messages).toEqual([]);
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
      const receipt = await chat.push(USER_TEXT);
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
      const receipt = await chat.push(USER_TEXT);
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
    const bench = await makeBench(
      [{ role: "assistant", content: LONG_REPLY, usage: { inputTokens: 3, outputTokens: 2 } }],
      // 一次请求的正文切 24 片、每片之间隔 40ms：不然那一轮在 `cancel()` 到达之前就收完了
      { chunks: 24, chunkDelayMs: 40 },
    );
    const host = await openOn(bench);
    const { sessionId } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, sessionId, () => {}));
    try {
      await chat.push("数一数");
      await until(() => chat.snapshot.status?.state === "running", "等不到这一轮跑起来");
      await chat.cancel();
      await until(() => chat.snapshot.status?.state === "idle", "等不到收尾那一片 idle");

      // 收尾那一片说的是「调用方叫停的」，不是「它自己出错了」
      expect(chat.snapshot.status).toEqual({ state: "idle", stopReason: "cancelled" });
      // 那一条消息自己的判定：被中断
      expect(assistantOf(chat)?.status).toBe("abort");
      // 中断顺带关掉输出闸（宿主那一侧的口径：掐掉这一轮之后不自动往下取）
      expect(chat.snapshot.outputPaused).toBe(true);
    } finally {
      chat.dispose();
    }
  });

  it("两道闸：输出闸关着时投进去的那一句不跑，continue 之后它才跑起来", async () => {
    const bench = await makeBench([REPLY_TURN]);
    const host = await openOn(bench);
    const { sessionId } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, sessionId, () => {}));
    try {
      await chat.gates({ outputPaused: true });
      // 回执那一份视图已经折进镜像：不必等 `_paused` 那一片（闸本来关着时它也不会来）
      expect(chat.snapshot.outputPaused).toBe(true);
      expect(chat.snapshot.inputPaused).toBe(false);

      await chat.push(USER_TEXT);
      // 给它足够长的时间真跑一遍：假端点那一条请求是当场答的，跑起来了几十毫秒内就有回话
      await sleep(900);
      expect(chat.snapshot.messages.some((message) => message.role === "assistant")).toBe(false);
      // 它没被丢掉，只是排在队里
      expect(chat.snapshot.inbox).toHaveLength(1);
      // 一次请求都没发出去：闸关着是不取新活，不是「取走了再拦住」
      expect(bench.fake.requests).toHaveLength(0);

      await chat.continue();
      expect(chat.snapshot.outputPaused).toBe(false);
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
      await chat.push(USER_TEXT);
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

      await until(
        () => chat.snapshot.messages.length === before.length - rewound.removed,
        "等不到 `_message_removed` 把那几条摘掉",
      );
      // 剩下的只有那条系统提示词：用户那句话与它换来的回话都没了
      expect(chat.snapshot.messages.map((message) => message.role)).toEqual(["system"]);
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
      await chat.push(USER_TEXT);
      await until(() => assistantOf(chat)?.status === "completed", "等不到那一条定稿的回话");

      const history = await host.api["session.history"].query({ sessionId });
      const cost = await chat.cost();
      // 账上只记有身份、落了库的那几条：那条系统提示词不落库（镜像里那份历史带着它），工具消息也不落库
      expect(cost.messages).toBe(history.messages.filter((m) => m.role !== "system").length);
      expect(cost.messages).toBe(2);
      expect(cost.assets).toBe(0);

      const removed = await chat.remove();
      expect(removed).toEqual({ messages: 2, assets: 0, inbox: 0, sessions: 1 });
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
      await chat.push(USER_TEXT);
      await until(() => assistantOf(chat)?.status === "completed", "等不到那一条定稿的回话");

      expect((await chat.handoffStatus()).handingOff).toBe(false);
      const started = await chat.handoffStart({ kind: "document", mode: "summary" });
      expect(started.sessionId).toBe(sessionId);

      // 交接是一整次模型调用：轮询到「去过 true、又回到 false」，上界给足（假端点是当场答的）
      const seen: boolean[] = [];
      await until(
        () => {
          seen.push(chat.snapshot.handingOff);
          return seen.includes(true) && chat.snapshot.handingOff === false;
        },
        "等不到 handingOff 一去一回",
        30_000,
      );
      expect(seen).toContain(true);
      expect(chat.snapshot.handingOff).toBe(false);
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
});

/** 这一摊上开一摊：临时根下三样位置 + 一台假端点 + 一份能解析出模型的配置 */
async function makeBench(
  script: readonly ScriptTurn[],
  options: { chunks?: number; chunkDelayMs?: number } = {},
): Promise<Bench> {
  const root = await mkdtemp(join(tmpdir(), "ai-zen-cli-session-"));
  const dataRoot = join(root, "data");
  const project = join(root, "project");
  await mkdir(dataRoot, { recursive: true });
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
  await writeFile(
    join(dataRoot, "config.json"),
    JSON.stringify(
      {
        endpoints: [{ id: "fake", name: "假端点", apiKey: "fake-key", baseUrl: fake.baseUrl }],
        models: [
          { id: "fake-model", name: "假模型", endpointId: "fake", modelName: "fake-model" },
          // 第二台只为了让换模型那一条有可换的东西（同一个假端点，名字不同）
          { id: "fake-model-2", name: "假模型二号", endpointId: "fake", modelName: "fake-model" },
        ],
        defaultModel: "fake-model",
        defaultAgent: "default",
        autoTitle: false,
      },
      null,
      2,
    ),
  );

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

/** 等到 predicate 成立；超时就把「等的是什么」说出来（不然失败的只是那条迟到的断言） */
async function until(predicate: () => boolean, what: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(20);
  }
  throw new Error(`${what}（等了 ${timeoutMs}ms）`);
}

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
  const deadline = Date.now() + timeoutMs;
  let quiet = 0;
  while (Date.now() < deadline) {
    if (hostPids(dataRoot).length === 0) {
      quiet += 1;
      if (quiet >= 4) return;
    } else {
      quiet = 0;
      killHostsAt(dataRoot);
    }
    await sleep(40);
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
