/**
 * 远端那一台真升级的整条链路：真宿主（真根、真过程表、真 ws 服务）、按地址连、`host.upgrade` 真写 pin、
 * 宿主以 75 退出，然后由「那一台机器上的启动方式」读 pin 把它按新版本拉起来。
 *
 * 这一册钉的是两件事，都是「写错了不报错、只是屏幕上转圈」的那一类：
 *
 * 1. **走完一趟**：宿主自报有启动方式（`host.initialize.launcher: true`）时，客户端那一串与本机那一台
 *    一样（挑版本 → `host.upgrade` → 等它回来），回来的必须是目标那一版，pin 由新起来的那一版清掉；
 * 2. **反证**：宿主自报没有启动方式，`/upgrade` 一个 `host.upgrade` 都不发、那一台照旧是原来那一版。
 *
 * 宿主是**真装配**的（`App` + 真 `upgrades` 模块 + `listen`），只有两样是替身：registry（这一条用例的
 * 答案不该由网络决定）与「重启」本身（真重启要另一个进程与另一个构建版本；这里是把同一份根按 pin
 * 上那一版重新装配起来）。客户端那一侧不替：`openHost` 真连、`readHostStatus` 真问。
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  App,
  Credentials,
  MemoryBlobs,
  MemoryStore,
  coreHandlers,
  coreProcedures,
  factoryDocuments,
  upgrades,
  wsServe,
} from "@ai-zen/agents-sdk";
import { pathsFor, readVersionPin, type HostPaths } from "@ai-zen/agents-sdk/host";
import { listen, type Listening } from "@ai-zen/agents-sdk/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { applyCliEnv, cliEnv, resolveCliEnv } from "../env.js";
import { readHostStatus } from "../host-status.js";
import { DEFAULT_LOCALE, setLocale, t } from "../i18n/index.js";
import type { RunNpm } from "../npm.js";
import type { ChatSession } from "../session.js";
import { openHost } from "../server-client/index.js";
import { runCommand, type ChatCommandHost } from "./handlers.js";

/** 最初那一台报的版本、以及这一趟要升到的那一版（都只是一个号，装着的是什么不在这一册的判据里） */
const CURRENT = "0.2.0";
const TARGET = "9.9.9";

/** 一台跑着的宿主：根 + 它的监听（停它要两样一起收） */
interface RunningHost {
  readonly app: App;
  readonly listening: Listening;
  readonly version: string;
}

/** 假的 registry：问哪个号都在（这一条用例判的是「客户端怎么走」，不是「registry 有没有」） */
const registryOk = (async () => new Response("{}", { status: 200 })) as typeof fetch;

/** 装配并起一台宿主：真 `App` + 真 `upgrades` 模块 + 真 ws 服务 */
async function startHost(at: {
  readonly paths: HostPaths;
  readonly store: MemoryStore;
  readonly blobs: MemoryBlobs;
  readonly version: string;
  readonly port: number;
  readonly launcher: boolean;
  readonly onExit: (code: number) => void;
}): Promise<RunningHost> {
  const app = new App({
    store: at.store,
    blobs: at.blobs,
    // 盘上那一份 config.json：这一代写下的每一份都带 "version": 2（app/generation.ts）
    config: { read: async () => ({ version: 2 }), write: async () => {} },
    paths: at.paths,
    seed: factoryDocuments(),
    versions: { host: at.version, sdk: "test", core: "test" },
    launcher: at.launcher,
    fetch: registryOk,
    serve: wsServe(),
    log: { warn: () => {}, error: () => {} },
  });
  app.install(upgrades({ requestExit: at.onExit }));
  await app.start();
  const listening = await listen({
    app,
    host: "127.0.0.1",
    port: at.port,
    procedures: coreProcedures,
    handlers: coreHandlers(app),
    discoveryFile: at.paths.hostFile,
    version: at.version,
    dataRoot: at.paths.dataRoot,
  });
  return { app, listening, version: at.version };
}

