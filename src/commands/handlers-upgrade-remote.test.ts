import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  App,
  Credentials,
  MemoryBlobs,
  MemoryStore,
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

const CURRENT = "0.2.0";
const TARGET = "9.9.9";

interface RunningHost {
  readonly app: App;
  readonly listening: Listening;
  readonly version: string;
}

const registryOk = (async () => new Response("{}", { status: 200 })) as typeof fetch;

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
    discoveryFile: at.paths.hostFile,
    version: at.version,
    dataRoot: at.paths.dataRoot,
  });
  return { app, listening, version: at.version };
}

async function stopHost(one: RunningHost | null): Promise<void> {
  if (one === null) return;
  await one.listening.close();
  await one.app.stop();
}

const roots: string[] = [];
let running: RunningHost | null = null;

beforeEach(() => {
  setLocale("zh");
});
afterEach(async () => {
  setLocale(DEFAULT_LOCALE);
  await stopHost(running);
  running = null;
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function fakeSession(): ChatSession {
  return {
    sessionId: "sess-1",
    agentId: "default",
    workspaceId: "ws-1",
    messages: [],
    view: null,
  } as unknown as ChatSession;
}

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
    toggleViewMode: vi.fn(() => "brief" as const),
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

    let port = 0;
    let token = "";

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

      expect(exits).toEqual([{ backToConnect: t("cmd.upgrade.remoteDone", { version: TARGET }) }]);
      const after = await readHostStatus(cliEnv());
      expect(after).toMatchObject({ running: true, host: { version: TARGET } });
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
      const after = await readHostStatus(cliEnv());
      expect(after).toMatchObject({ running: true, host: { version: CURRENT } });
      expect(readPin(paths)).toBeUndefined();
    } finally {
      await handles.close();
    }
  }, 60_000);
});

function readPin(paths: HostPaths): string | undefined {
  return readVersionPin(paths.versionPinFile)?.version;
}
