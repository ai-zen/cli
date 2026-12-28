import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startFakeLlm } from "@ai-zen/fake-llm";
import type { FakeLlm } from "@ai-zen/fake-llm";
import { pathsFor } from "@ai-zen/agents-sdk";
import { localToken } from "@ai-zen/agents-sdk/server-client";
import type { SessionUpdateFrame, SessionWatchFrame } from "@ai-zen/agents-sdk";
import { getUntypedClient, isTRPCClientError } from "@ai-zen/agents-sdk/server-client";
import { afterEach, describe, expect, it } from "vitest";

import { openHost } from "./connection.js";
import type { HostHandles } from "./connection.js";
import { SessionListMirror, SessionMirror } from "./mirror.js";
import type { SessionOpenView } from "./mirror.js";
import { ChatSession } from "../session.js";
import { benchClock, until } from "../test-support/clock.js";
import { seedEntities } from "../test-support/entities.js";
import { writeSettingsFile } from "../test-support/settings.js";

const HOST_CLI = createRequire(import.meta.url).resolve("@ai-zen/agents-host");

const REPLY = "假答复：这一句来自假端点";
const USER_TEXT = "你好，宿主";

interface Bench {
  readonly root: string;
  readonly dataRoot: string;
  readonly project: string;
  readonly fake: FakeLlm;
  readonly hosts: HostHandles[];
}

const benches: Bench[] = [];

const empties: string[] = [];

