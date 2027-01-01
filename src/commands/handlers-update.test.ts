import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { pathsFor } from "@ai-zen/agents-sdk";
import { ensureHost } from "@ai-zen/agents-sdk/server-client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { applyCliEnv, resolveCliEnv } from "../env.js";
import { DEFAULT_LOCALE, setLocale, t } from "../i18n/index.js";
import type { NpmCli, RunNpm } from "../npm.js";
import type { HostReturn } from "../host-status.js";
import type { ChatSession } from "../session.js";
import {
  runCommand,
  type ChatCommandHost,
  type CommandFlowHost,
  type CommandHostFacts,
  type CommandSessionHost,
  type CommandUiHost,
} from "./handlers.js";
import type { CommandClient } from "./types.js";
import { fakeClient } from "../test-support/fake-client.js";
import { benchClock } from "../test-support/clock.js";

const HOST_CLI = createRequire(import.meta.url).resolve("@ai-zen/agents-host");

const HOST_PKG = "@ai-zen/agents-host";
const NEWER = "999.0.1";
const OLDER = "0.0.1";

let root = "";
let dataRoot = "";
let CURRENT = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "ai-zen-cli-upgrade-"));
  dataRoot = join(root, "data");
  await mkdir(dataRoot, { recursive: true });
  const at = await ensureHost(pathsFor(dataRoot), { entry: HOST_CLI });
  at.spawned?.unref();
  CURRENT = at.info.version;
});

afterAll(async () => {
  await untilNoHosts(dataRoot);
  await rm(root, { recursive: true, force: true });
});

beforeEach(() => {
  applyCliEnv(
    resolveCliEnv({
      env: { ...process.env, AI_ZEN_DIR: dataRoot, AI_ZEN_SERVER_URL: "", AI_ZEN_SERVER_TOKEN: "" },
    }),
  );
  setLocale("zh");
});
afterEach(() => setLocale(DEFAULT_LOCALE));

interface CallRecord {
  method: string;
  verb: "query" | "mutate";
  params: Record<string, unknown>;
}

interface NpmCall {
  cli: NpmCli;
  args: string[];
}

interface Scenario {
  distTags?: Record<string, string> | string;
  tagsStatus?: number;
  upgradedVersion?: string;
  upgradeError?: string;
  hostMode?: "local" | "remote";
  hostLauncher?: boolean;
  waitHost?: (target: string) => Promise<HostReturn>;
}

function fakeNpm(scenario: Scenario, calls: NpmCall[]): RunNpm {
  return async (cli, args) => {
    calls.push({ cli, args });
    const status = scenario.tagsStatus ?? 0;
    if (status !== 0) return { code: status, stdout: "", stderr: "npm error code EAI_AGAIN" };
    const tags = scenario.distTags ?? { latest: OLDER, alpha: NEWER };
    const stdout = typeof tags === "string" ? tags : JSON.stringify(tags);
    return { code: 0, stdout, stderr: "" };
  };
}

function createHost(scenario: Scenario = {}) {
  const notices: Array<{ text: string; tone?: string }> = [];
  const calls: CallRecord[] = [];
  const npmCalls: NpmCall[] = [];

  const { client } = fakeClient(async (procedure, verb, input) => {
    const params = (input ?? {}) as Record<string, unknown>;
    calls.push({ method: procedure, verb: verb === "query" ? "query" : "mutate", params });
    if (verb === "query") throw new Error(`/upgrade 不该查 ${procedure}`);
    if (procedure !== "upgrades.upgrade") throw new Error(`/upgrade 不该改 ${procedure}`);
    if (scenario.upgradeError !== undefined) throw new Error(scenario.upgradeError);
    return {
      version: scenario.upgradedVersion ?? (params.version as string),
      restarting: true as const,
    };
  });

  const sessionHost: CommandSessionHost = {
    session: {
      session_id: "sess-1",
      agent_id: "default",
      workspace_id: "ws-1",
      messages: [],
      view: null,
    } as unknown as ChatSession,
    client: client as CommandClient,
    newSession: vi.fn(async () => "conv-new"),
    liveSessions: [],
    dropSession: vi.fn(),
  };
  const uiHost: CommandUiHost = {
    logger: () => {},
    notice: (text, tone) => notices.push({ text, tone }),
    clearTranscript: vi.fn(),
    toggleViewMode: vi.fn(() => "brief" as const),
    suspendTerminal: async (fn: () => void | Promise<void>) => {
      await fn();
    },
    openWizard: vi.fn(async () => {}),
    openKeyEditor: vi.fn(async () => {}),
    ensureKey: vi.fn(async () => true),
    pick: vi.fn(async () => "yes"),
    setInputText: vi.fn(),
    refreshLocale: vi.fn(),
    refreshTheme: vi.fn(),
    showDetail: vi.fn(async () => {}),
  };
  const flowHost: CommandFlowHost = { exit: vi.fn(), doExit: vi.fn(async () => {}) };
  const facts: CommandHostFacts = {
    hostMode: scenario.hostMode ?? "local",
    ...(scenario.hostLauncher === undefined ? {} : { hostLauncher: scenario.hostLauncher }),
    ...(scenario.waitHost === undefined ? {} : { waitHost: scenario.waitHost }),
    runNpm: fakeNpm(scenario, npmCalls),
  };
  const host: ChatCommandHost = { ...sessionHost, ...uiHost, ...flowHost, ...facts };
  return {
    host,
    notices,
    calls,
    npmCalls,
    text: () => notices.map((notice) => notice.text).join("\n"),
    errors: () => notices.filter((notice) => notice.tone === "error"),
  };
}

