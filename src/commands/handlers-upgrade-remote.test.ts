import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  App,
  ConfigPlugin,
  CredentialsPlugin,
  DefinitionsPlugin,
  MemoryBlobs,
  MemoryBlobsPlugin,
  MemoryStore,
  MemoryStorePlugin,
  SettingsPlugin,
  TrpcPlugin,
  UpgradesPlugin,
  factoryDocuments,
  pathsFor,
  readVersionPin,
  serviceOf,
  type Paths,
} from "@ai-zen/agents-sdk";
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
  readonly url: string;
  readonly port: number;
  readonly version: string;
}

const registryOk = (async () => new Response("{}", { status: 200 })) as typeof fetch;

async function startHost(at: {
  readonly paths: Paths;
  readonly store: MemoryStore;
  readonly blobs: MemoryBlobs;
  readonly version: string;
  readonly port: number;
  readonly launcher: boolean;
  readonly onExit: (code: number) => void;
}): Promise<RunningHost> {
  const app = new App({
    paths: at.paths,
    seed: factoryDocuments(),
    versions: { host: at.version, sdk: "test", core: "test" },
    launcher: at.launcher,
    fetch: registryOk,
    log: { info: () => {}, warn: () => {}, error: () => {} },
  });
  app.use(new MemoryStorePlugin(at.store));
  app.use(new MemoryBlobsPlugin(at.blobs));
  app.use(new SettingsPlugin());
  app.use(new ConfigPlugin());
  app.use(new DefinitionsPlugin());
  app.use(new CredentialsPlugin());
  app.use(new UpgradesPlugin({ requestExit: at.onExit }));
  app.use(new TrpcPlugin({ host: "127.0.0.1", port: at.port }));
  await app.start();
  const trpc = app.trpc;
  if (trpc?.url === undefined || trpc.port === undefined) {
    throw new Error("这根上没有起 trpc：用例装的那一颗不见了");
  }
  return { app, url: trpc.url, port: trpc.port, version: at.version };
}

async function stopHost(one: RunningHost | null): Promise<void> {
  if (one === null) return;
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
    client: input.handles.client,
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
      port = running.port;
    };

    await launch(CURRENT);
    token = serviceOf(running!.app, "credentials").create("test").token;
    const url = running!.url;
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
    const token = serviceOf(running.app, "credentials").create("test").token;
    const url = running.url;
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
          text: "当前连接的是远端宿主（按地址连接）：所在机器无法安装软件包，因此无法执行升级",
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

function readPin(paths: Paths): string | undefined {
  return readVersionPin(paths.versionPinFile)?.version;
}