afterEach(async () => {
  for (const bench of benches.splice(0).reverse()) await dispose(bench);
  for (const dir of empties.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function freshDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ai-zen-cli-empty-"));
  empties.push(dir);
  return dir;
}

describe("连接层", () => {
  it("冷启动：空的数据根里 openHost 拉起一台宿主，session.list 交回空表，发现文件写了、pid 活着", async () => {
    const bench = await makeBench();
    const host = await openOn(bench);

    const listed = await host.client.session.list.query({});
    expect(listed.sessions).toEqual([]);

    const info = JSON.parse(await readFile(pathsFor(bench.dataRoot).hostFile, "utf8")) as {
      pid: number;
      url: string;
      dataRoot: string;
    };
    expect(info.url).toBe(host.url);
    expect(info.dataRoot).toBe(bench.dataRoot);
    expect(() => process.kill(info.pid, 0)).not.toThrow();
    expect(hostPids(bench.dataRoot)).toEqual([info.pid]);

    const launched = launchArgs(info.pid);
    expect(launched[0]).toBe(process.execPath);
    expect(launched[1]).toBe(HOST_CLI);
    expect(launched[2]).toBe("app");
    expect(launched).not.toContain(process.argv[1]);
  });

  it("同一个数据根再开一次：连的是同一台（url 相同），这台机器上还是只有那一台宿主", async () => {
    const bench = await makeBench();
    const first = await openOn(bench);
    const running = hostPids(bench.dataRoot);
    expect(running).toHaveLength(1);

    const second = await openOn(bench);
    expect(second.url).toBe(first.url);
    expect(hostPids(bench.dataRoot)).toEqual(running);
  });

  it("模块表那一组是静态全传的：四颗模块上的过程名都在调用口上（它们都不在核心表里）", async () => {
    const bench = await makeBench();
    const host = await openOn(bench);
    expect(typeof host.client.handoff.start.mutate).toBe("function");
    expect(typeof host.client.session.updateThresholds.mutate).toBe("function");
    expect(typeof host.client.mcp.servers.list.query).toBe("function");
    expect(typeof host.client.upgrades.upgrade.mutate).toBe("function");
  });

  it("握手快照留在交回的那两格上：这一台装了哪几颗、认得哪些名字（传了全集就得看快照）", async () => {
    const bench = await makeBench();
    const host = await openOn(bench);
    for (const name of ["handoff", "guard", "mcp", "upgrades"]) {
      expect(host.modules).toContain(name);
    }
    expect(host.procedures).toContain("handoff.start");
    expect(host.procedures).toContain("session.updateThresholds");
    expect(host.procedures).toContain("mcp.servers.list");
    expect(host.procedures).toContain("upgrades.upgrade");
    expect(host.procedures).toContain("session.list");
  });

  it("传多了的代价只是一句 procedure-missing：宿主没有那个名字时是一句明确的失败，不是静默", async () => {
    const bench = await makeBench();
    const host = await openOn(bench);
    const error = await getUntypedClient(host.client)
      .query("mcp.servers.没这一条", {})
      .then(
        () => undefined,
        (cause: unknown) => cause,
      );
    expect(isTRPCClientError(error)).toBe(true);
    expect((error as { data: { hostCategory: string } }).data.hostCategory).toBe("not-found");
    expect((error as { data: { hostCode: string } }).data.hostCode).toBe("procedure-missing");
  });

  it("说一句话：收到整条 user_message、整条 agent_message（正文就是假端点回的那句），state_update 有 working 与 idle", async () => {
    const bench = await makeBench();
    const host = await openOn(bench);
    const turn = await runTurn(host.client, bench.project);

    const updates = turn.frames.map((frame) => frame.update);
    const said = updates.find((update) => update.sessionUpdate === "user_message");
    expect(said?.sessionUpdate === "user_message" ? said.message : undefined).toMatchObject({
      content: USER_TEXT,
      role: "user",
    });

    const replies = updates
      .flatMap((update) => (update.sessionUpdate === "agent_message" ? [update.message] : []))
      .filter((message) => message.role === "assistant");
    const assistantId = replies[0]?.id;
    expect(assistantId).toBeDefined();
    const final = replies.filter((message) => message.id === assistantId).at(-1);
    expect(final).toMatchObject({ content: REPLY, status: "completed" });

    const states = updates.flatMap((update) =>
      update.sessionUpdate === "state_update" ? [update.state] : [],
    );
    expect(states).toContain("working");
    expect(states).toContain("idle");
    const idle = updates.findLast(
      (update) => update.sessionUpdate === "state_update" && update.state === "idle",
    );
    expect(idle?.sessionUpdate === "state_update" ? idle.stopReason : undefined).toBe("end_turn");
  });

  it("`--server` 那条路：给地址就是按地址连那一台（不发现、不拉第二台），`mode` 是 `remote`", async () => {
    const bench = await makeBench();
    const local = await openOn(bench);
    const running = hostPids(bench.dataRoot);

    const remote = await openHost({
      dataRoot: bench.dataRoot,
      entry: HOST_CLI,
      url: local.url,
      token: localToken(pathsFor(bench.dataRoot).tokenFile),
    });
    bench.hosts.push(remote);

    expect(remote.mode).toBe("remote");
    expect(remote.url).toBe(local.url);
    expect((await remote.client.session.list.query({})).sessions).toEqual([]);
    expect(remote.procedures).toContain("host.initialize");
    expect(hostPids(bench.dataRoot)).toEqual(running);
  });

  it("远端缺令牌：一句「要一串访问令牌」，一次都不连（不拿空串去撞）", async () => {
    await expect(
      openHost({ dataRoot: await freshDir(), url: "wss://10.0.0.5:8790" }),
    ).rejects.toThrow("AI_ZEN_SERVER_TOKEN");
  });

  it("回环地址上没给令牌：读同一个数据根里本机那一串（`--server 127.0.0.1:8790` 就是这一条）", async () => {
    const bench = await makeBench();
    const local = await openOn(bench);

    const remote = await openHost({ dataRoot: bench.dataRoot, url: local.url });
    bench.hosts.push(remote);

    expect(remote.mode).toBe("remote");
    expect((await remote.client.session.list.query({})).sessions).toEqual([]);
  });

  it("地址读不出形状：当场说（`ftp://` 不是「以后会支持」）", async () => {
    await expect(
      openHost({ dataRoot: await freshDir(), url: "ftp://example.com", token: "tok" }),
    ).rejects.toThrow("Invalid host address");
  });

  it("onStage：冷启动报 resolving → starting → connected；已经在跑的宿主只报 connected", async () => {
    const bench = await makeBench();
    const stages: string[] = [];
    const first = await openHost({
      dataRoot: bench.dataRoot,
      entry: HOST_CLI,
      onStage: (stage) => stages.push(stage),
    });
    bench.hosts.push(first);
    expect(stages).toEqual(["resolving", "starting", "connected"]);

    const again: string[] = [];
    const second = await openHost({
      dataRoot: bench.dataRoot,
      entry: HOST_CLI,
      onStage: (stage) => again.push(stage),
    });
    bench.hosts.push(second);
    expect(again).toEqual(["connected"]);
  });

  it("宿主被杀之后：连接判死，镜像标 lost，这之后叫不动它（TRPCClientError）", async () => {
    const bench = await makeBench();
    const host = await openOn(bench, 200);
    const { session_id } = await createSession(host.client, bench.project);

    const chat = await ChatSession.open(host, session_id, () => {});
    expect(chat.alive).toBe(true);

    const recorded = JSON.parse(await readFile(pathsFor(bench.dataRoot).hostFile, "utf8")) as {
      pid: number;
    };
    process.kill(recorded.pid, "SIGKILL");

    await until(() => chat.snapshot.end !== null, "等不到这条流收场", 10_000);
    expect(chat.snapshot.end?.kind).toBe("lost");
    expect(chat.alive).toBe(false);
    expect(chat.snapshot.status).toBeNull();
    expect(host.gone).toBe(true);

    const failed = await host.client.session.list.query({}).then(
      () => undefined,
      (cause: unknown) => cause,
    );
    expect(isTRPCClientError(failed)).toBe(true);
  }, 30_000);

  it("宿主被杀后换了地址：旧连接报丢，重新 openHost 连上新宿主，同一段会话又能打开", async () => {
    const bench = await makeBench();
    const host = await openOn(bench, 200);
    const { session_id } = await createSession(host.client, bench.project);
    const chat = await ChatSession.open(host, session_id, () => {});
    expect(chat.alive).toBe(true);
    chat.dispose();

    let stop: (() => void) | undefined;
    const lost = new Promise<string>((resolve) => {
      stop = host.watchLost?.((reason) => resolve(reason), { pollMs: 30 });
    });
    const recorded = JSON.parse(await readFile(pathsFor(bench.dataRoot).hostFile, "utf8")) as {
      pid: number;
    };
    process.kill(recorded.pid, "SIGKILL");

    const reason = await Promise.race([
      lost,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("等不到旧连接报宿主丢失")), 5_000),
      ),
    ]);
    stop?.();
    expect(["gone", "changed"]).toContain(reason);
    const dead = (): boolean => {
      try {
        process.kill(recorded.pid, 0);
        return false;
      } catch {
        return true;
      }
    };
    await until(dead, "等不到旧宿主进程退出", 5_000);

    const revived = await openOn(bench);

    const reopened = await ChatSession.open(revived, session_id, () => {});
    expect(reopened.alive).toBe(true);
    expect(reopened.snapshot.end).toBeNull();
    reopened.dispose();
  }, 30_000);
});

