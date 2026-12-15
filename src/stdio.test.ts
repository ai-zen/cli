/**
 * stdio 那一档的用例：真起一台宿主、真起一台假端点，协议那一层一格都不 mock。
 *
 * 这一册验的是那三条契约（见 `src/stdio.ts` 的头一段）：`-p` 与 stdin 拼成一句发出去、回答的最后
 * 一条助手消息正文逐字写到 stdout、失败与用法走在 stderr 上并带上非 0 的退出码。断言都落到格上
 * —— 正文逐字相等、退出码相等、stderr 里有没有那一句 —— 而不是「有个输出」。
 *
 * ## 宿主是怎么起来的
 *
 * 用例不 spawn 宿主：拉那一趟走 `runStdio` → `openHost` → `ensureHost`，而「宿主那一份可执行文件在哪」
 * 由 `src/stdio.ts` 的 `hostEntry()` 从包自己的 `exports` 上解析（`@ai-zen/agents-host` 的 `.` 就是
 * `dist/cli.js`），**不再是** `process.argv[1]` —— 在 vitest 的 fork 里那一格是 vitest 自己的工作脚本，
 * 照它拉起会得到一台 vitest。所以这一册既不改 `argv[1]`，也不需 `beforeAll`：入口是显式交下去的。
 *
 * 这一册顺带就是那一条的判据：第一条用例从拉起那一台进程的命令行上读回来，验第一格是宿主入口 ——
 * 不是 vitest，也不是命令行自己（`dist/index.js`）。
 *
 * ## 出口是怎么读的
 *
 * 两个出口在跑的那一段里被接管（`process.stdout.write` / `process.stderr.write`），于是断言的是
 * 「这一档真的往哪一边写了什么」—— 包括实现里那两个缺省写法（`writeStdout` / `writeStderr`），
 * 不是用例自己塞进去的一份替身。SDK 的连接日志也走 stderr（`hostLink.ts` 的 `writeStderr`），所以
 * stderr 只按「有没有那一句」比，不逐字等一份空串。
 *
 * ## 收干净
 *
 * 每一摊在 `afterEach` 里收：按数据根把还活着的宿主杀掉（`pgrep -f` 认 `--ai-zen-dir <这一份>`）、
 * 关假端点、删临时目录，末尾断言这一份数据根上一台都不剩（不然宿主是 `detached` 起的常驻进程，
 * vitest 会跟着它挂着不退）。
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { startFakeLlm } from "@ai-zen/fake-llm";
import type { FakeLlm, FakeLlmRequest } from "@ai-zen/fake-llm";
import { pathsFor } from "@ai-zen/agents-sdk/host";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_LOCALE, setLocale } from "./i18n/index.js";
import { main } from "./index.js";
import { openHost } from "./server-client/index.js";
import { benchClock } from "./test-support/clock.js";
import { writeSettingsFile } from "./test-support/settings.js";

/**
 * 宿主真正的入口：包自己的 `exports` 的 `.` 就指 `dist/cli.js`，所以解析它，不拼路径。
 *
 * 用例只用它验一件事（拉起的到底是哪一份）；拉起本身由 `src/stdio.ts` 自己解析同一格。
 */
const HOST_CLI = createRequire(import.meta.url).resolve("@ai-zen/agents-host");

/** 假端点回的那一句：断言逐字比，所以带一句不会被谁改写的话 */
const REPLY = "假答复：这一句来自假端点";
/** 用户写在 `-p` 后面那一句 */
const INSTRUCTION = "看看这个";
/** 管道里递进来的那份「文件」：两行，末尾带 `cat` 会补的那个换行 */
const PIPE_TEXT = "第一行素材\n第二行素材\n";
/** 连不上的端点：本机上没人听的端口，连过去当场 ECONNREFUSED */
const DEAD_ENDPOINT = "http://127.0.0.1:1/v1";

/** 一摊：临时根、数据根、工作目录、假端点 */
interface Bench {
  readonly root: string;
  readonly dataRoot: string;
  readonly project: string;
  readonly fake: FakeLlm;
}

const benches: Bench[] = [];

