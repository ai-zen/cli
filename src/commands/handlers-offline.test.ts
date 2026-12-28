import { spawn, type ChildProcess } from "node:child_process";
import {
  clearHostFile,
  clearVersionPin,
  isProcessAlive,
  pathsFor,
  readVersionPin,
  writeHostFile,
} from "@ai-zen/agents-sdk";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_LOCALE, setLocale, t } from "../i18n/index.js";
import type { RunNpm } from "../npm.js";
import type { ChatSession } from "../session.js";
import { fakeClient } from "../test-support/fake-client.js";
import { useTempAiZenDir } from "../test-support/temp-dir.js";
import type { NoticeTone } from "../types/index.js";
import { offlineHost } from "../tui/offline-host.js";
import { runCommand, type ChatCommandHost } from "./handlers.js";

const zen = useTempAiZenDir("aiz-cli-offline-");
const children: ChildProcess[] = [];

beforeEach(() => {
  zen.pin();
  setLocale("zh");
  clearHostFile(pathsFor(zen.dir).hostFile);
  clearVersionPin(pathsFor(zen.dir).versionPinFile);
});
afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  setLocale(DEFAULT_LOCALE);
});
afterAll(() => zen.cleanup());

function idleProcess(): number {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
  });
  children.push(child);
  if (child.pid === undefined) throw new Error("没起来一个空闲进程");
  return child.pid;
}

function writeHostFileWith(pid: number, version = "1.0.0"): void {
  writeHostFile(pathsFor(zen.dir).hostFile, {
    pid,
    url: "ws://127.0.0.1:1",
    version,
    dataRoot: zen.dir,
    started_at: new Date().toISOString(),
  });
}

function fakeNpm(target: string): RunNpm {
  return async (_cli, args) =>
    args[0] === "view"
      ? { code: 0, stdout: JSON.stringify({ latest: target }), stderr: "" }
      : { code: 1, stdout: "", stderr: "unexpected npm call" };
}

interface Harness {
  readonly host: ChatCommandHost;
  readonly notices: Array<{ text: string; tone?: NoticeTone }>;
  readonly exits: unknown[];
}

function harnessOf(
  options: {
    mode?: "local" | "remote";
    pick?: string | null;
    runNpm?: RunNpm;
    client?: ChatCommandHost["client"];
  } = {},
): Harness {
  const notices: Array<{ text: string; tone?: NoticeTone }> = [];
  const exits: unknown[] = [];
  const handles = offlineHost({
    mode: options.mode ?? "local",
    ...(options.mode === "remote" ? { url: "wss://remote.example.com" } : {}),
  });
  const host: ChatCommandHost = {
    session: null as unknown as ChatSession,
    client: options.client ?? handles.client,
    modules: handles.modules,
    offline: true,
    logger: () => {},
    notice: (text, tone) => void notices.push({ text, tone }),
    clearTranscript: vi.fn(),
    toggleViewMode: vi.fn(() => "detailed" as const),
    exit: (value) => void exits.push(value),
    suspendTerminal: async (fn) => {
      await fn();
    },
    openWizard: vi.fn(async () => {}),
    openKeyEditor: vi.fn(async () => {}),
    ensureKey: vi.fn(async () => false),
    doExit: vi.fn(),
    pick: vi.fn(async () => options.pick ?? null),
    askForm: vi.fn(async () => null),
    newSession: vi.fn(async () => ""),
    liveSessions: [],
    dropSession: vi.fn(),
    setInputText: vi.fn(),
    refreshLocale: vi.fn(),
    showDetail: vi.fn(async () => {}),
    localHost: true,
    hostMode: handles.mode,
    enterWorkspace: vi.fn(async () => {}),
    ...(options.runNpm === undefined ? {} : { runNpm: options.runNpm }),
  };
  return { host, notices, exits };
}