describe("/upgrade：已经是最新的就不告诉宿主", () => {
  it("registry 上没有比正在跑的那版更高的标签：只报一句，不问宿主也不重启", async () => {
    const { host, notices, calls, npmCalls, errors } = createHost({
      distTags: { latest: OLDER, alpha: CURRENT },
    });

    await runCommand("upgrade", "/upgrade", host);

    expect(npmCalls.map((call) => call.cli)).toEqual(["npm"]);
    expect(calls).toEqual([]);
    expect(host.exit).not.toHaveBeenCalled();
    expect(errors()).toEqual([]);
    expect(notices.at(-1)).toEqual({
      text: t("cmd.upgrade.newest", { version: CURRENT }),
      tone: "info",
    });
  });
});

describe("/upgrade：有新版本 → 告诉宿主 → 回连接屏", () => {
  it("挑全部标签里最高的那个（alpha 比 latest 新时选 alpha），把确切版本递上去，回执到了才回连接屏", async () => {
    const { host, calls, npmCalls, errors } = createHost({
      distTags: { latest: "999.0.0", alpha: NEWER },
    });

    await runCommand("upgrade", "/upgrade", host);

    const view = npmCalls[0]!;
    expect(view.cli).toBe("npm");
    expect(view.args.slice(0, 2)).toEqual(["view", HOST_PKG]);
    expect(view.args).toContain("dist-tags");
    expect(view.args).toContain("--json");
    expect(view.args).toContain("--prefer-online");

    expect(calls).toEqual([
      { method: "upgrades.upgrade", verb: "mutate", params: { version: NEWER } },
    ]);

    expect(host.exit).toHaveBeenCalledWith({
      backToConnect: t("cmd.upgrade.backToConnect", { version: NEWER }),
    });
    expect(errors()).toEqual([]);
    expect(npmCalls.filter((call) => call.cli === "npx")).toEqual([]);
  });

  it("上屏那句话用回执里的版本（宿主写下 pin 的那一版），不是自己打算递的那个字符串", async () => {
    const { host } = createHost({
      upgradedVersion: "999.1.0",
    });

    await runCommand("upgrade", "/upgrade", host);

    expect(host.exit).toHaveBeenCalledWith({
      backToConnect: t("cmd.upgrade.backToConnect", { version: "999.1.0" }),
    });
  });

  it("逐步骤报进度：查询 → 发现 → 交给宿主，一条不少（PRD 3.8）", async () => {
    const { host, notices } = createHost();

    await runCommand("upgrade", "/upgrade", host);

    expect(notices.map((notice) => notice.text)).toEqual([
      t("download.stage.resolving"),
      t("cmd.upgrade.found", { current: CURRENT, target: NEWER }),
      t("cmd.upgrade.handoff", { version: NEWER }),
    ]);
  });
});