afterEach(async () => {
  for (const bench of benches.splice(0).reverse()) await dispose(bench);
  // 语言是模块级状态，而这一册共享一张模块图（`vitest.config.ts` 的 `isolate: false`）：跑过 `--help`
  // 就把它按环境锁成了一种。谁锁了不还原，谁就把语言塞给下一个跑到的文件
  setLocale(DEFAULT_LOCALE);
});

describe("stdio 那一档", () => {
  it("-p 一句话：stdout 逐字等于假端点回的那句、退出码 0，宿主那边一行会话都没建", async () => {
    const bench = await makeBench();
    const run = await runCli(bench, ["-p", "你好，宿主"]);

    expect(run.code).toBe(0);
    // 正文原样，只多末尾那一个换行：不吞、不加前缀、不加颜色
    expect(run.stdout).toBe(`${REPLY}\n`);

    // 拉起那一行的判据：第一格是宿主入口，不是 vitest 自己，也不是命令行自己（`dist/index.js`）——
    // 入口解析错了这一册的现象只是「发现文件一直不出现」，所以这一格要直接读那个进程的命令行
    const launched = launchArgs(
      (JSON.parse(await readFile(pathsFor(bench.dataRoot).hostFile, "utf8")) as { pid: number })
        .pid,
    );
    expect(launched[0]).toBe(process.execPath);
    expect(launched[1]).toBe(HOST_CLI);
    expect(launched[2]).toBe("serve");
    expect(launched).not.toContain(process.argv[1]);
    // 这一档不建会话行：跑完再连上去看，库里还是一张空表（`runOnce` 的全部意义就在这一格）
    const host = await openHost({ dataRoot: bench.dataRoot, entry: HOST_CLI });
    try {
      const listed = await host.api["session.list"].query({});
      expect(listed.sessions).toEqual([]);
    } finally {
      await host.close();
    }
  });

  it("stdin 加 -p：发出去的那一句是「指令、空行、正文」，stdout 仍是回答正文", async () => {
    const bench = await makeBench();
    const run = await runCli(bench, ["-p", INSTRUCTION], PIPE_TEXT);

    expect(run.code).toBe(0);
    expect(run.stdout).toBe(`${REPLY}\n`);

    // 线上那一句才是判据：正文只在中间原样过去，末尾 `cat` 补的那个换行去掉，两段之间空一行
    expect(lastUserText(bench.fake.requests)).toBe(`${INSTRUCTION}\n\n第一行素材\n第二行素材`);
  });

  it("宿主那边失败（模型指到连不上的端点）：退出码非 0、stdout 空、stderr 里有宿主给的那句中文成品句", async () => {
    const bench = await makeBench({ unreachable: true });
    const run = await runCli(bench, ["-p", "你好，宿主"]);

    expect(run.code).toBe(1);
    // stdout 只放正文，失败时它是空的 —— 后面接 `grep` 的那一条管道不该读到半句报错
    expect(run.stdout).toBe("");
    // 那句话是宿主写的（`models/eventStream.ts` 的「连不上「…」」），这一侧原样转手，不另拼一句
    expect(run.stderr).toContain(`连不上「${DEAD_ENDPOINT}/chat/completions」`);
  });

  it("stdin 为空且没有 -p：退出码非 0，stderr 一句说得清的话，stdout 空", async () => {
    const bench = await makeBench();
    const run = await runCli(bench, [], "");

    expect(run.code).toBe(2);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("没有输入");
  });

  it("--help：退出码 0，用法里列出 -p", async () => {
    const run = await runCli(null, ["--help"]);

    expect(run.code).toBe(0);
    expect(run.stdout).toContain("-p");
    expect(run.stdout).toContain("--print");
  });
});

/**
 * `--save` 那一档（行为账 10.7、10.8）：加了它才把这一次写成一段真会话。
 *
 * 三条判据：新会话的 id 走诊断流（stderr，管道那一侧看不见）；库里真的多了一段、那一句落在它身上；
 * 以及「上次打开的是哪一段」那一份账一个字节都不动。
 */
