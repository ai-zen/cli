/**
 * 连接层与镜像的用例：真起一台宿主、真起一台假端点，协议那一层一格都不 mock。
 *
 * 这一册包括五件事（外加整张表那一条流的一份）：
 * 冷启动能连上、已经有一台就不拉第二台、说一句话能收到流、镜像把那一串片折对、宿主被杀之后
 * 连接与镜像都不说谎。
 *
 * ## 宿主是怎么起来的
 *
 * 用例**不**自己 spawn 宿主：冷启动那一条要测的正是「这台机器上没有活的宿主，`openHost` 自己拉起
 * 一台」，所以拉起那一趟必须走 `openHost` → `ensureHost`。而「宿主那一份可执行文件在哪」得有人说 ——
 * `ensureHost` 自己那一格是 `process.argv[1]`（`packages/sdk/src/server-client/ensureHost.ts` 的
 * `launchPlan`：没有升级 pin 时 `spawn(process.execPath, [script, "serve", …])`），在 vitest 的 fork 里
 * 那是 vitest 自己的工作脚本 —— 照它跑起来的是 vitest，不是宿主。
 *
 * 于是这一册把入口显式交给 `openHost`（`entry` 那一格）：`require.resolve("@ai-zen/agents-host")` 走
 * 包自己的 `exports` 拿到 `dist/cli.js`，不拼路径、也不去改进程的 `argv[1]`（那是全局的，别的活物会
 * 跟着看错）。这不是「替身」：拉起来的那个进程就是宿主本身，起的是
 * `node <host>/dist/cli.js serve --ai-zen-dir <临时目录> --port 0` —— 冷启动那一条直接从那个进程的
 * 命令行上读回来验这一格（第一格是宿主入口，不是 vitest，也不是命令行自己）。
 *
 * ## 收干净
 *
 * 每一摊（数据根 / 假端点 / 开着的连接）在 `afterEach` 里收：先关连接，再按数据根把还活着的宿主
 * 杀掉（`pgrep -f` 认 `--ai-zen-dir <这一份数据根>`，不同用例之间互不干扰），最后删临时目录。
 * 宿主是 `detached` 起的那种常驻进程（设计如此：它服务整台机器），所以「关连接」不会带走它 ——
 * 收尾必须自己杀，`afterEach` 末尾那条断言就是在验这件事。
 */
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

/**
 * 宿主真正的入口：包自己的 `exports` 的 `.` 就指 `dist/cli.js`（`bin` 那一格也是它），所以解析它，
 * 不拼路径 —— 拼路径的那一份要在宿主改目录时跟着改。
 */
const HOST_CLI = createRequire(import.meta.url).resolve("@ai-zen/agents-host");

/** 假端点回的那一句：断言里逐字比，所以带一句不会被谁改写的话 */
const REPLY = "假答复：这一句来自假端点";
/** 用户说的那一句 */
const USER_TEXT = "你好，宿主";

/** 用例开始的这一摊：临时根、数据根、项目目录、假端点，以及本摊开过的连接 */
interface Bench {
  readonly root: string;
  readonly dataRoot: string;
  readonly project: string;
  readonly fake: FakeLlm;
  readonly hosts: HostHandles[];
}

const benches: Bench[] = [];

/** 只为「连不上之前就拒了」那一类用例建的空数据根（不摆假端点、不起宿主），收尾一并删掉 */
const empties: string[] = [];