describe("/upgrade：调宿主之前先问一句", () => {
  function capturePick(host: ChatCommandHost, answer: string | null) {
    const seen = { title: "", labels: [] as string[], values: [] as string[], times: 0 };
    host.pick = async (title, items) => {
      seen.times += 1;
      seen.title = title;
      seen.labels = items.map((item) => item.label);
      seen.values = items.map((item) => item.value);
      return answer;
    };
    return seen;
  }

  it("那一句三件事都说到：目标版本对着当前版本、宿主验完就退出、同机其他客户端也断开", async () => {
    const { host } = createHost();
    const seen = capturePick(host, "no");

    await runCommand("upgrade", "/upgrade", host);

    expect(seen.times).toBe(1);
    expect(seen.values).toEqual(["yes", "no"]);
    expect(seen.labels).toEqual([t("cmd.upgrade.confirm"), t("cmd.upgrade.cancel")]);
    expect(seen.title).toContain(NEWER);
    expect(seen.title).toContain(CURRENT);
    expect(seen.title).toContain(t("download.stage.installing"));
    expect(seen.title).toContain(t("download.stage.starting"));
    expect(seen.title).toContain("其他客户端");
  });

  it("选「否」：一次 `upgrades.upgrade` 都没有，不回连接屏，只说一句没有升级", async () => {
    const { host, calls, notices } = createHost();
    capturePick(host, "no");

    await runCommand("upgrade", "/upgrade", host);

    expect(calls).toEqual([]);
    expect(host.exit).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({
      text: t("cmd.upgrade.cancelled", { current: CURRENT }),
      tone: "info",
    });
  });

  it("Esc / 覆盖层被关掉（回 null）：与选「否」同一支，`upgrades.upgrade` 一次都没调", async () => {
    const { host, calls } = createHost();
    capturePick(host, null);

    await runCommand("upgrade", "/upgrade", host);

    expect(calls).toEqual([]);
    expect(host.exit).not.toHaveBeenCalled();
  });

  it("选「是」之后才调 `upgrades.upgrade`（顺序：先问、后交）", async () => {
    const { host, calls } = createHost();
    const seen = capturePick(host, "yes");

    await runCommand("upgrade", "/upgrade", host);

    expect(seen.times).toBe(1);
    expect(calls).toEqual([
      { method: "upgrades.upgrade", verb: "mutate", params: { version: NEWER } },
    ]);
    expect(host.exit).toHaveBeenCalledWith({
      backToConnect: t("cmd.upgrade.backToConnect", { version: NEWER }),
    });
  });
});

describe("/upgrade：两个失败各有各的人话（不静默、不假装成功）", () => {
  it("查不到 registry（npm 报错）：不问宿主，按错误语气说清", async () => {
    const { host, npmCalls, calls, errors } = createHost({ tagsStatus: 1 });

    await runCommand("upgrade", "/upgrade", host);

    expect(npmCalls.map((call) => call.cli)).toEqual(["npm"]);
    expect(calls).toEqual([]);
    expect(errors()).toEqual([
      { text: t("cmd.upgrade.tagsFailed", { pkg: HOST_PKG }), tone: "error" },
    ]);
    expect(host.exit).not.toHaveBeenCalled();
  });

  it("宿主把这一版拒了：原话上屏、不回连接屏（服务还在跑）", async () => {
    const rejection = "拿不到 999.0.1 这一版（registry 上没有）";
    const { host, calls, errors } = createHost({ upgradeError: rejection });

    await runCommand("upgrade", "/upgrade", host);

    expect(calls.filter((call) => call.method === "upgrades.upgrade")).toHaveLength(1);
    expect(errors()).toEqual([
      {
        text: t("cmd.upgrade.rejected", {
          version: NEWER,
          error: rejection,
          current: CURRENT,
        }),
        tone: "error",
      },
    ]);
    expect(host.exit).not.toHaveBeenCalled();
  });
});

describe("/upgrade：远端没有启动方式：明说做不了", () => {
  it("旧宿主没报这一格（不知道）：一句明说（不是静默、不是转圈），一次 npm 都不问、一次 `upgrades.upgrade` 都不发", async () => {
    const { host, notices, calls, npmCalls, text } = createHost({ hostMode: "remote" });

    await runCommand("upgrade", "/upgrade", host);

    expect(calls).toEqual([]);
    expect(npmCalls).toEqual([]);
    expect(notices).toHaveLength(1);
    expect(notices[0]!.tone).toBe("error");
    expect(text()).toContain("无法安装软件包");
    expect(text()).toContain("无法执行升级");
    expect(host.exit).not.toHaveBeenCalled();
  });

  it("宿主自报没有（launcher: false）：同一句照旧，`upgrades.upgrade` 一次都没发", async () => {
    const { host, notices, calls, npmCalls, text } = createHost({
      hostMode: "remote",
      hostLauncher: false,
    });

    await runCommand("upgrade", "/upgrade", host);

    expect(calls).toEqual([]);
    expect(npmCalls).toEqual([]);
    expect(notices).toEqual([
      {
        text: "当前连接的是远端宿主（按地址连接）：所在机器无法安装软件包，因此无法执行升级",
        tone: "error",
      },
    ]);
    expect(text()).toContain("无法安装软件包");
    expect(host.exit).not.toHaveBeenCalled();
  });
});