describe("stdio 那一档 / --save", () => {
  it("建会话、唤醒、投递、等它答完：id 打到 stderr，正文仍只走 stdout，退出码 0", async () => {
    const bench = await makeBench();
    const run = await runCli(bench, ["--save", "留一份"]);

    expect(run.code).toBe(0);
    expect(run.stdout).toBe(`${REPLY}\n`);

    const saved = /Saved session: (\S+)/.exec(run.stderr);
    expect(saved).not.toBeNull();
    const sessionId = saved![1]!;

    // 库里真的多了一段：只有那一段，id 就是打到 stderr 上那个
    const host = await openHost({ dataRoot: bench.dataRoot, entry: HOST_CLI });
    try {
      const listed = await host.api["session.list"].query({});
      expect(listed.sessions.map((row) => row.id)).toEqual([sessionId]);

      // 那一句与那一句答复都落在那一段的历史上（一次性那条路一行都不留，见上一条用例）
      const { messages } = await host.api["session.history"].query({ sessionId });
      const texts = messages.map((message) => JSON.stringify(message.content));
      expect(texts.some((text) => text.includes("留一份"))).toBe(true);
      expect(texts.some((text) => text.includes(REPLY))).toBe(true);
    } finally {
      await host.close();
    }
  });

  it("不挪「上次打开的是哪一段会话」：那一份账一个字节都不写（行为账 10.8）", async () => {
    const bench = await makeBench();
    const run = await runCli(bench, ["--save", "留一份"]);

    expect(run.code).toBe(0);
    // 脚本不该改动交互界面的续接位置：写了它，下次 `ai` 就会续接到一条管道结果上
    const entries = await readdir(bench.dataRoot, { recursive: true });
    expect(entries.filter((entry) => String(entry).includes("last-session"))).toEqual([]);
  });

  it("模型那一侧报错：退出码 1、stdout 空，但 id 照报 —— 那一行已经在库里了", async () => {
    const bench = await makeBench({ unreachable: true });
    const run = await runCli(bench, ["--save", "你好，宿主"]);

    expect(run.code).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain(`连不上「${DEAD_ENDPOINT}/chat/completions」`);

    // 报不报 id 的判据是「那一行存不存在」，不是这一趟成不成：`session.create` 已经落了行，那就得
    // 说清是哪一段（旧版要等回答可用才报，于是失败那趟留下一段会话却说不清是哪一段）
    const saved = /Saved session: (\S+)/.exec(run.stderr);
    expect(saved).not.toBeNull();
    // 而且交出去的那个 id 真的指得到一行（不是一句空话）
    const host = await openHost({ dataRoot: bench.dataRoot, entry: HOST_CLI });
    try {
      const listed = await host.api["session.list"].query({});
      expect(listed.sessions.map((row) => row.id)).toEqual([saved![1]!]);
    } finally {
      await host.close();
    }
  });
});

/**
 * 跑一次命令行：接管两个出口，交回退出码与两边各自收到的东西。
 *
 * `bench` 为 `null` 的那一条（用法那一档）不连宿主，于是也不需要一摊。
 *
 * stdin 那一格是喂进去的：进程里没有真的管道可造，而这一档读 stdin 的写法（`readStdin`）与「终端
 * 上不给 `-p`」那一支都由 `interactive: false` 覆盖 —— 用例要测的是「拼成哪一句发出去」，不是
 * Node 的流。
 */
async function runCli(
  bench: Bench | null,
  argv: readonly string[],
  stdin = "",
): Promise<{ code: number; stdout: string; stderr: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const take =
    (sink: string[]) =>
    (chunk: string | Uint8Array): boolean => {
      sink.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf-8"));
      return true;
    };
  const outSpy = vi.spyOn(process.stdout, "write").mockImplementation(take(out));
  const errSpy = vi.spyOn(process.stderr, "write").mockImplementation(take(err));
  try {
    const code = await main(argv, {
      readStdin: async () => stdin,
      interactive: false,
      ...(bench === null ? {} : { dataRoot: bench.dataRoot, cwd: bench.project }),
    });
    return { code, stdout: out.join(""), stderr: err.join("") };
  } finally {
    outSpy.mockRestore();
    errSpy.mockRestore();
  }
}

/**
 * 假端点收到的最后一次请求里，用户那一句。
 *
 * 段数组时只拼文字段：「发出去的那一句」是正文那一串字符，不是厂商的分片形状。
 */