afterEach(async () => {
  for (const bench of benches.splice(0).reverse()) await dispose(bench);
  for (const dir of empties.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** 一个空的临时数据根：这一格只用来接住「还没连就拒了」那一类用例 */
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

    // 发现文件：`<数据根>/v2/run/host.json`，位置由 SDK 的 `pathsFor` 给（这里不自己拼）
    const info = JSON.parse(await readFile(pathsFor(bench.dataRoot).hostFile, "utf8")) as {
      pid: number;
      url: string;
      dataRoot: string;
    };
    expect(info.url).toBe(host.url);
    expect(info.dataRoot).toBe(bench.dataRoot);
    // 探活：`kill(pid, 0)` 不抛就是那个进程还在（与宿主自己记 pid 的判据是同一个）
    expect(() => process.kill(info.pid, 0)).not.toThrow();
    expect(hostPids(bench.dataRoot)).toEqual([info.pid]);

    // 拉起那一行的判据：第一格是宿主入口，不是 vitest 自己，也不是命令行自己（`dist/index.js`）
    const launched = launchArgs(info.pid);
    expect(launched[0]).toBe(process.execPath);
    expect(launched[1]).toBe(HOST_CLI);
    expect(launched[2]).toBe("serve");
    expect(launched).not.toContain(process.argv[1]);
  });

  it("同一个数据根再开一次：连的是同一台（url 相同），这台机器上还是只有那一台宿主", async () => {
    const bench = await makeBench();
    const first = await openOn(bench);
    const running = hostPids(bench.dataRoot);
    expect(running).toHaveLength(1);

    const second = await openOn(bench);
    expect(second.url).toBe(first.url);
    // 条数不变、还是同一个 pid：第二台没有被拉起来（拉起来了就会是两个 pid 抢一个数据根）
    expect(hostPids(bench.dataRoot)).toEqual(running);
  });

  it("模块表那一组是静态全传的：四颗模块上的过程名都在调用口上（它们都不在核心表里）", async () => {
    const bench = await makeBench();
    const host = await openOn(bench);
    // 这四格分别来自 handoff / guard / mcp / upgrades 那四张模块表，核心表里一条都没有：
    // 声明少了哪一张，那一格就是 `undefined`，要到调用那一刻才炸成一句 `is not a function`
    // （上一版只声明了 handoff 一张，后三格正是这样）
    expect(typeof host.api["handoff.start"].mutate).toBe("function");
    expect(typeof host.api["session.updateThresholds"].mutate).toBe("function");
    expect(typeof host.api["config.mcp.list"].query).toBe("function");
    expect(typeof host.api["host.upgrade"].mutate).toBe("function");
  });

  it("握手快照留在交回的那两格上：这一台装了哪几颗、认得哪些名字（传了全集就得看快照）", async () => {
    const bench = await makeBench();
    const host = await openOn(bench);
    // 产品那一份装配把四颗带过程表的模块都装了
    for (const name of ["handoff", "guard", "mcp", "upgrades"]) {
      expect(host.modules).toContain(name);
    }
    // 快照里那一批名字是宿主真登记的：模块表上那三条各举一个（它们都是「装了那一颗才在」的）
    expect(host.procedures).toContain("handoff.start");
    expect(host.procedures).toContain("session.updateThresholds");
    expect(host.procedures).toContain("config.mcp.list");
    expect(host.procedures).toContain("host.upgrade");
    // 核心表那一批也在同一份快照里（它不是一张只报模块的清单）
    expect(host.procedures).toContain("session.list");
  });

  it("传多了的代价只是一句 procedure-missing：宿主没有那个名字时是一句明确的失败，不是静默", async () => {
    const bench = await makeBench();
    const host = await openOn(bench);
    // 客户端那一侧的表上没有这个名字，所以绕开过程表直接发（`connection` 交的是折之前的原物）：
    // 没装那一颗的宿主上，调它那几条过程拿到的就是这一句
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
    // 整条消息：id / role / status / content 都在它自己身上，不是「一个 id 加两态正文块」
    expect(said?.sessionUpdate === "user_message" ? said.message : undefined).toMatchObject({
      content: USER_TEXT,
      role: "user",
    });

    const replies = updates
      .flatMap((update) => (update.sessionUpdate === "agent_message" ? [update.message] : []))
      .filter((message) => message.role === "assistant");
    // 同一条回话一轮里会来好几帧（出生、定稿、收尾），按 id 归一等它们，最后一帧才是定稿那一份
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

    // 同一条 `openHost`：远端那一台只多了地址与令牌两格，别的都不变
    const remote = await openHost({
      dataRoot: bench.dataRoot,
      entry: HOST_CLI,
      url: local.url,
      token: localToken(pathsFor(bench.dataRoot).tokenFile),
    });
    bench.hosts.push(remote);

    expect(remote.mode).toBe("remote");
    expect(remote.url).toBe(local.url);
    // 连上是真的连上了：过程表那一格能用，握手快照也在
    expect((await remote.api["session.list"].query({})).sessions).toEqual([]);
    expect(remote.procedures).toContain("host.initialize");
    // 按地址连那一趟不拉起任何东西：这台机器上还是只有原来那一台
    expect(hostPids(bench.dataRoot)).toEqual(running);
  });

  /**
   * 远端那一台缺令牌：一句说清（AI_ZEN_SERVER_TOKEN 或者连接屏），而且**一个字节都不发** ——
   * 拿空串去连得到的是宿主那句「令牌无效」，那句话说错了对象。
   */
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

  /**
   * 进度那一格：本机那一趟是「阶段」几档（拉起 → 连上），`connected` 由这一层在握完手之后报；
   * 宿主本来就在跑时 `ensureHost` 一档都不报，所以只有 `connected`。
   */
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
    // 判死上界缩到 200ms：这一条要真的等一次判死，缺省那五秒换不来任何别的信息（判据与那五秒无关）
    const host = await openOn(bench, undefined, 200);
    const { sessionId } = await createSession(host.api, bench.project);

    const mirror = new SessionMirror(sessionId);
    mirror.applyOpen(await host.api["session.open"].query({ sessionId }));

    /** 流收场那一下叫醒这边；`failed` 是「收场之后那一次调用」的结果 */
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
        // 收场之后马上叫一次：判死那一刻起的调用当场以 `connection_lost` 失败（不会再挂着一个答复等）
        // —— 「宿主没了」就是这么说的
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

    // 杀掉那一台，等这一次收场。这一笔的连接**不重新发现**（`connectHost` 只按同一个地址重连），所以
    // 这台机器上不会冒出来第二台 —— 断满那一个上界（这一条给的是 200ms）就判死
    const recorded = JSON.parse(await readFile(pathsFor(bench.dataRoot).hostFile, "utf8")) as {
      pid: number;
    };
    process.kill(recorded.pid, "SIGKILL");
    await ended;

    expect(endKind).toBe("lost");
    // 宿主那一侧没有答，也没有哪一条过程说 not-found：这一格只能是连接层判死之后折出来的那一个
    expect(failed).toBeInstanceOf(ClientError);
    const lost = failed as ClientError;
    // 七档里没有「路上断了」这一档，所以分类落在 `internal`；分得出「不是宿主自己炸了」的是码那一格
    expect(lost.category).toBe("internal");
    expect(lost.code).toBe("connection_lost");
    // 逐字：这一句是本仓自己写的（`server-client/errors.ts` 的 `CONNECTION_LOST`），上屏不再重拼
    expect(lost.message).toBe("与宿主的连接断了，这一段此后收不到任何更新");
    // 镜像不谎报：这一段此刻没有活物，而 `status` 是「看不到了」，不是「还在跑」
    expect(mirror.alive).toBe(false);
    expect(mirror.status).toEqual({ state: "unknown" });
    expect(mirror.ended?.kind).toBe("lost");
  });

  /**
   * `OpenHostOptions.now` 那一格往上接通的判据：写下的数是交回的那条连接上的 `lostAt`，而它什么时候
   * 被写由真宿主说了算（杀掉那一台）。注入的是一格**固定**的钟（一个真时间绝不会取到的值）—— 那一格
   * 只交给 `openHost`，不交给 `until`：后者的 deadline 走的是台面那一格真时间，所以它不会因为这一格
   * 不走而死循环。
   */
  it("注入的那一格钟一路走到连接那一层：连着时一次都不读，断的那一刻写下的就是它", async () => {
    const bench = await makeBench();
    const FIXED = 1_700_000_000_000;
    let reads = 0;
    const host = await openOn(bench, () => {
      reads += 1;
      return FIXED;
    });
    // 连在手上：那一层不读钟（`lostAt` 只在断线那一下写）
    expect(reads).toBe(0);
    expect(host.connection.lostAt).toBeUndefined();

    const recorded = JSON.parse(await readFile(pathsFor(bench.dataRoot).hostFile, "utf8")) as {
      pid: number;
    };
    process.kill(recorded.pid, "SIGKILL");
    await until(() => reads > 0, "连接断的那一刻读一次注入的钟", 20_000);

    // 写进那一格的就是注入的那个数，真时间一格都进不去
    expect(host.connection.lostAt).toBe(FIXED);
  }, 30_000);
});