describe("/upgrade：远端有启动方式 → 走完一趟真升级", () => {
  it("告诉宿主之后等它按目标那一版回来：报一句「已升级」，再回连接屏", async () => {
    const waited: string[] = [];
    const { host, calls, notices } = createHost({
      hostMode: "remote",
      hostLauncher: true,
      waitHost: async (target) => {
        waited.push(target);
        return { kind: "returned", version: target };
      },
    });

    await runCommand("upgrade", "/upgrade", host);

    expect(calls).toEqual([
      { method: "upgrades.upgrade", verb: "mutate", params: { version: NEWER } },
    ]);
    expect(waited).toEqual([NEWER]);
    expect(notices.map((notice) => notice.text)).toEqual([
      t("download.stage.resolving"),
      t("cmd.upgrade.found", { current: CURRENT, target: NEWER }),
      t("cmd.upgrade.handoff", { version: NEWER }),
      t("cmd.upgrade.waiting", { version: NEWER }),
    ]);
    expect(host.exit).toHaveBeenCalledWith({
      backToConnect: t("cmd.upgrade.remoteDone", { version: NEWER }),
    });
  });

  it("已经是最新的（G55）：远端也明说无需升级，不问宿主也不等它回来", async () => {
    const waited: string[] = [];
    const { host, calls, notices, errors } = createHost({
      hostMode: "remote",
      hostLauncher: true,
      distTags: { latest: OLDER, alpha: CURRENT },
      waitHost: async (target) => {
        waited.push(target);
        return { kind: "never-returned", waitedMs: 1 };
      },
    });

    await runCommand("upgrade", "/upgrade", host);

    expect(calls).toEqual([]);
    expect(waited).toEqual([]);
    expect(errors()).toEqual([]);
    expect(host.exit).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({
      text: t("cmd.upgrade.newest", { version: CURRENT }),
      tone: "info",
    });
  });

  it("那台机器没起来（等满上界）：一句说清等了多少秒，不回连接屏装成功", async () => {
    const { host, calls } = createHost({
      hostMode: "remote",
      hostLauncher: true,
      waitHost: async () => ({ kind: "never-returned", waitedMs: 6000 }),
    });

    await runCommand("upgrade", "/upgrade", host);

    expect(calls).toEqual([
      { method: "upgrades.upgrade", verb: "mutate", params: { version: NEWER } },
    ]);
    expect(host.exit).toHaveBeenCalledWith({
      backToConnect: t("cmd.upgrade.remoteNotBack", { version: NEWER, seconds: 6 }),
    });
  });

  it("它起来了但不是那一版：说的是两个版本号，不折成「没起来」", async () => {
    const { host, calls } = createHost({
      hostMode: "remote",
      hostLauncher: true,
      waitHost: async () => ({ kind: "wrong-version", version: OLDER }),
    });

    await runCommand("upgrade", "/upgrade", host);

    expect(calls).toEqual([
      { method: "upgrades.upgrade", verb: "mutate", params: { version: NEWER } },
    ]);
    expect(host.exit).toHaveBeenCalledWith({
      backToConnect: t("cmd.upgrade.remoteWrongVersion", { version: NEWER, actual: OLDER }),
    });
  });

  it("拉不下来（宿主说 registry 上没有这一版）：原话上屏，不等它回来", async () => {
    const rejection = `「${NEWER}」升不了：registry 上没有它，磁盘上也不是这一版`;
    const waited: string[] = [];
    const { host, calls, errors } = createHost({
      hostMode: "remote",
      hostLauncher: true,
      upgradeError: rejection,
      waitHost: async (target) => {
        waited.push(target);
        return { kind: "returned", version: target };
      },
    });

    await runCommand("upgrade", "/upgrade", host);

    expect(calls).toEqual([
      { method: "upgrades.upgrade", verb: "mutate", params: { version: NEWER } },
    ]);
    expect(waited).toEqual([]);
    expect(errors()).toEqual([
      {
        text: t("cmd.upgrade.rejected", {
          version: NEWER,
          error: rejection,
          current: CURRENT,
        }),
        tone: "error",
      },
    ]);
    expect(host.exit).not.toHaveBeenCalled();
  });
});

function hostPids(at: string): number[] {
  try {
    const out = execFileSync("pgrep", ["-f", "--", `--ai-zen-dir ${at}`], { encoding: "utf8" });
    return out
      .split("\n")
      .map((line) => Number(line.trim()))
      .filter((pid) => Number.isInteger(pid) && pid > 0);
  } catch {
    return [];
  }
}

async function untilNoHosts(at: string, timeoutMs = 10_000): Promise<void> {
  const deadline = benchClock.now() + timeoutMs;
  let quiet = 0;
  while (benchClock.now() < deadline) {
    const pids = hostPids(at);
    if (pids.length === 0) {
      quiet += 1;
      if (quiet >= 4) return;
    } else {
      quiet = 0;
      for (const pid of pids) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
    }
    await benchClock.wait(40);
  }
  throw new Error(`这一份数据根上还有宿主没收掉：「${at}」（等了 ${timeoutMs}ms）`);
}