/** 停一台：先放开监听再停根（收尾那一趟要判 pin 的去留） */
async function stopHost(one: RunningHost | null): Promise<void> {
  if (one === null) return;
  await one.listening.close();
  await one.app.stop();
}

const roots: string[] = [];
let running: RunningHost | null = null;

beforeEach(() => {
  // 断言的是中文文案（消息词典），锁死语言，不受环境 LANG 影响
  setLocale("zh");
});
// 语言是模块级状态，而这一份与别人共享一份模块图（`isolate: false`）：锁了就要还原
afterEach(async () => {
  setLocale(DEFAULT_LOCALE);
  await stopHost(running);
  running = null;
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** 这一条命令不碰会话，但接口上它必填 */
function fakeSession(): ChatSession {
  return {
    sessionId: "sess-1",
    agentId: "default",
    workspaceId: "ws-1",
    messages: [],
    view: null,
  } as unknown as ChatSession;
}

/** 假 npm：只回答 `npm view` 的 dist-tags（挑版本那一步照旧走真代码） */
function fakeNpm(target: string): RunNpm {
  return async (_cli, args) => {
    if (args[0] !== "view") return { code: 1, stdout: "", stderr: "unexpected npm call" };
    return { code: 0, stdout: JSON.stringify({ latest: target }), stderr: "" };
  };
}

function chatHostOf(input: {
  readonly handles: Awaited<ReturnType<typeof openHost>>;
  readonly notices: Array<{ text: string; tone?: string }>;
  readonly exits: unknown[];
  readonly target: string;
}): ChatCommandHost {
  return {
    session: fakeSession(),
    api: input.handles.api,
    logger: () => {},
    notice: (text, tone) => input.notices.push({ text, tone }),
    clearTranscript: vi.fn(),
    exit: (value) => input.exits.push(value),
    suspendTerminal: async (fn) => {
      await fn();
    },
    openWizard: vi.fn(async () => {}),
    openKeyEditor: vi.fn(async () => {}),
    ensureKey: vi.fn(async () => true),
    doExit: vi.fn(async () => {}),
    pick: vi.fn(async () => "yes"),
    showDetail: vi.fn(async () => {}),
    askForm: vi.fn(async () => ({ action: "cancel" as const })),
    newSession: vi.fn(async () => "conv-new"),
    liveSessions: [],
    dropSession: vi.fn(),
    setInputText: vi.fn(),
    refreshLocale: vi.fn(),
    localHost: false,
    hostMode: input.handles.mode,
    ...(input.handles.launcher === undefined ? {} : { hostLauncher: input.handles.launcher }),
    enterWorkspace: vi.fn(async () => {}),
    runNpm: fakeNpm(input.target),
  };
}

describe("/upgrade：真远端 + 会按 pin 重拉它的启动方式", () => {
  it("走完一趟真升级：回来的是目标那一版，pin 被新起来的那一版清掉", async () => {
    const root = await mkdtemp(join(tmpdir(), "ai-zen-cli-remote-upgrade-"));
    roots.push(root);
    const paths = pathsFor(join(root, "data"));
    const store = new MemoryStore();
    const blobs = new MemoryBlobs();

    /** 启动方式钉在同一个端口上：远端那一台的地址不会跟着一次升级换掉 */
    let port = 0;
    let token = "";

    /**
     * 起一台；它请以 75 退出时就是「那一台的启动方式」接手的那一刻：先收掉这一台，再读 pin 按 pin 上
     * 那一版把下一台拉起来（同一个端口、同一份库，于是令牌照旧认）。
     */
    const launch = async (version: string): Promise<void> => {
      running = await startHost({
        paths,
        store,
        blobs,
        version,
        port,
        launcher: true,
        onExit: (code) => {
          if (code !== 75) return;
          // 答复先出去、再收这一台（与宿主那边 `setImmediate` 同一个次序）
          setImmediate(() => {
            void (async () => {
              await stopHost(running);
              running = null;
              const pin = readPin(paths);
              const next = pin ?? version;
              for (let attempt = 0; ; attempt += 1) {
                try {
                  await launch(next);
                  return;
                } catch (error) {
                  if (attempt >= 20) throw error;
                  await new Promise((resolve) => setTimeout(resolve, 50));
                }
              }
            })();
          });
        },
      });
      port = running.listening.port;
    };

    await launch(CURRENT);
    token = new Credentials(running!.app).create("test").token;
    const url = running!.listening.url;
    applyCliEnv(
      resolveCliEnv({
        env: {
          ...process.env,
          AI_ZEN_DIR: paths.dataRoot,
          AI_ZEN_SERVER_URL: url,
          AI_ZEN_SERVER_TOKEN: token,
        },
      }),
    );

    const handles = await openHost({ url, token, dataRoot: paths.dataRoot });
    try {
      expect(handles.mode).toBe("remote");
      expect(handles.launcher).toBe(true);

      const notices: Array<{ text: string; tone?: string }> = [];
      const exits: unknown[] = [];
      await runCommand(
        "upgrade",
        "/upgrade",
        chatHostOf({ handles, notices, exits, target: TARGET }),
      );

      // 客户端那一侧说的是「已升级到目标那一版」，然后回连接屏
      expect(exits).toEqual([{ backToConnect: t("cmd.upgrade.remoteDone", { version: TARGET }) }]);
      // 那一台真的起来的是目标那一版（同一个地址上问出来的读数）
      const after = await readHostStatus(cliEnv());
      expect(after).toMatchObject({ running: true, host: { version: TARGET } });
      // pin 的活这一趟走完了：正跑着的那一版就是它写的那一版，所以已经清掉
      expect(readPin(paths)).toBeUndefined();
    } finally {
      await handles.close();
    }
  }, 60_000);

  it("反证：宿主自报没有启动方式 → 一句明说、一个 `host.upgrade` 都不发，那一台照旧是原来那一版", async () => {
    const root = await mkdtemp(join(tmpdir(), "ai-zen-cli-remote-no-launcher-"));
    roots.push(root);
    const paths = pathsFor(join(root, "data"));
    const store = new MemoryStore();
    const blobs = new MemoryBlobs();

    running = await startHost({
      paths,
      store,
      blobs,
      version: CURRENT,
      port: 0,
      launcher: false,
      onExit: () => {
        throw new Error("没有启动方式的一台不该被叫去退出");
      },
    });
    const token = new Credentials(running.app).create("test").token;
    const url = running.listening.url;
    applyCliEnv(
      resolveCliEnv({
        env: {
          ...process.env,
          AI_ZEN_DIR: paths.dataRoot,
          AI_ZEN_SERVER_URL: url,
          AI_ZEN_SERVER_TOKEN: token,
        },
      }),
    );

    const handles = await openHost({ url, token, dataRoot: paths.dataRoot });
    try {
      expect(handles.mode).toBe("remote");
      expect(handles.launcher).toBe(false);

      const notices: Array<{ text: string; tone?: string }> = [];
      const exits: unknown[] = [];
      await runCommand(
        "upgrade",
        "/upgrade",
        chatHostOf({ handles, notices, exits, target: TARGET }),
      );

      expect(exits).toEqual([]);
      expect(notices).toEqual([
        {
          text: "这一台是远端按地址连的：它那台机器上没有替我装包的路，升级这一步做不了",
          tone: "error",
        },
      ]);
      // 那一台一动没动：还在跑原来那一版，盘上也没有多出 pin
      const after = await readHostStatus(cliEnv());
      expect(after).toMatchObject({ running: true, host: { version: CURRENT } });
      expect(readPin(paths)).toBeUndefined();
    } finally {
      await handles.close();
    }
  }, 60_000);
});

/** 盘上那条 pin 此刻写的是哪一版（没有就是 `undefined`） */
function readPin(paths: HostPaths): string | undefined {
  // 走 SDK 的读法：pin 的形状与位置只有那一处（`host/versionPin.ts` 的 `readVersionPin`）
  return readVersionPin(paths.versionPinFile)?.version;
}
