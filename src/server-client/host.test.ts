import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startFakeLlm } from "@ai-zen/fake-llm";
import type { FakeLlm } from "@ai-zen/fake-llm";
import { pathsFor } from "@ai-zen/agents-sdk/host";
import { localToken } from "@ai-zen/agents-sdk/server-client";
import type { HostApi, HostStreamEnd } from "@ai-zen/agents-sdk/server-client";
import { ClientError } from "@ai-zen/agents-sdk";
import type { SessionUpdateFrame, SessionWatchFrame } from "@ai-zen/agents-sdk";
import { afterEach, describe, expect, it } from "vitest";

import { openHost } from "./connection.js";
import type { HostHandles } from "./connection.js";
import { SessionListMirror, SessionMirror } from "./mirror.js";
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

    const listed = await host.api["session.list"].query({});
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
    expect(typeof host.api["handoff.start"].mutate).toBe("function");
    expect(typeof host.api["session.updateThresholds"].mutate).toBe("function");
    expect(typeof host.api["config.mcp.list"].query).toBe("function");
    expect(typeof host.api["host.upgrade"].mutate).toBe("function");
  });

  it("握手快照留在交回的那两格上：这一台装了哪几颗、认得哪些名字（传了全集就得看快照）", async () => {
    const bench = await makeBench();
    const host = await openOn(bench);
    for (const name of ["handoff", "guard", "mcp", "upgrades"]) {
      expect(host.modules).toContain(name);
    }
    expect(host.procedures).toContain("handoff.start");
    expect(host.procedures).toContain("session.updateThresholds");
    expect(host.procedures).toContain("config.mcp.list");
    expect(host.procedures).toContain("host.upgrade");
    expect(host.procedures).toContain("session.list");
  });

  it("传多了的代价只是一句 procedure-missing：宿主没有那个名字时是一句明确的失败，不是静默", async () => {
    const bench = await makeBench();
    const host = await openOn(bench);
    await expect(host.connection.query("config.mcp.没这一条", {})).rejects.toMatchObject({
      category: "not-found",
      hostCode: "procedure-missing",
    });
  });

  it("说一句话：收到整条 user_message、整条 agent_message（正文就是假端点回的那句），state_update 有 running 与 idle", async () => {
    const bench = await makeBench();
    const host = await openOn(bench);
    const turn = await runTurn(host.api, bench.project);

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
    expect(states).toContain("running");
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
    expect((await remote.api["session.list"].query({})).sessions).toEqual([]);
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
    expect((await remote.api["session.list"].query({})).sessions).toEqual([]);
  });

  it("地址读不出形状：当场说（`ftp://` 不是「以后会支持」）", async () => {
    await expect(
      openHost({ dataRoot: await freshDir(), url: "ftp://example.com", token: "tok" }),
    ).rejects.toThrow("Not a valid host address");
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

  it("宿主被杀之后：流以 lost 收场，这之后叫不动它（connection_lost），镜像不再说它活着", async () => {
    const bench = await makeBench();
    const host = await openOn(bench, undefined, 200);
    const { sessionId } = await createSession(host.api, bench.project);

    const mirror = new SessionMirror(sessionId);
    mirror.applyOpen(await host.api["session.open"].query({ sessionId }));

    let wake: () => void = () => {};
    const ended = new Promise<void>((resolve) => {
      wake = resolve;
    });
    let endKind: HostStreamEnd["kind"] | undefined;
    let failed: unknown;

    const stream = await host.api["session.update"].subscribe(
      { sessionId },
      () => {},
      (end) => {
        const outcome = end as HostStreamEnd;
        endKind = outcome.kind;
        mirror.end(outcome.kind, outcome.kind === "lost" ? outcome.cause : undefined);
        void host.api["session.list"].query({}).then(
          () => {
            failed = undefined;
            wake();
          },
          (cause: unknown) => {
            failed = cause;
            wake();
          },
        );
      },
    );
    await stream.settled;

    const recorded = JSON.parse(await readFile(pathsFor(bench.dataRoot).hostFile, "utf8")) as {
      pid: number;
    };
    process.kill(recorded.pid, "SIGKILL");
    await ended;

    expect(endKind).toBe("lost");
    expect(failed).toBeInstanceOf(ClientError);
    const lost = failed as ClientError;
    expect(lost.category).toBe("internal");
    expect(lost.code).toBe("connection_lost");
    expect(lost.message).toBe("与宿主的连接断了，该连接此后收不到任何更新");
    expect(mirror.alive).toBe(false);
    expect(mirror.status).toEqual({ state: "unknown" });
    expect(mirror.ended?.kind).toBe("lost");
  });

  it("注入的那一格钟一路走到连接那一层：连着时一次都不读，断的那一刻写下的就是它", async () => {
    const bench = await makeBench();
    const FIXED = 1_700_000_000_000;
    let reads = 0;
    const host = await openOn(bench, () => {
      reads += 1;
      return FIXED;
    });
    expect(reads).toBe(0);
    expect(host.connection.lostAt).toBeUndefined();

    const recorded = JSON.parse(await readFile(pathsFor(bench.dataRoot).hostFile, "utf8")) as {
      pid: number;
    };
    process.kill(recorded.pid, "SIGKILL");
    await until(() => reads > 0, "连接断的那一刻读一次注入的钟", 20_000);

    expect(host.connection.lostAt).toBe(FIXED);
  }, 30_000);
});