describe("镜像", () => {
  it("镜像读法：整条消息按 id 覆盖（多帧不多行）、消息条数与宿主历史一致、两路片段各拼各的", async () => {
    const bench = await makeBench();
    const host = await openOn(bench);
    const turn = await runTurn(host.client, bench.project);

    const opened = await host.client.session.open.query({ session_id: turn.session_id });
    const mirror = new SessionMirror(turn.session_id);
    mirror.applyOpen(opened as SessionOpenView);
    for (const frame of turn.frames) mirror.apply(frame);

    const history = await host.client.session.history.query({ session_id: turn.session_id });
    expect(mirror.messages).toHaveLength(history.messages.length);
    const ids = mirror.messages.map((message) => message.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((id) => id !== undefined)).toEqual(
      history.messages.map((message) => message.id).filter((id) => id !== undefined),
    );

    const assistant = mirror.messages.find((message) => message.role === "assistant");
    expect(assistant).toMatchObject({ content: REPLY, status: "completed" });
    expect(
      turn.frames.filter(
        (frame) =>
          frame.update.sessionUpdate === "agent_message" &&
          frame.update.message.id === assistant?.id,
      ).length,
    ).toBeGreaterThan(1);
    expect(assistant?.id === undefined ? "" : mirror.streamOf(assistant.id).text).toBe(REPLY);

    expect(mirror.status).toEqual({ state: "idle", stopReason: "end_turn" });
    expect(mirror.errored).toBe(false);
    expect(mirror.alive).toBe(true);
    expect(mirror.input_paused).toBe(false);
    expect(mirror.handing_off).toBe(false);
    expect(mirror.ended).toBeNull();

    mirror.apply({
      session_id: turn.session_id,
      update: {
        sessionUpdate: "state_update",
        state: "idle",
        stopReason: "error",
        error: { code: "upstream", message: "上游挂了" },
      },
    });
    expect(mirror.errored).toBe(true);
    mirror.apply({
      session_id: turn.session_id,
      update: { sessionUpdate: "state_update", state: "working" },
    });
    expect(mirror.errored).toBe(false);
  });

  it("整张表的镜像：快照一行一条，改名那一行原地换，删掉那一行摘掉", async () => {
    const bench = await makeBench();
    const host = await openOn(bench);
    const { session_id } = await createSession(host.client, bench.project);

    const frames: SessionWatchFrame[] = [];
    let first: () => void = () => {};
    const firstArrived = new Promise<void>((resolve) => {
      first = resolve;
    });
    const subscription = host.client.session.watch.subscribe(undefined, {
      onData: (frame) => {
        frames.push(frame as unknown as SessionWatchFrame);
        first();
      },
    });
    await firstArrived;
    await until(() => frames.length > 0, "等不到整张表的第一片快照", 10_000);

    const table = new SessionListMirror();
    expect(frames[0]?.kind).toBe("snapshot");
    table.apply(frames[0]!);
    expect(table.rows.map((row) => row.id)).toEqual([session_id]);

    await host.client.session.rename.mutate({ session_id, name: "改过的名字" });
    await until(
      () => frames.some((frame) => frame.kind === "changed"),
      "改名之后等不到 changed 那一片",
      10_000,
    );
    for (const frame of frames.slice(1)) table.apply(frame);
    expect(table.rows).toHaveLength(1);
    expect(table.row(session_id)?.name).toBe("改过的名字");

    await host.client.session.delete.mutate({ session_id });
    await until(
      () => frames.some((frame) => frame.kind === "removed"),
      "删掉之后等不到 removed 那一片",
      10_000,
    );
    for (const frame of frames) table.apply(frame);
    expect(table.row(session_id)).toBeUndefined();
    expect(table.rows).toEqual([]);
    subscription.unsubscribe();
  });
});