describe("镜像", () => {
  it("镜像读法：整条消息按 id 覆盖（多帧不多行）、消息条数与宿主历史一致、两路片段各拼各的", async () => {
    const bench = await makeBench();
    const host = await openOn(bench);
    const turn = await runTurn(host.api, bench.project);

    // 起手那一份：一段会话此刻的样子、消息、排队区（一次往返答完）
    const opened = await host.api["session.open"].query({ sessionId: turn.sessionId });
    const mirror = new SessionMirror(turn.sessionId);
    mirror.applyOpen(opened);
    // 之后按到达次序喂那一串片 —— 与真实连接拿到的是同一批（同一个订阅上收的）
    for (const frame of turn.frames) mirror.apply(frame);

    const history = await host.api["session.history"].query({ sessionId: turn.sessionId });
    expect(mirror.messages).toHaveLength(history.messages.length);
    // 逐条对上：id 一条不重（同一条来好几帧只占一行），次序与库里那一份一致
    const ids = mirror.messages.map((message) => message.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((id) => id !== undefined)).toEqual(
      history.messages.map((message) => message.id).filter((id) => id !== undefined),
    );

    const assistant = mirror.messages.find((message) => message.role === "assistant");
    expect(assistant).toMatchObject({ content: REPLY, status: "completed" });
    // 同一条回话确实来了不止一帧（这就是「按 id 覆盖」而不是「按到达追加」的那一格）
    expect(
      turn.frames.filter(
        (frame) =>
          frame.update.sessionUpdate === "agent_message" &&
          frame.update.message.id === assistant?.id,
      ).length,
    ).toBeGreaterThan(1);
    // 两路增量各拼各的：正文那一路拼出来的就是整条消息的正文
    expect(assistant?.id === undefined ? "" : mirror.streamOf(assistant.id).text).toBe(REPLY);

    // 状态与那几格活物事实：这一轮以 `end_turn` 收尾，闸没关，没在交接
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
    // 第一片是订阅那一刻的整份（所以不必先问一次 `session.list`）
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
    // 名义上「整行带走」：换完之后还是那一行、还在原来的位置，名字变了
    expect(table.rows).toHaveLength(1);
    expect(table.row(sessionId)?.name).toBe("改过的名字");

    await host.api["session.delete"].mutate({ sessionId });
    await until(
      () => frames.some((frame) => frame.kind === "removed"),
      "删掉之后等不到 removed 那一片",
      10_000,
    );
    for (const frame of frames) table.apply(frame);
    // 整份重放过一遍：留下的是最后那一片 `removed` 的结果，而不是中间某一片的
    expect(table.row(sessionId)).toBeUndefined();
    expect(table.rows).toEqual([]);
    stream.stop();
  });
});