describe("没连上宿主时 /shutdown：本机那一台按发现文件里的 pid 结束", () => {
  it("宿主过程叫不动（没连上）→ 结束本机进程，回连接屏", async () => {
    const pid = idleProcess();
    writeHostFileWith(pid);
    const { host, exits, notices } = harnessOf({ pick: "yes" });

    await runCommand("shutdown", "/shutdown", host);

    expect(isProcessAlive(pid)).toBe(false);
    expect(exits).toEqual([{ backToConnect: t("cmd.shutdown.done") }]);
    expect(notices.filter((one) => one.tone === "error")).toEqual([]);
  });

  it("本机没有活着的宿主：说一句没有可关的，不回连接屏", async () => {
    const { host, exits, notices } = harnessOf({ pick: "yes" });

    await runCommand("shutdown", "/shutdown", host);

    expect(notices.at(-1)).toEqual({ text: t("cmd.shutdown.notRunning"), tone: "error" });
    expect(exits).toEqual([]);
  });

  it("远端宿主没连上：说清别处的机器做不了，也不去动本机那一台", async () => {
    const pid = idleProcess();
    writeHostFileWith(pid);
    const { host, exits, notices } = harnessOf({ mode: "remote", pick: "yes" });

    await runCommand("shutdown", "/shutdown", host);

    expect(isProcessAlive(pid)).toBe(true);
    expect(notices.at(-1)?.text).toContain(t("host.notConnected"));
    expect(notices.at(-1)?.text).toContain("远端宿主");
    expect(exits).toEqual([]);
  });

  it("连得上：走宿主的 host.shutdown，本机进程不归 cli 下手", async () => {
    const pid = idleProcess();
    writeHostFileWith(pid);
    const { client } = fakeClient((procedure) =>
      procedure === "host.shutdown" ? { accepted: true } : undefined,
    );
    const { host, exits } = harnessOf({
      pick: "yes",
      client: client as ChatCommandHost["client"],
    });

    await runCommand("shutdown", "/shutdown", host);

    expect(isProcessAlive(pid)).toBe(true);
    expect(exits).toEqual([{ backToConnect: t("cmd.shutdown.done") }]);
  });

  it("没按确认：一句都没往宿主或进程发", async () => {
    const pid = idleProcess();
    writeHostFileWith(pid);
    const { host, exits, notices } = harnessOf({ pick: "no" });

    await runCommand("shutdown", "/shutdown", host);

    expect(isProcessAlive(pid)).toBe(true);
    expect(exits).toEqual([]);
    expect(notices.at(-1)?.text).toBe(t("cmd.shutdown.cancelled"));
  });
});

describe("没连上宿主时 /upgrade：cli 替本机记下下次启动的版本并把它停掉", () => {
  it("宿主自己换不了版本 → 写 pin、停掉旧宿主、回连接屏", async () => {
    const pid = idleProcess();
    writeHostFileWith(pid, "1.0.0");
    const { host, exits, notices } = harnessOf({ pick: "yes", runNpm: fakeNpm("2.0.0") });

    await runCommand("upgrade", "/upgrade", host);

    expect(readVersionPin(pathsFor(zen.dir).versionPinFile)?.version).toBe("2.0.0");
    expect(isProcessAlive(pid)).toBe(false);
    expect(exits).toEqual([{ backToConnect: t("cmd.upgrade.offlineDone", { version: "2.0.0" }) }]);
    expect(notices.filter((one) => one.tone === "error")).toEqual([]);
  });

  it("本机压根没有宿主在跑：照样记下版本，回连接屏说清下一步", async () => {
    const { host, exits, notices } = harnessOf({ pick: "yes", runNpm: fakeNpm("2.0.0") });

    await runCommand("upgrade", "/upgrade", host);

    expect(readVersionPin(pathsFor(zen.dir).versionPinFile)?.version).toBe("2.0.0");
    expect(notices.map((one) => one.text)).toContain(
      t("cmd.upgrade.pinnedNotRunning", { version: "2.0.0" }),
    );
    expect(exits).toEqual([{ backToConnect: t("cmd.upgrade.offlineDone", { version: "2.0.0" }) }]);
  });

  it("发现文件里报的版本已经不旧（比最新 tag 新）：一句「已是最新」，一个字节都不写", async () => {
    writeHostFileWith(idleProcess(), "9.0.0");
    const { host, exits, notices } = harnessOf({ pick: "yes", runNpm: fakeNpm("2.0.0") });

    await runCommand("upgrade", "/upgrade", host);

    expect(notices.at(-1)?.text).toBe(t("cmd.upgrade.newest", { version: "9.0.0" }));
    expect(readVersionPin(pathsFor(zen.dir).versionPinFile)).toBeUndefined();
    expect(exits).toEqual([]);
  });

  it("远端宿主没连上：说清远端升级只在连上以后做，不去写本机的 pin", async () => {
    const { host, exits, notices } = harnessOf({
      mode: "remote",
      pick: "yes",
      runNpm: fakeNpm("2.0.0"),
    });

    await runCommand("upgrade", "/upgrade", host);

    expect(readVersionPin(pathsFor(zen.dir).versionPinFile)).toBeUndefined();
    expect(notices.filter((one) => one.tone === "error").length).toBeGreaterThan(0);
    expect(exits).toEqual([]);
  });
});
