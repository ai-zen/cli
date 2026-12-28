import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startFakeLlm } from "@ai-zen/fake-llm";
import type { FakeLlm, FakeLlmRequest } from "@ai-zen/fake-llm";
import { pathsFor } from "@ai-zen/agents-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_LOCALE, setLocale } from "./i18n/index.js";
import { main } from "./index.js";
import { openHost } from "./server-client/index.js";
import { benchClock } from "./test-support/clock.js";
import { seedEntities } from "./test-support/entities.js";
import { writeSettingsFile } from "./test-support/settings.js";

const HOST_CLI = createRequire(import.meta.url).resolve("@ai-zen/agents-host");

const REPLY = "假答复：这一句来自假端点";
const INSTRUCTION = "看看这个";
const PIPE_TEXT = "第一行素材\n第二行素材\n";
const DEAD_ENDPOINT = "http://127.0.0.1:1/v1";

interface Bench {
  readonly root: string;
  readonly dataRoot: string;
  readonly project: string;
  readonly fake: FakeLlm;
}

const benches: Bench[] = [];

const ENV_LANG = process.env.LANG;
const ENV_LOCALE_OVERRIDES = [process.env.LC_ALL, process.env.LC_MESSAGES];

// stdio 那一档每次运行都会按偏好与系统语言定语言：把系统语言钉成中文，这样断言里的中文是确定的。
beforeEach(() => {
  delete process.env.LC_ALL;
  delete process.env.LC_MESSAGES;
  process.env.LANG = "zh_CN.UTF-8";
});

afterEach(async () => {
  for (const bench of benches.splice(0).reverse()) await dispose(bench);
  setLocale(DEFAULT_LOCALE);
  if (ENV_LANG === undefined) delete process.env.LANG;
  else process.env.LANG = ENV_LANG;
  const [lcAll, lcMessages] = ENV_LOCALE_OVERRIDES;
  if (lcAll !== undefined) process.env.LC_ALL = lcAll;
  if (lcMessages !== undefined) process.env.LC_MESSAGES = lcMessages;
});

describe("stdio 那一档", () => {
  it("-p 一句话：stdout 逐字等于假端点回的那句、退出码 0，宿主那边一行会话都没建", async () => {
    const bench = await makeBench();
    const run = await runCli(bench, ["-p", "你好，宿主"]);

    expect(run.code).toBe(0);
    expect(run.stdout).toBe(`${REPLY}\n`);

    const launched = launchArgs(
      (JSON.parse(await readFile(pathsFor(bench.dataRoot).hostFile, "utf8")) as { pid: number })
        .pid,
    );
    expect(launched[0]).toBe(process.execPath);
    expect(launched[1]).toBe(HOST_CLI);
    expect(launched[2]).toBe("app");
    expect(launched).not.toContain(process.argv[1]);
    const host = await openHost({ dataRoot: bench.dataRoot, entry: HOST_CLI });
    try {
      const listed = await host.client.session.list.query({});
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

    expect(lastUserText(bench.fake.requests)).toBe(`${INSTRUCTION}\n\n第一行素材\n第二行素材`);
  });

  it("宿主那边失败（模型指到连不上的端点）：退出码非 0、stdout 空、stderr 里有宿主给的那句成品句", async () => {
    const bench = await makeBench({ unreachable: true });
    const run = await runCli(bench, ["-p", "你好，宿主"]);

    expect(run.code).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain(`Cannot connect to "${DEAD_ENDPOINT}/chat/completions"`);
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

describe("stdio 那一档 / --save", () => {
  it("建会话、唤醒、投递、等它答完：id 打到 stderr，正文仍只走 stdout，退出码 0", async () => {
    const bench = await makeBench();
    const run = await runCli(bench, ["--save", "留一份"]);

    expect(run.code).toBe(0);
    expect(run.stdout).toBe(`${REPLY}\n`);

    const saved = /已创建会话：(\S+)/.exec(run.stderr);
    expect(saved).not.toBeNull();
    const session_id = saved![1]!;

    const host = await openHost({ dataRoot: bench.dataRoot, entry: HOST_CLI });
    try {
      const listed = await host.client.session.list.query({});
      expect(listed.sessions.map((row) => row.id)).toEqual([session_id]);

      const { messages } = await host.client.session.history.query({ session_id });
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
    const entries = await readdir(bench.dataRoot, { recursive: true });
    expect(entries.filter((entry) => String(entry).includes("last-session"))).toEqual([]);
  });

  it("模型那一侧报错：退出码 1、stdout 空，但 id 照报 —— 那一行已经在库里了", async () => {
    const bench = await makeBench({ unreachable: true });
    const run = await runCli(bench, ["--save", "你好，宿主"]);

    expect(run.code).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain(`Cannot connect to "${DEAD_ENDPOINT}/chat/completions"`);

    const saved = /已创建会话：(\S+)/.exec(run.stderr);
    expect(saved).not.toBeNull();
    const host = await openHost({ dataRoot: bench.dataRoot, entry: HOST_CLI });
    try {
      const listed = await host.client.session.list.query({});
      expect(listed.sessions.map((row) => row.id)).toEqual([saved![1]!]);
    } finally {
      await host.close();
    }
  });
});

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

async function makeBench(options: { unreachable?: boolean } = {}): Promise<Bench> {
  const root = await mkdtemp(join(tmpdir(), "ai-zen-cli-stdio-"));
  const dataRoot = join(root, "data");
  const project = join(root, "project");
  await mkdir(pathsFor(dataRoot).generationDir, { recursive: true });
  await mkdir(project, { recursive: true });

  const fake = await startFakeLlm({
    port: 0,
    verify: false,
    script: [{ role: "assistant", content: REPLY, usage: { inputTokens: 3, outputTokens: 2 } }],
  });

  const endpoints = [
    { id: "fake", name: "假端点", api_key: "fake-key", base_url: fake.baseUrl },
    ...(options.unreachable === true
      ? [{ id: "dead", name: "连不上的端点", api_key: "fake-key", base_url: DEAD_ENDPOINT }]
      : []),
  ];
  const models = [
    { id: "fake-model", name: "假模型", endpoint_id: "fake", model_name: "fake-model" },
    ...(options.unreachable === true
      ? [{ id: "dead-model", name: "连不上的模型", endpoint_id: "dead", model_name: "dead-model" }]
      : []),
  ];
  seedEntities(pathsFor(dataRoot).databaseFile, { endpoints, models });
  await writeSettingsFile(pathsFor(dataRoot).settingsFile, {
    default_model: options.unreachable === true ? "dead-model" : "fake-model",
    default_agent: "default",
    auto_title: false,
  });

  const bench: Bench = { root, dataRoot, project, fake };
  benches.push(bench);
  process.env.AIZ_PREFERENCES_FILE = join(root, "preferences.json");
  return bench;
}

async function dispose(bench: Bench): Promise<void> {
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
