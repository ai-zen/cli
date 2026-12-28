import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startFakeLlm } from "@ai-zen/fake-llm";
import type { FakeLlm, ScriptTurn } from "@ai-zen/fake-llm";
import type { AgentNS } from "@ai-zen/agents-core";
import { pathsFor } from "@ai-zen/agents-sdk";
import { afterEach, describe, expect, it } from "vitest";

import { openHost } from "./server-client/index.js";
import type { HostHandles, SessionMirrorSnapshot } from "./server-client/index.js";
import { ChatSession } from "./session.js";
import { benchClock, until as benchUntil } from "./test-support/clock.js";
import { seedEntities } from "./test-support/entities.js";
import { writeSettingsFile } from "./test-support/settings.js";

const HOST_CLI = createRequire(import.meta.url).resolve("@ai-zen/agents-host");

const REPLY = "假答复：这一句来自假端点";
const USER_TEXT = "你好，宿主";
const LONG_REPLY = "数数。".repeat(80);
const DOCUMENT = `# 交接文档\n\n${"这一段做完了什么、接下来该做什么，都写在这里。\n".repeat(12)}`;
const TITLE = "假会话名";
const USER_NAME = "用户起的名字";
const QUEUED_TEXT = "压着的那一句";
const IMAGE_BYTES = Buffer.from("假装这是一张图", "utf-8");
const AGAIN_TEXT = "叫醒之后再说一句";