async function makeBench(): Promise<Bench> {
  const root = await mkdtemp(join(tmpdir(), "ai-zen-cli-"));
  const dataRoot = join(root, "data");
  const project = join(root, "project");
  await mkdir(pathsFor(dataRoot).generationDir, { recursive: true });
  await mkdir(project, { recursive: true });

  const fake = await startFakeLlm({
    port: 0,
    verify: false,
    script: [{ role: "assistant", content: REPLY, usage: { inputTokens: 3, outputTokens: 2 } }],
  });
  seedEntities(pathsFor(dataRoot).databaseFile, {
    endpoints: [{ id: "fake", name: "假端点", api_key: "fake-key", base_url: fake.baseUrl }],
    models: [{ id: "fake-model", name: "假模型", endpoint_id: "fake", model_name: "fake-model" }],
  });
  await writeSettingsFile(pathsFor(dataRoot).settingsFile, {
    default_model: "fake-model",
    default_agent: "default",
    auto_title: false,
  });

  const bench: Bench = { root, dataRoot, project, fake, hosts: [] };
  benches.push(bench);
  return bench;
}

async function openOn(bench: Bench, goneAfterMs?: number): Promise<HostHandles> {
  const host = await openHost({
    dataRoot: bench.dataRoot,
    entry: HOST_CLI,
    ...(goneAfterMs === undefined ? {} : { goneAfterMs }),
  });
  bench.hosts.push(host);
  return host;
}

async function dispose(bench: Bench): Promise<void> {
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

async function createSession(
  client: HostHandles["client"],
  project: string,
): Promise<{ session_id: string; workspace_id: string }> {
  const { workspace } = await client.workspace.ensure.mutate({ cwd: project });
  const { session } = await client.session.create.mutate({ workspace_id: workspace.id });
  await client.session.wake.mutate({ session_id: session.id });
  return { session_id: session.id, workspace_id: workspace.id };
}

async function runTurn(
  client: HostHandles["client"],
  project: string,
): Promise<{ session_id: string; frames: SessionUpdateFrame[] }> {
  const { session_id } = await createSession(client, project);
  const frames: SessionUpdateFrame[] = [];
  let started: () => void = () => {};
  const startedAtHost = new Promise<void>((resolve) => {
    started = resolve;
  });
  const subscription = client.session.update.subscribe(
    { session_id },
    {
      onStarted: () => started(),
      onData: (frame) => {
        frames.push(frame as unknown as SessionUpdateFrame);
        started();
      },
    },
  );
  await startedAtHost;
  await client.session.push.mutate({ session_id, content: USER_TEXT });
  await until(() => turnSettled(frames), "等不到这一轮收尾（working 之后那一片 idle）", 20_000);
  subscription.unsubscribe();
  return { session_id, frames };
}

function turnSettled(frames: readonly SessionUpdateFrame[]): boolean {
  const started = frames.findIndex(
    (frame) => frame.update.sessionUpdate === "state_update" && frame.update.state === "working",
  );
  if (started < 0) return false;
  return frames
    .slice(started)
    .some(
      (frame) => frame.update.sessionUpdate === "state_update" && frame.update.state === "idle",
    );
}