describe("镜像", () => {
  it("镜像读法：整条消息按 id 覆盖（多帧不多行）、消息条数与宿主历史一致、两路片段各拼各的", async () => {
    const bench = await makeBench();
    const host = await openOn(bench);
    const turn = await runTurn(host.api, bench.project);

    const opened = await host.api["session.open"].query({ sessionId: turn.sessionId });
    const mirror = new SessionMirror(turn.sessionId);
    mirror.applyOpen(opened);
    for (const frame of turn.frames) mirror.apply(frame);

    const history = await host.api["session.history"].query({ sessionId: turn.sessionId });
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
    expect(mirror.alive).toBe(true);
    expect(mirror.inputPaused).toBe(false);
    expect(mirror.handingOff).toBe(false);
    expect(mirror.ended).toBeNull();
  });

  it("整张表的镜像：快照一行一条，改名那一行原地换，删掉那一行摘掉", async () => {
    const bench = await makeBench();
    const host = await openOn(bench);
    const { sessionId } = await createSession(host.api, bench.project);

    const frames: SessionWatchFrame[] = [];
    const stream = await host.api["session.watch"].subscribe(
      {},
      (frame) => frames.push(frame),
      () => {},
    );
    await stream.settled;
    await until(() => frames.length > 0, "等不到整张表的第一片快照", 10_000);

    const table = new SessionListMirror();
    expect(frames[0]?.kind).toBe("snapshot");
    table.apply(frames[0]!);
    expect(table.rows.map((row) => row.id)).toEqual([sessionId]);

    await host.api["session.rename"].mutate({ sessionId, name: "改过的名字" });
    await until(
      () => frames.some((frame) => frame.kind === "changed"),
      "改名之后等不到 changed 那一片",
      10_000,
    );
    for (const frame of frames.slice(1)) table.apply(frame);
    expect(table.rows).toHaveLength(1);
    expect(table.row(sessionId)?.name).toBe("改过的名字");

    await host.api["session.delete"].mutate({ sessionId });
    await until(
      () => frames.some((frame) => frame.kind === "removed"),
      "删掉之后等不到 removed 那一片",
      10_000,
    );
    for (const frame of frames) table.apply(frame);
    expect(table.row(sessionId)).toBeUndefined();
    expect(table.rows).toEqual([]);
    stream.stop();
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
    endpoints: [{ id: "fake", name: "假端点", apiKey: "fake-key", baseUrl: fake.baseUrl }],
    models: [{ id: "fake-model", name: "假模型", endpointId: "fake", modelName: "fake-model" }],
  });
  await writeSettingsFile(pathsFor(dataRoot).settingsFile, {
    defaultModel: "fake-model",
    defaultAgent: "default",
    autoTitle: false,
  });

  const bench: Bench = { root, dataRoot, project, fake, hosts: [] };
  benches.push(bench);
  return bench;
}

async function openOn(
  bench: Bench,
  now?: () => number,
  goneAfterMs?: number,
): Promise<HostHandles> {
  const host = await openHost({
    dataRoot: bench.dataRoot,
    entry: HOST_CLI,
    now,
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
  api: HostApi,
  project: string,
): Promise<{ sessionId: string; workspaceId: string }> {
  const { workspace } = await api["workspace.ensure"].mutate({ cwd: project });
  const { session } = await api["session.create"].mutate({ workspaceId: workspace.id });
  await api["session.wake"].mutate({ sessionId: session.id });
  return { sessionId: session.id, workspaceId: workspace.id };
}

async function runTurn(
  api: HostApi,
  project: string,
): Promise<{ sessionId: string; frames: SessionUpdateFrame[] }> {
  const { sessionId } = await createSession(api, project);
  const frames: SessionUpdateFrame[] = [];
  const stream = await api["session.update"].subscribe(
    { sessionId },
    (frame) => frames.push(frame),
    () => {},
  );
  await stream.settled;
  await api["session.push"].mutate({ sessionId, content: USER_TEXT });
  await until(() => turnSettled(frames), "等不到这一轮收尾（running 之后那一片 idle）", 20_000);
  stream.stop();
  return { sessionId, frames };
}

function turnSettled(frames: readonly SessionUpdateFrame[]): boolean {
  const started = frames.findIndex(
    (frame) => frame.update.sessionUpdate === "state_update" && frame.update.state === "running",
  );
  if (started < 0) return false;
  return frames
    .slice(started)
    .some(
      (frame) => frame.update.sessionUpdate === "state_update" && frame.update.state === "idle",
    );
}