const REPLY_TURN: ScriptTurn = {
  role: "assistant",
  content: REPLY,
  usage: { inputTokens: 3, outputTokens: 2 },
};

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
    const { session_id } = await createSession(host, bench.project);

    const launched = launchArgs(
      (JSON.parse(await readFile(pathsFor(bench.dataRoot).hostFile, "utf8")) as { pid: number })
        .pid,
    );
    expect(launched[0]).toBe(process.execPath);
    expect(launched[1]).toBe(HOST_CLI);
    expect(launched[2]).toBe("app");
    expect(launched).not.toContain(process.argv[1]);

    const before = await host.client.session.open.query({ session_id });
    expect(before.session.alive).toBe(false);
    expect(before.messages.map((message) => message.role)).toEqual(["system", "system"]);
    expect(before.messages[0]?.source).toEqual({ kind: "system", label: "助手定义" });
    expect(before.messages[1]?.hidden).toBe(true);
    expect(before.messages[1]?.source).toEqual({ kind: "system", label: "记忆" });
    expect(before.messages.filter((message) => message.role !== "system")).toEqual([]);
    expect(before.inbox).toEqual([]);

    const snapshots: SessionMirrorSnapshot[] = [];
    const chat = await openChat(
      bench,
      await ChatSession.open(host, session_id, (s) => snapshots.push(s)),
    );
    try {
      expect(chat.session_id).toBe(session_id);
      expect(chat.snapshot.session?.id).toBe(session_id);
      expect(chat.snapshot.messages.filter((message) => message.role !== "system")).toEqual([]);
      expect(chat.snapshot.inbox).toEqual([]);
      expect(chat.snapshot.alive).toBe(true);

      const receipt = await chat.send(USER_TEXT);
      expect(receipt.session_id).toBe(session_id);
      await until(
        () => assistantOf(chat)?.status === "completed",
        "投进去之后等不到那一条定稿的回话",
      );
      expect(assistantOf(chat)?.content).toBe(REPLY);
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
    const { session_id } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, session_id, () => {}));
    try {
      const receipt = await chat.send(USER_TEXT);
      await until(() => assistantOf(chat)?.status === "completed", "等不到那一条定稿的回话");

      const history = await host.client.session.history.query({ session_id });
      expect(chat.snapshot.messages.map((message) => message.id)).toEqual(
        history.messages.map((message) => message.id),
      );
      expect(chat.snapshot.messages.find((message) => message.role === "user")?.id).toBe(
        receipt.message_id,
      );
      expect(
        chat.snapshot.messages.find((message) => message.id === receipt.message_id)?.content,
      ).toBe(USER_TEXT);
      expect(chat.snapshot.status).toEqual({ state: "idle", stopReason: "end_turn" });
      expect(chat.snapshot.output_paused).toBe(false);
    } finally {
      chat.dispose();
    }
  });

  it("取消：跑到一半按下停，收尾是 idle + cancelled，那一条消息的 status 是 abort（镜像里读得到）", async () => {
    const bench = await makeBench([REPLY_TURN]);
    bench.fake.hold(true);
    const host = await openOn(bench);
    const { session_id } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, session_id, () => {}));
    try {
      await chat.send("数一数");
      await until(() => chat.status?.state === "working", "等不到这一轮跑起来");
      await until(() => bench.fake.requests.length === 1, "等不到那一条请求到端点");
      await chat.abort();
      await until(() => chat.status?.state === "idle", "等不到收尾那一片 idle");

      expect(chat.status).toEqual({ state: "idle", stopReason: "cancelled" });
      expect(assistantOf(chat)?.status).toBe("abort");
      await until(() => chat.output_paused === true, "等不到输出闸关上那一片");
    } finally {
      bench.fake.hold(false);
      chat.dispose();
    }
  });

  it("两道闸：输出闸关着时投进去的那一句不跑，resumeInboxOutput 之后它才跑起来", async () => {
    const bench = await makeBench([REPLY_TURN]);
    const host = await openOn(bench);
    const { session_id } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, session_id, () => {}));
    try {
      await chat.gates({ output_paused: true });
      expect(chat.output_paused).toBe(true);
      expect(chat.input_paused).toBe(false);

      await chat.send(USER_TEXT);
      await sleep(900);
      expect(chat.snapshot.messages.some((message) => message.role === "assistant")).toBe(false);
      expect(chat.snapshot.inbox).toHaveLength(1);
      expect(bench.fake.requests).toHaveLength(0);

      await chat.resumeInboxOutput();
      expect(chat.output_paused).toBe(false);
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
    const { session_id } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, session_id, () => {}));
    try {
      await chat.send(USER_TEXT);
      await until(() => assistantOf(chat)?.status === "completed", "等不到那一条定稿的回话");

      const before = chat.snapshot.messages;
      const at = before.findIndex((message) => message.role === "user");
      expect(at).toBeGreaterThanOrEqual(0);
      const userMessage = before[at]!;
      const span = before.length - at;

      const rewound = await chat.rewind(userMessage.id);
      expect(rewound.content).toBe(USER_TEXT);
      expect(rewound.removed).toBe(span);
      expect(rewound.asset_ids).toEqual([]);

      await until(
        () => chat.snapshot.messages.length === before.length - rewound.removed,
        "等不到 `_message_removed` 把那几条摘掉",
      );
      expect(chat.snapshot.messages.map((message) => message.role)).toEqual(["system", "system"]);
    } finally {
      chat.dispose();
    }
  });

  it("代价与删除：cost 的 messages 是账上那几条，remove 之后 session.list 里没有它", async () => {
    const bench = await makeBench([REPLY_TURN]);
    const host = await openOn(bench);
    const { session_id } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, session_id, () => {}));
    try {
      await chat.send(USER_TEXT);
      await until(() => assistantOf(chat)?.status === "completed", "等不到那一条定稿的回话");

      const history = await host.client.session.history.query({ session_id });
      const cost = await chat.cost();
      expect(cost.message_count).toBe(history.messages.length);
      expect(cost.message_count).toBe(4);
      expect(cost.asset_count).toBe(0);

      const removed = await chat.remove();
      expect(removed).toEqual({
        message_count: 4,
        asset_count: 0,
        inbox_count: 0,
        session_count: 1,
      });
      const listed = await host.client.session.list.query({});
      expect(listed.sessions.map((row) => row.id)).not.toContain(session_id);
      expect(listed.sessions).toEqual([]);
    } finally {
      chat.dispose();
    }
  });

  it("素材与换模型：一份上去了、一份太重收成 warning，换模型之后镜像里那一行跟着换", async () => {
    const bench = await makeBench([REPLY_TURN]);
    const host = await openOn(bench);
    const { session_id } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, session_id, () => {}));
    try {
      const uploaded = await chat.upload([
        { name: "小的.txt", mime: "text/plain", bytes: Buffer.from("你好", "utf-8") },
        {
          name: "大的.bin",
          mime: "application/octet-stream",
          bytes: Buffer.alloc(5 * 1024 * 1024),
        },
        { name: "又一份.txt", mime: "text/plain", bytes: Buffer.from("还在", "utf-8") },
      ]);
      expect(uploaded.assets.map((asset) => asset.name)).toEqual(["小的.txt", "又一份.txt"]);
      expect(uploaded.warnings).toHaveLength(1);
      expect(uploaded.warnings[0]).toContain("大的.bin");
      expect(uploaded.warnings[0]).toContain("4MB");

      await chat.setModel({ model_id: "fake-model-2" });
      expect(chat.snapshot.session?.model_id).toBe("fake-model-2");
      expect(chat.snapshot.alive).toBe(true);
      expect(chat.snapshot.output_paused).toBe(false);
      const reopened = await host.client.session.open.query({ session_id });
      expect(reopened.session.model_id).toBe("fake-model-2");
    } finally {
      chat.dispose();
    }
  });

  it("交接与起名：handing_off 起手是 false、跑一趟中回过 true 再回 false，名字能被 retitle 换掉", async () => {
    const bench = await makeBench([
      REPLY_TURN,
      { role: "assistant", content: DOCUMENT },
      { role: "assistant", content: TITLE },
    ]);
    const host = await openOn(bench);
    const { session_id } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, session_id, () => {}));
    try {
      await chat.send(USER_TEXT);
      await until(() => assistantOf(chat)?.status === "completed", "等不到那一条定稿的回话");

      expect((await chat.handoffStatus()).handing_off).toBe(false);
      expect(chat.handoffSince).toBeNull();
      const started = await chat.handoffStart({ kind: "document", mode: "summary" });
      expect(started.id).toBe(session_id);

      const seen: boolean[] = [];
      const since: (number | null)[] = [];
      await until(
        () => {
          seen.push(chat.handing_off);
          since.push(chat.handoffSince);
          return seen.includes(true) && chat.handing_off === false && chat.handoffSince === null;
        },
        "等不到 handing_off 一去一回",
        30_000,
      );
      expect(seen).toContain(true);
      expect(chat.handing_off).toBe(false);
      expect(chat.snapshot.handing_off).toBe(false);
      const during = since.filter((at): at is number => typeof at === "number");
      expect(during.length).toBeGreaterThan(0);
      expect(Math.abs(during[0]! - Date.now())).toBeLessThan(60_000);
      expect(chat.handoffSince).toBeNull();
      expect((await chat.handoffStatus()).handing_off).toBe(false);

      const { notices } = await host.client.notice.list.query({ session_id });
      expect(notices.map((notice) => notice.code)).toContain("handoff-document");

      const titled = await chat.retitle();
      expect(titled.name).toBe(TITLE);
      expect(chat.snapshot.session?.name).toBe(TITLE);
      expect(chat.snapshot.session?.name_source).toBe("auto");

      await host.client.session.rename.mutate({ session_id, name: USER_NAME });
      const reopened = await host.client.session.open.query({ session_id });
      expect(reopened.session.name).toBe(USER_NAME);
      expect(reopened.session.name_source).toBe("user");
    } finally {
      chat.dispose();
    }
  });

  it("读口逐格：打开之后每一格都等于宿主那一份，一轮之后状态、用量、那条在等的回话都跟着动", async () => {
    const bench = await makeBench([REPLY_TURN]);
    const host = await openOn(bench);
    const { session_id, workspace_id } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, session_id, () => {}));
    try {
      const opened = await host.client.session.open.query({ session_id });
      expect(chat.view?.id).toBe(session_id);
      expect(chat.name).toBe(opened.session.name);
      expect(chat.name_source).toBe(opened.session.name_source);
      expect(chat.pinned).toBe(opened.session.pinned);
      expect(chat.model_id).toBe(opened.session.model_id);
      expect(chat.model_id).toBe("fake-model");
      expect(chat.reasoning_level).toBe(opened.session.reasoning_level);
      expect(chat.agent_id).toBe(opened.session.agent_id);
      expect(chat.workspace_id).toBe(workspace_id);
      expect(chat.created_at).toBe(opened.session.created_at);
      expect(chat.alive).toBe(true);
      expect(chat.state).toBe("idle");
      expect(chat.handing_off).toBe(false);
      expect(chat.input_paused).toBe(false);
      expect(chat.output_paused).toBe(false);
      expect(chat.inbox).toEqual([]);
      expect(chat.inboxPending).toBe(0);
      expect(chat.forms).toEqual([]);
      expect(chat.total_tokens).toBeNull();
      expect(chat.last_tokens).toBeNull();
      expect(chat.opened_message_id).toBeNull();

      await chat.send(USER_TEXT);
      await chat.waitForReply();
      const answer = lastAssistant(chat);
      expect(answer?.status).toBe("completed");
      expect(answer?.content).toBe(REPLY);

      const history = await host.client.session.history.query({ session_id });
      expect(chat.messages.map((message) => message.id)).toEqual(
        history.messages.map((message) => message.id),
      );
      const row = (await host.client.session.list.query({ workspace_id })).sessions.find(
        (item) => item.id === session_id,
      );
      expect(chat.name).toBe(row?.name);
      expect(chat.model_id).toBe(row?.model_id);
      expect(chat.updated_at).toBe(opened.session.updated_at);
      expect(row?.updated_at).toBeGreaterThanOrEqual(opened.session.updated_at);
      expect(chat.status).toEqual({ state: "idle", stopReason: "end_turn" });
      expect(chat.state).toBe("idle");
      const used = answer?.usage?.total_tokens;
      expect(typeof used).toBe("number");
      expect(chat.last_tokens).toBe(used);
      expect(chat.total_tokens).toBe(used);
      expect(chat.opened_message_id).toBe(answer?.id);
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
      { chunks: 24, chunkDelayMs: 40 },
    );
    const host = await openOn(bench);
    const { session_id } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, session_id, () => {}));
    try {
      expect(chat.state).toBe("idle");

      await chat.send("数一数");
      await until(() => chat.state === "working", "等不到这一轮跑起来");

      await chat.gates({ output_paused: true });
      const queued = await chat.send(QUEUED_TEXT, { priority: "low", source: "background" });

      await until(() => chat.status?.state === "pending", "等不到流上那一片 pending", 30_000);
      expect(chat.state).toBe("pending");
      expect(chat.inboxPending).toBe(1);
      const item = chat.inbox[0]!;
      expect(item.message_id).toBe(queued.message_id);
      expect(item.priority).toBe("low");
      expect(item.source).toEqual({ kind: "system", label: "background" });
      expect(item.preview).toBe(QUEUED_TEXT);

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

  it("改名、置顶、清排队区：三格都落到过程上，镜像里那一行跟着换", async () => {
    const bench = await makeBench([REPLY_TURN]);
    const host = await openOn(bench);
    const { session_id } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, session_id, () => {}));
    try {
      await chat.rename(USER_NAME);
      expect(chat.name).toBe(USER_NAME);
      expect(chat.name_source).toBe("user");
      expect((await host.client.session.open.query({ session_id })).session.name).toBe(USER_NAME);

      await chat.pin(true);
      expect(chat.pinned).toBe(true);
      await chat.pin();
      expect(chat.pinned).toBe(false);

      await chat.gates({ output_paused: true });
      await chat.send(USER_TEXT, { priority: "low" });
      await until(() => chat.inboxPending === 1, "等不到那一条进排队区");
      expect(await chat.clearInbox()).toBe(1);
      await until(() => chat.inboxPending === 0, "等不到清排队区那一片 `_inbox`");
      expect((await host.client.session.inbox.query({ session_id })).entries).toEqual([]);
    } finally {
      chat.dispose();
    }
  });

  it("刷新项目、列文件：两条都不写这一段，回执原样交回；读清单那一条回的是宿主那一份", async () => {
    const bench = await makeBench([REPLY_TURN]);
    await writeFile(join(bench.project, "hello.txt"), "只有一行\n", "utf-8");
    const host = await openOn(bench);
    const { session_id, workspace_id } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, session_id, () => {}));
    try {
      const reloaded = await chat.reload();
      expect(reloaded.workspace_id).toBe(workspace_id);
      expect(reloaded.live).toBe(true);
      expect(Array.isArray(reloaded.not_refreshed)).toBe(true);
      expect(chat.messages.filter((message) => message.role !== "system")).toEqual([]);
      expect(chat.alive).toBe(true);

      const files = await listedPaths(chat);
      expect(files).toContain("hello.txt");
      const first = (await chat.listWorkspaceFiles()).entries.find(
        (entry) => entry.path === "hello.txt",
      );
      expect(first?.name).toBe("hello.txt");
      expect(first?.kind).toBe("file");
      expect(await listedPaths(chat, "hello")).toContain("hello.txt");
      expect(await listedPaths(chat, "找不到的那一段")).toEqual([]);
    } finally {
      chat.dispose();
    }
  });

  it("关掉再叫醒：流收场之后那几格是空的，叫醒把行、历史与那一条流一起接回来", async () => {
    const bench = await makeBench([REPLY_TURN, REPLY_TURN]);
    const host = await openOn(bench);
    const { session_id } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, session_id, () => {}));
    try {
      await chat.send(USER_TEXT);
      await until(() => lastAssistant(chat)?.status === "completed", "等不到那一条定稿的回话");

      await chat.close();
      await until(() => chat.alive === false, "等不到关掉那一片 `_session`");
      expect(chat.state).toBeNull();
      expect(chat.output_paused).toBeNull();
      await expect(chat.send(AGAIN_TEXT)).rejects.toMatchObject({
        data: { hostCode: "session-missing" },
      });

      await chat.wake();
      expect(chat.alive).toBe(true);
      expect(chat.state).toBe("idle");
      expect(chat.messages.some((message) => message.content === USER_TEXT)).toBe(true);
      await chat.send(AGAIN_TEXT);
      await until(
        () => chat.messages.filter((message) => message.role === "assistant").length === 2,
        "叫醒之后等不到第二条定稿的回话",
      );
    } finally {
      chat.dispose();
    }
  });

  it("带图的 send：一点文字加一张图投出去，正文是「文字一段、图一段」，图那一格带的是 asset_id", async () => {
    const bench = await makeBench([REPLY_TURN]);
    const host = await openOn(bench);
    const { session_id } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, session_id, () => {}));
    try {
      const receipt = await chat.send("看看这张", {
        images: [{ mime: "image/png", base64: IMAGE_BYTES.toString("base64") }],
      });
      expect(receipt.warnings).toEqual([]);
      await until(
        () => chat.messages.some((message) => message.id === receipt.message_id),
        "等不到那一句的 `user_message` 那一片",
      );
      const sent = chat.messages.find((message) => message.id === receipt.message_id);
      const sections = sent?.content;
      expect(Array.isArray(sections)).toBe(true);
      const list = Array.isArray(sections) ? sections : [];
      expect(list[0]).toMatchObject({ type: "text", text: "看看这张" });
      const image = list.find((section) => section.type === "image");
      expect(image).toMatchObject({ type: "image" });
      const asset_id = image !== undefined && image.type === "image" ? image.asset_id : "";
      expect(asset_id).not.toBe("");
      const got = await host.client.asset.get.query({ asset_id });
      expect(got.mime).toBe("image/png");
    } finally {
      chat.dispose();
    }
  });

  it("带图的排队条目：预览写「[图片]」，摊开来看不到「[文件]」", async () => {
    const bench = await makeBench(
      [{ role: "assistant", content: LONG_REPLY, usage: { inputTokens: 3, outputTokens: 2 } }],
      { chunks: 24, chunkDelayMs: 40 },
    );
    const host = await openOn(bench);
    const { session_id } = await createSession(host, bench.project);
    const chat = await openChat(bench, await ChatSession.open(host, session_id, () => {}));
    try {
      await chat.send(USER_TEXT);
      await until(() => chat.state === "working", "等不到这一轮跑起来");

      await chat.gates({ output_paused: true });
      await chat.send(QUEUED_TEXT, {
        priority: "low",
        images: [{ mime: "image/png", base64: IMAGE_BYTES.toString("base64") }],
      });
      await until(() => chat.inboxPending === 1, "等不到那一条进排队区");

      const item = chat.inbox[0]!;
      expect(item.preview).toBe(`${QUEUED_TEXT} [图片]`);
      expect(item.preview).not.toContain("文件");
    } finally {
      chat.dispose();
    }
  });
});

