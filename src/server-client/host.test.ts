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
 * 一台」，所以拉起那一趟必须走 SDK 的 `ensureHost`。它决定「拉哪一份可执行文件」的判据是
 * `process.argv[1]`（`packages/sdk/src/server-client/ensureHost.ts` 的 `launchPlan`：没有升级 pin 时
 * `spawn(process.execPath, [script, "serve", …])`），而在 vitest 的 fork 里那一格是 vitest 自己的工作
 * 脚本 —— 照原样跑起来的是 vitest，不是宿主。
 *
 * 于是这一册把 `process.argv[1]` 指到宿主真正的入口（`@ai-zen/agents-host` 的 `dist/cli.js`），
 * `afterAll` 再指回去。这不是「替身」：拉起来的那个进程就是宿主本身，起的是
 * `node <host>/dist/cli.js serve --ai-zen-dir <临时目录> --port 0`，与被测的那一行完全一致。
 *
 * 这一格也是留给后面几笔的一个提醒：命令行自己的 `argv[1]` 是 `dist/index.js`，`ensureHost` 于是会
 * 去起 `node dist/index.js serve …` —— 那个入口要么把 `serve` 原样交给宿主，要么这一层得能告诉它
 * 「宿主入口在哪」。
 *
 * ## 收干净
 *
 * 每一摊（数据根 / 假端点 / 开着的连接）在 `afterEach` 里收：先关连接，再按数据根把还活着的宿主
 * 杀掉（`pgrep -f` 认 `--ai-zen-dir <这一份数据根>`，不同用例之间互不干扰），最后删临时目录。
 * 宿主是 `detached` 起的那种常驻进程（设计如此：它服务整台机器），所以「关连接」不会带走它 ——
 * 收尾必须自己杀，`afterEach` 末尾那条断言就是在验这件事。
 */
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { startFakeLlm } from "@ai-zen/fake-llm";
import type { FakeLlm } from "@ai-zen/fake-llm";
import { pathsFor } from "@ai-zen/agents-sdk/host";
import { HostFailure, HostGoneError } from "@ai-zen/agents-sdk/server-client";
import type { HostApi, HostStreamEnd } from "@ai-zen/agents-sdk/server-client";
import type { SessionUpdateFrame, SessionWatchFrame } from "@ai-zen/agents-sdk";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { openHost } from "./connection.js";
import type { HostHandles } from "./connection.js";
import { SessionListMirror, SessionMirror } from "./mirror.js";

/** 宿主真正的入口（`bin` 那一格指的是同一条路径） */
const HOST_CLI = join(
  dirname(createRequire(import.meta.url).resolve("@ai-zen/agents-host/package.json")),
  "dist",
  "cli.js",
);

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

/** 原来那一格 `argv[1]`：`afterAll` 要还回去（别的用例文件还要用这个进程） */
const originalArgv1 = process.argv[1];

beforeAll(() => {
  process.argv[1] = HOST_CLI;
});

afterAll(() => {
  process.argv[1] = originalArgv1;
});

afterEach(async () => {
  for (const bench of benches.splice(0).reverse()) await dispose(bench);
});

describe("连接层", () => {
  it("冷启动：空的数据根里 openHost 拉起一台宿主，session.list 交回空表，发现文件写了、pid 活着", async () => {
    const bench = await makeBench();
    const host = await openOn(bench);

    const listed = await host.api["session.list"].query({});
    expect(listed.sessions).toEqual([]);

    // 发现文件：`<数据根>/run/host.v2.json`，位置由 SDK 的 `pathsFor` 给（这里不自己拼）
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

  it("宿主被杀之后：流以 lost 收场，这之后叫不动它（起不来的机器上），镜像不再说它活着", async () => {
    const bench = await makeBench();
    const host = await openOn(bench);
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
        // 收场之后马上叫一次：这一刻连接已经判死，而重新发现还没回来 —— 「宿主没了」就是这么说的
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

    // 这一台机器上再也拉不起来一台（入口那个脚本一跑就以 1 退出）：测的正是「找不到活的、也拉不起来」
    // 那一支 —— 退回手上那一条，调用当场以「宿主没了」失败，而不是一直等着一个不会来的答复
    const missingEntry = join(bench.root, "missing-entry.mjs");
    await writeFile(missingEntry, "process.exit(1);\n");
    process.argv[1] = missingEntry;
    try {
      const recorded = JSON.parse(await readFile(pathsFor(bench.dataRoot).hostFile, "utf8")) as {
        pid: number;
      };
      process.kill(recorded.pid, "SIGKILL");
      await ended;
    } finally {
      process.argv[1] = HOST_CLI;
    }

    expect(endKind).toBe("lost");
    // 宿主那一侧没有答，这一格只能是 SDK 判死那条路给的（不是某一条过程的 not-found）
    expect(failed).toBeInstanceOf(HostGoneError);
    expect(failed).not.toBeInstanceOf(HostFailure);
    // 镜像不谎报：这一段此刻没有活物，而 `status` 是「看不到了」，不是「还在跑」
    expect(mirror.alive).toBe(false);
    expect(mirror.status).toEqual({ state: "unknown" });
    expect(mirror.ended?.kind).toBe("lost");
  });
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
  await mkdir(dataRoot, { recursive: true });
  await mkdir(project, { recursive: true });

  const fake = await startFakeLlm({
    port: 0,
    verify: false,
    script: [{ role: "assistant", content: REPLY, usage: { inputTokens: 3, outputTokens: 2 } }],
  });
  await writeFile(
    join(dataRoot, "config.json"),
    JSON.stringify(
      {
        endpoints: [{ id: "fake", name: "假端点", apiKey: "fake-key", baseUrl: fake.baseUrl }],
        models: [{ id: "fake-model", name: "假模型", endpointId: "fake", modelName: "fake-model" }],
        defaultModel: "fake-model",
        defaultAgent: "default",
        autoTitle: false,
      },
      null,
      2,
    ),
  );

  const bench: Bench = { root, dataRoot, project, fake, hosts: [] };
  benches.push(bench);
  return bench;
}

/** 在这一摊上开一条连接（关了也要记账：收尾统一关） */
async function openOn(bench: Bench): Promise<HostHandles> {
  const host = await openHost({ dataRoot: bench.dataRoot });
  bench.hosts.push(host);
  return host;
}

/** 收一摊：关连接 → 等可能还在路上的那一次「重新发现」落地并杀掉它拉的宿主 → 关假端点 → 删临时目录 */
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
 * 不是「看一眼空了就走」：`linkHost` 关的那一下**不等**还在跑的那一次重新发现（它连上之后看到
 * `closed` 会自己收掉那条连接），而那一趟的 `ensureHost` 可能刚刚才把子进程拉起来 —— 杀早了就把
 * 它杀在自己看不见的那一刻，收尾那条断言于是要到下一次 `pgrep` 才红（实测就是这样：留下来的那个
 * 是「入口跑不起来」那一趟刚 spawn 出来、还没来得及 exit 的一个进程）。
 *
 * 所以这里「看见空的」要连着看见几次才算数，中途再冒出来一台就再杀一次 —— 重新发现一次只拉一回，
 * 所以这个环一定会停。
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
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`这一份数据根上还有宿主没收掉：「${dataRoot}」（等了 ${timeoutMs}ms）`);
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

/** 等到 predicate 成立；超时就把「等的是什么」说出来（不然失败的只是那条迟到的断言） */
async function until(predicate: () => boolean, what: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`${what}（等了 ${timeoutMs}ms）`);
}

/** 只是为了让最后一格注释里的东西不漂：路径全由 `createRequire` 解析，不靠 `import.meta.url` 拼 */