/**
 * 开一摊：临时根下三样位置 + 一台假端点 + 一份能解析出模型的配置。
 *
 * 配置写在起宿主之前：`session.create` 要解析一台模型（会话行 > 定义 > `defaultModel`），解析不出就
 * 不落行 —— 那一趟连会话都建不出来，后面的用例一条都跑不起来。`autoTitle` 关掉是因为起名那一趟会
 * 再向模型要一句，而剧本是按次数发的：多要一次就是「剧本用完」，与这一册要测的东西无关。
 */
async function makeBench(): Promise<Bench> {
  const root = await mkdtemp(join(tmpdir(), "ai-zen-cli-"));
  const dataRoot = join(root, "data");
  const project = join(root, "project");
  // 这一代的东西在 `<数据根>/v2/` 下（`pathsFor` 是唯一出处），那一层要先建出来
  await mkdir(pathsFor(dataRoot).generationDir, { recursive: true });
  await mkdir(project, { recursive: true });

  const fake = await startFakeLlm({
    port: 0,
    verify: false,
    script: [{ role: "assistant", content: REPLY, usage: { inputTokens: 3, outputTokens: 2 } }],
  });
  // 三份实体住在库里（第二期 2a 之后它们在 `Store` 的三组，`TRD.md` §18.6）：写在 `config.json`
  // 那三个数组里宿主已经不读了
  seedEntities(pathsFor(dataRoot).databaseFile, {
    endpoints: [{ id: "fake", name: "假端点", apiKey: "fake-key", baseUrl: fake.baseUrl }],
    models: [{ id: "fake-model", name: "假模型", endpointId: "fake", modelName: "fake-model" }],
  });
  // 偏好那一半在 settings.json（`TRD.md` §18.3）：写在 config.json 里宿主已经不读了
  await writeSettingsFile(pathsFor(dataRoot).settingsFile, {
    defaultModel: "fake-model",
    defaultAgent: "default",
    autoTitle: false,
  });

  const bench: Bench = { root, dataRoot, project, fake, hosts: [] };
  benches.push(bench);
  return bench;
}