function lastAssistant(chat: ChatSession): AgentNS.Message | undefined {
  const answers = chat.messages.filter((message) => message.role === "assistant");
  return answers[answers.length - 1];
}

async function listedPaths(chat: ChatSession, query?: string): Promise<string[]> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const listed = await chat.listWorkspaceFiles(query);
    if (listed.state === "ready") return listed.entries.map((entry) => entry.path);
    await sleep(100);
  }
  throw new Error("项目文件清单一直停在 scanning");
}

async function makeBench(
  script: readonly ScriptTurn[],
  options: { chunks?: number; chunkDelayMs?: number } = {},
): Promise<Bench> {
  const root = await mkdtemp(join(tmpdir(), "ai-zen-cli-session-"));
  const dataRoot = join(root, "data");
  const project = join(root, "project");
  await mkdir(pathsFor(dataRoot).generationDir, { recursive: true });
  await mkdir(project, { recursive: true });

  const fake = await startFakeLlm({
    port: 0,
    verify: false,
    script,
    ...(options.chunks === undefined ? {} : { chunks: options.chunks }),
    ...(options.chunkDelayMs === undefined ? {} : { chunkDelayMs: options.chunkDelayMs }),
  });
  seedEntities(pathsFor(dataRoot).databaseFile, {
    endpoints: [{ id: "fake", name: "假端点", api_key: "fake-key", base_url: fake.baseUrl }],
    models: [
      { id: "fake-model", name: "假模型", endpoint_id: "fake", model_name: "fake-model" },
      { id: "fake-model-2", name: "假模型二号", endpoint_id: "fake", model_name: "fake-model" },
    ],
  });
  await writeSettingsFile(pathsFor(dataRoot).settingsFile, {
    default_model: "fake-model",
    default_agent: "default",
    auto_title: false,
  });

  const bench: Bench = { root, dataRoot, project, fake, hosts: [], chats: [] };
  benches.push(bench);
  return bench;
}