function lastUserText(requests: readonly FakeLlmRequest[]): string {
  const body = requests.at(-1)?.body;
  const messages = (body?.["messages"] ?? []) as readonly Record<string, unknown>[];
  const user = messages.filter((message) => message["role"] === "user").at(-1);
  const content = user?.["content"];
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part) => {
      const section = part as Record<string, unknown>;
      return section["type"] === "text" && typeof section["text"] === "string"
        ? [section["text"] as string]
        : [];
    })
    .join("");
}

/**
 * 开一摊：临时根下三样位置 + 一台假端点 + 一份能解析出模型的配置。
 *
 * 配置写在起宿主之前：`runOnce` 要按 `defaultAgent` 读那条定义、按三级解析挑一台模型，两样缺一样
 * 就跑不起来。`autoTitle` 关掉：起名那一趟会再向模型要一句，而剧本是按次数发的。
 *
 * `unreachable` 那一档多一份端点与模型、并把 `defaultModel` 指过去：那种端点连得上才怪，举手就
 * 是「宿主那边失败」这一格。
 */
async function makeBench(options: { unreachable?: boolean } = {}): Promise<Bench> {
  const root = await mkdtemp(join(tmpdir(), "ai-zen-cli-stdio-"));
  const dataRoot = join(root, "data");
  const project = join(root, "project");
  // 这一代的东西在 `<数据根>/v2/` 下（`pathsFor` 是唯一出处），那一层要先建出来
  await mkdir(dirname(pathsFor(dataRoot).configFile), { recursive: true });
  await mkdir(project, { recursive: true });

  const fake = await startFakeLlm({
    port: 0,
    verify: false,
    script: [{ role: "assistant", content: REPLY, usage: { inputTokens: 3, outputTokens: 2 } }],
  });

  const endpoints = [
    { id: "fake", name: "假端点", apiKey: "fake-key", baseUrl: fake.baseUrl },
    ...(options.unreachable === true
      ? [{ id: "dead", name: "连不上的端点", apiKey: "fake-key", baseUrl: DEAD_ENDPOINT }]
      : []),
  ];
  const models = [
    { id: "fake-model", name: "假模型", endpointId: "fake", modelName: "fake-model" },
    ...(options.unreachable === true
      ? [{ id: "dead-model", name: "连不上的模型", endpointId: "dead", modelName: "dead-model" }]
      : []),
  ];
  await writeFile(
    pathsFor(dataRoot).configFile,
    JSON.stringify(
      {
        // 数据根里那一份 config.json：这一代写下的每一份都带 "version": 2（app/generation.ts）
        version: 2,
        endpoints,
        models,
      },
      null,
      2,
    ),
  );
  // 偏好那一半在 settings.json（`TRD.md` §18.3）：写在 config.json 里宿主已经不读了
  await writeSettingsFile(pathsFor(dataRoot).settingsFile, {
    defaultModel: options.unreachable === true ? "dead-model" : "fake-model",
    defaultAgent: "default",
    autoTitle: false,
  });

  const bench: Bench = { root, dataRoot, project, fake };
  benches.push(bench);
  return bench;
}

/** 收一摊：杀这一份数据根上的宿主 → 关假端点 → 删临时目录 */
async function dispose(bench: Bench): Promise<void> {
  await untilNoHosts(bench.dataRoot);
  await bench.fake.close();
  await rm(bench.root, { recursive: true, force: true });
  expect(hostPids(bench.dataRoot)).toEqual([]);
}

/**
 * 等到这一份数据根上真的没有宿主了。
 *
 * 不是「看一眼空了就走」（上一册踩过的那一格）：`openHost` 关的那一下不等可能还在跑的那一次重新
 * 发现，那一趟的 `ensureHost` 也许刚把子进程拉起来。所以「看见空的」要连着看见几次才算数，中途又
 * 冒出来一台就再杀一次 —— 重新发现一次只拉一回，这个环一定会停。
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
 * 读 `/proc`：那是内核手里那一份，不是我们从 `spawn` 这一侧记下来的 —— 这一档拉起的宿主不归本进程管，
 * 句柄也不出 `openHost` 的那张把手，所以「拉起的到底是哪一份」只能从这个进程自己身上读。别的平台没有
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