/**
 * 在这一摊上开一条连接（关了也要记账：收尾统一关）。
 *
 * `entry` 显式给：不给的话拉起宿主那一趟读的是本进程的 `argv[1]`，在 vitest 的 fork 里那是 vitest
 * 自己的工作脚本（见文件头）。
 *
 * `now` 只给那一条「注入的钟真的落到连接上」的用例：不给就是那一层的缺省。
 */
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

/** 收一摊：关连接 → 把这一份数据根上还活着的宿主杀掉、等到真的没了 → 关假端点 → 删临时目录 */
async function dispose(bench: Bench): Promise<void> {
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
 * 不是「看一眼空了就走」：`SIGKILL` 之后内核回收那个进程有几毫秒到几十毫秒的浮动，`pgrep` 在那一段里
 * 仍认得出它。所以「看见空的」要连着看见几次才算数，中途又冒出来一台就再杀一次 —— 这一册里没有任何
 * 东西会反复拉起宿主（`openHost` 这一笔不重新发现），所以这个环一定会停。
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
 * 读 `/proc`：那是内核手里那一份，不是我们从 `spawn` 这一侧记下来的 —— `openHost` 交回的把手不带子进程
 * 句柄（拉起来的那一台不归调用方管），所以「拉起的到底是哪一份」只能从这个进程自己身上读。别的平台没有
 * `/proc`，退回 `ps -o args=`。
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

/** 建一段会话并叫醒它（订阅 `session.update` 要求这一段在跑，没唤醒的那一条宿主会拒） */
async function createSession(
  api: HostApi,
  project: string,
): Promise<{ sessionId: string; workspaceId: string }> {
  const { workspace } = await api["workspace.ensure"].mutate({ cwd: project });
  const { session } = await api["session.create"].mutate({ workspaceId: workspace.id });
  await api["session.wake"].mutate({ sessionId: session.id });
  return { sessionId: session.id, workspaceId: workspace.id };
}

/**
 * 说一句话，把这一轮上的片全收下来。
 *
 * 次序照真实用法：先唤醒（订阅要求这一段活着）、再挂流并等它真的挂上（`settled`：宿主收到订阅之后
 * 才去登记那些监听，不等这一格会漏掉投递里那一片 `user_message`）、最后才投递。
 */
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

/** 这一轮收尾了没有：先有一片 `running`，之后又有 `idle`（订阅那一刻那一片 `idle` 不算） */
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

/** 只是为了让最后一格注释里的东西不漂：路径全由 `createRequire` 解析，不靠 `import.meta.url` 拼 */