async function openOn(bench: Bench): Promise<HostHandles> {
  const host = await openHost({ dataRoot: bench.dataRoot, entry: HOST_CLI });
  bench.hosts.push(host);
  return host;
}

function openChat(bench: Bench, chat: ChatSession): ChatSession {
  bench.chats.push(chat);
  return chat;
}

async function createSession(
  host: HostHandles,
  project: string,
): Promise<{ session_id: string; workspace_id: string }> {
  const { workspace } = await host.client.workspace.ensure.mutate({ cwd: project });
  const { session } = await host.client.session.create.mutate({ workspace_id: workspace.id });
  return { session_id: session.id, workspace_id: workspace.id };
}

function assistantOf(chat: ChatSession): SessionMirrorSnapshot["messages"][number] | undefined {
  return chat.snapshot.messages.find((message) => message.role === "assistant");
}

const until = (predicate: () => boolean, what: string, timeoutMs = 20_000): Promise<void> =>
  benchUntil(predicate, what, timeoutMs, 20);

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function dispose(bench: Bench): Promise<void> {
  for (const chat of bench.chats.splice(0)) chat.dispose();
  for (const host of bench.hosts.splice(0)) {
    await host.close().catch(() => {});
  }
  await untilNoHosts(bench.dataRoot);
  await bench.fake.close();
  await rm(bench.root, { recursive: true, force: true });
  expect(hostPids(bench.dataRoot)).toEqual([]);
}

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
    return [];
  }
}

function killHostsAt(dataRoot: string): void {
  for (const pid of hostPids(dataRoot)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
}
