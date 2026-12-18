/**
 * `/upgrade` —— 客户端那一半：查发布标签 → 挑最高的一版 → 跟正在跑的那版比 → 交给宿主。
 *
 * 这一组用例钉的是需求，不是实现：
 *
 * | 需求 | 用例 |
 * |---|---|
 * | 在所有发布标签里挑版本最高的（alpha 比 latest 新时选 alpha） | 「有新版本」那条断言递上去的是 alpha |
 * | 不比宿主正在跑的那版新就不告诉它 | 「已是最新」那条 |
 * | 告诉宿主的是确切版本号，且只有这一格 | 「有新版本」那条的入参断言 |
 * | 回执到了才回连接屏，句子用回执里的那一版 | 「有新版本」那条的 `exit` 断言 |
 * | 宿主拒绝时原话上屏、不回连接屏 | 「宿主拒绝」那条 |
 * | 客户端不再预下、不再记版本（pin 归宿主） | 「一次 npx 都不跑」 |
 * | 逐步骤报进度 | 「逐步骤报进度」那条 |
 * | 调宿主之前问一次，三件事说清（目标版本 / 宿主做哪一半 / 会踢掉谁） | 「调宿主之前先问一句」那三条 |
 * | 选「否」时一次 `host.upgrade` 都没有 | 「选「否」」那条 |
 * | 远端那一台自报了启动方式：走完一趟真升级，等它按目标那一版回来 | 「远端有启动方式」那三条 |
 * | 远端那一台没有启动方式（自报没有 / 旧宿主没报）：明说做不了、不发 `host.upgrade` | 「远端没有启动方式」那两条 |
 *
 * npm 一次都不真跑：`ChatCommandHost.runNpm` 是注入口（与 `notice` / `api` 同一个路子），这里的假
 * 实现只按 argv 回答，于是「查发布标签」在 CI 里不连 registry。
 *
 * **宿主那一版是真读的**：`current` 由 `host-status.ts` 的 `readHostStatus` 交（它与 `--server-status`
 * 是同一个读数，见那一份文件头），而它是模块级 import、不是注入的 —— 所以这一份用例真起一台宿主。
 * 那一台只为一件事活着：让「正在跑的是哪一版」有一个真读数。`host.upgrade` 仍然是假的（这一条过程
 * 一叫就把宿主关掉，用例要验的是客户端递了什么、回执怎么用）。
 */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { pathsFor } from "@ai-zen/agents-sdk/host";
import { ensureHost } from "@ai-zen/agents-sdk/server-client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { applyCliEnv, resolveCliEnv } from "../env.js";
import { DEFAULT_LOCALE, setLocale, t } from "../i18n/index.js";
import type { NpmCli, RunNpm } from "../npm.js";
import type { HostReturn } from "../host-status.js";
import type { ChatSession } from "../session.js";
import { runCommand, type ChatCommandHost } from "./handlers.js";
import type { CommandApi } from "./types.js";
import { benchClock } from "../test-support/clock.js";

/** 宿主真正的入口：包自己的 `exports` 的 `.` 就是指它，所以解析它，不拼路径 */
const HOST_CLI = createRequire(import.meta.url).resolve("@ai-zen/agents-host");

const HOST_PKG = "@ai-zen/agents-host";
/** registry 上比正在跑的那一版新的那一格（发布常态：alpha 比 latest 新） */
const NEWER = "999.0.1";
const OLDER = "0.0.1";

let root = "";
let dataRoot = "";
/** 正在跑的宿主自报的那一版（`host.initialize` 那一帧里的 `version`） */
let CURRENT = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "ai-zen-cli-upgrade-"));
  dataRoot = join(root, "data");
  await mkdir(dataRoot, { recursive: true });
  // `entry` 显式给：不给的话拉起宿主那一趟读的是本进程的 `argv[1]`，在 vitest 的 fork 里那是
  // vitest 自己的工作脚本
  const at = await ensureHost(pathsFor(dataRoot), { entry: HOST_CLI });
  at.spawned?.unref();
  CURRENT = at.info.version;
});

afterAll(async () => {
  await untilNoHosts(dataRoot);
  await rm(root, { recursive: true, force: true });
});

beforeEach(() => {
  // 数据根钉到上面那一摊上（宿主把发现文件与令牌写在那儿，`readHostStatus` 也从那儿读）；
  // 地址与令牌那两格清掉：`readHostStatus` 见到 `AI_ZEN_SERVER_URL` 会转去连那一台，机器上谁设过
  // 它，这一份用例就测的不是本机那一台了
  applyCliEnv(
    resolveCliEnv({
      env: { ...process.env, AI_ZEN_DIR: dataRoot, AI_ZEN_SERVER_URL: "", AI_ZEN_SERVER_TOKEN: "" },
    }),
  );
  // 断言的是中文文案（消息词典），锁死语言，不受环境 LANG 影响
  setLocale("zh");
});
// 语言是模块级状态，而这一份与别人共享一份模块图（`isolate: false`）：锁了就要还原
afterEach(() => setLocale(DEFAULT_LOCALE));

/** 一次过程调用的记录 */
interface CallRecord {
  method: string;
  verb: "query" | "mutate";
  params: Record<string, unknown>;
}

/** 一次 npm 调用的记录（argv 原样） */
interface NpmCall {
  cli: NpmCli;
  args: string[];
}

/** 这一幕剧本：谁怎么答 */
interface Scenario {
  /** `npm view … dist-tags` 的 stdout（对象或原样字符串） */
  distTags?: Record<string, string> | string;
  /** `npm view` 的退出码（非 0 = registry 连不上 / npm 不可用） */
  tagsStatus?: number;
  /** `host.upgrade` 回执里的版本（缺省 = 递上去的那一版） */
  upgradedVersion?: string;
  /** `host.upgrade` 的拒绝原话（宿主渲染好的人话）；给了就当它报错 */
  upgradeError?: string;
  /** 这一条连接是怎么连上的（缺省本机那一台）：远端按地址连的那一台要看它自报的启动方式 */
  hostMode?: "local" | "remote";
  /** 那一台自报的 `host.initialize.launcher`：缺省不给 = 旧宿主没这一格（不知道） */
  hostLauncher?: boolean;
  /** 「等它按新那一版回来」那一步的替身：缺省是 `waitForHostReturn`，这一组用例不真等三分钟 */
  waitHost?: (target: string) => Promise<HostReturn>;
}

/** 假的 npm：只回答 `npm view`，别的命令行一次都不跑 */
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

  // 这一条命令只碰一条过程：`host.upgrade`（换过去）。正在跑哪一版由 `readHostStatus` 读，不经过这里
  const api = new Proxy({} as CommandApi, {
    get(_target, property: string) {
      return {
        query: async (params: Record<string, unknown> = {}) => {
          calls.push({ method: property, verb: "query", params });
          throw new Error(`/upgrade 不该查 ${property}`);
        },
        mutate: async (params: Record<string, unknown> = {}) => {
          calls.push({ method: property, verb: "mutate", params });
          if (property !== "host.upgrade") throw new Error(`/upgrade 不该改 ${property}`);
          if (scenario.upgradeError !== undefined) throw new Error(scenario.upgradeError);
          return {
            version: scenario.upgradedVersion ?? (params.version as string),
            restarting: true as const,
          };
        },
      };
    },
  });

  const host: ChatCommandHost = {
    session: {
      sessionId: "sess-1",
      agentId: "default",
      workspaceId: "ws-1",
      messages: [],
      view: null,
    } as unknown as ChatSession,
    api,
    // 这条命令不写本机话，但接口上它是必填的（日志出口从参数上递）
    logger: () => {},
    notice: (text, tone) => notices.push({ text, tone }),
    clearTranscript: vi.fn(),
    toggleViewMode: vi.fn(() => "brief" as const),
    exit: vi.fn(),
    suspendTerminal: async (fn: () => void | Promise<void>) => {
      await fn();
    },
    openWizard: vi.fn(async () => {}),
    openKeyEditor: vi.fn(async () => {}),
    ensureKey: vi.fn(async () => true),
    doExit: vi.fn(async () => {}),
    // 缺省「问就答是」：没有单独安排的用例走的是「确认之后交给宿主」那一路。
    // 要验「否」与「问什么」的用例自己换一个（`capturePick`）。
    pick: vi.fn(async () => "yes"),
    showDetail: vi.fn(async () => {}),
    askForm: vi.fn(async () => ({ action: "cancel" as const })),
    newSession: vi.fn(async () => "conv-new"),
    liveSessions: [],
    // 这条命令不删会话，但接口上它是必填的（`/delete` 那一手动登记表的口子）
    dropSession: vi.fn(),
    setInputText: vi.fn(),
    refreshLocale: vi.fn(),
    localHost: true,
    // 这一台是本机那一台（发现文件 + 拉起）还是按地址连的那一台；远端那一台另外看它自报的启动方式
    hostMode: scenario.hostMode ?? "local",
    ...(scenario.hostLauncher === undefined ? {} : { hostLauncher: scenario.hostLauncher }),
    ...(scenario.waitHost === undefined ? {} : { waitHost: scenario.waitHost }),
    enterWorkspace: vi.fn(async () => {}),
    runNpm: fakeNpm(scenario, npmCalls),
  };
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
      // 两个 tag 都不比正在跑的那一版新
      distTags: { latest: OLDER, alpha: CURRENT },
    });

    await runCommand("upgrade", "/upgrade", host);

    // 只查了一次 registry；`host.upgrade` 一次都没调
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

    // 查：带 `--prefer-online`（不加会被 npm 的元数据缓存把「有新版」读成「已是最新」）
    const view = npmCalls[0]!;
    expect(view.cli).toBe("npm");
    expect(view.args.slice(0, 2)).toEqual(["view", HOST_PKG]);
    expect(view.args).toContain("dist-tags");
    expect(view.args).toContain("--json");
    expect(view.args).toContain("--prefer-online");

    // 交：入参只有确切版本号这一格（不递范围、不递 tag）
    expect(calls).toEqual([{ method: "host.upgrade", verb: "mutate", params: { version: NEWER } }]);

    // 回了 `restarting` 就回连接屏（宿主马上要退出，留着只会看到一串重连失败）
    expect(host.exit).toHaveBeenCalledWith({
      backToConnect: t("cmd.upgrade.backToConnect", { version: NEWER }),
    });
    expect(errors()).toEqual([]);
    // 一次 npx 都不跑（预下那一步已经不在客户端了）
    expect(npmCalls.filter((call) => call.cli === "npx")).toEqual([]);
  });

  it("上屏那句话用回执里的版本（宿主写下 pin 的那一版），不是自己打算递的那个字符串", async () => {
    const { host } = createHost({
      // 宿主归一过之后回了一个不同的号：屏幕上该相信它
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

/**
 * 调宿主之前的那一次确认（「逐步骤显示进度；装完确认再重启」）。
 *
 * 装包与拉起归启动方式之后，客户端看不见「装完」那一刻，于是确认只能落在交之前 —— 而且只许
 * 问此刻真知道的事：目标是哪一版（对着正在跑的哪一版）、宿主做哪一半、这台机器上还有谁会被
 * 断开。
 */
describe("/upgrade：调宿主之前先问一句", () => {
  /** 接管选择器：记下标题与两个选项，并立即作答 */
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

    // 两档（是 / 否），与 `/shutdown` 同一个交互形状
    expect(seen.times).toBe(1);
    expect(seen.values).toEqual(["yes", "no"]);
    expect(seen.labels).toEqual([t("cmd.upgrade.confirm"), t("cmd.upgrade.cancel")]);
    // ① 目标是哪一版，对着正在跑的哪一版
    expect(seen.title).toContain(NEWER);
    expect(seen.title).toContain(CURRENT);
    // ② 宿主做哪一半（验完退出），装包与拉起归启动方式 —— 用的是词典里那两句阶段文案
    expect(seen.title).toContain(t("download.stage.installing"));
    expect(seen.title).toContain(t("download.stage.starting"));
    // ③ 会踢掉谁：一台机器一个宿主，同机其他客户端一起断
    expect(seen.title).toContain("其他客户端");
  });

  it("选「否」：一次 `host.upgrade` 都没有，不回连接屏，只说一句没有升级", async () => {
    const { host, calls, notices } = createHost();
    capturePick(host, "no");

    await runCommand("upgrade", "/upgrade", host);

    // 问到这一步就停：读版本读过（那一步是为了说出目标对着哪一版），写一次都没有
    expect(calls).toEqual([]);
    expect(host.exit).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({
      text: t("cmd.upgrade.cancelled", { current: CURRENT }),
      tone: "info",
    });
  });

  it("Esc / 覆盖层被关掉（回 null）：与选「否」同一支，`host.upgrade` 一次都没调", async () => {
    const { host, calls } = createHost();
    capturePick(host, null);

    await runCommand("upgrade", "/upgrade", host);

    expect(calls).toEqual([]);
    expect(host.exit).not.toHaveBeenCalled();
  });

  it("选「是」之后才调 `host.upgrade`（顺序：先问、后交）", async () => {
    const { host, calls } = createHost();
    const seen = capturePick(host, "yes");

    await runCommand("upgrade", "/upgrade", host);

    expect(seen.times).toBe(1);
    expect(calls).toEqual([{ method: "host.upgrade", verb: "mutate", params: { version: NEWER } }]);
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
    // 连版本都不必读：标签都没拿到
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

    // 没重试：只递了一次
    expect(calls.filter((call) => call.method === "host.upgrade")).toHaveLength(1);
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
    // 宿主把「这一版不存在」挡在了弄死服务之前：它还在跑，这一屏也还连得上
    expect(host.exit).not.toHaveBeenCalled();
  });
});

/**
 * 远端那一台（按地址连的）：它自报的那一格说了算。
 *
 * 判据是 PRD 4.5 那一句「装包只能发生在宿主那台机器上」：`host.upgrade` 发过去的结果是它写下 pin
 * 然后退出 —— 那一台机器上有启动方式时，那一句启动方式会把它按新版本拉起来（走完真升级）；没有时
 * 就是「已经关掉了、没人拉、界面还在转圈」。`false` 与旧宿主缺这一格（不知道）都按「没有」收场，
 * 一个字节都不发。
 */
describe("/upgrade：远端没有启动方式：明说做不了", () => {
  it("旧宿主没报这一格（不知道）：一句明说（不是静默、不是转圈），一次 npm 都不问、一次 `host.upgrade` 都不发", async () => {
    const { host, notices, calls, npmCalls, text } = createHost({ hostMode: "remote" });

    await runCommand("upgrade", "/upgrade", host);

    expect(calls).toEqual([]);
    // 连 registry 都不问：那一趟查的是「有没有新版」，而这一步根本做不了
    expect(npmCalls).toEqual([]);
    expect(notices).toHaveLength(1);
    expect(notices[0]!.tone).toBe("error");
    expect(text()).toContain("没有替我装包的路");
    expect(text()).toContain("做不了");
    expect(host.exit).not.toHaveBeenCalled();
  });

  it("宿主自报没有（launcher: false）：同一句照旧，`host.upgrade` 一次都没发", async () => {
    const { host, notices, calls, npmCalls, text } = createHost({
      hostMode: "remote",
      hostLauncher: false,
    });

    await runCommand("upgrade", "/upgrade", host);

    expect(calls).toEqual([]);
    expect(npmCalls).toEqual([]);
    expect(notices).toEqual([
      {
        text: "这一台是远端按地址连的：它那台机器上没有替我装包的路，升级这一步做不了",
        tone: "error",
      },
    ]);
    expect(text()).toContain("没有替我装包的路");
    expect(host.exit).not.toHaveBeenCalled();
  });
});

/**
 * 远端那一台自报了启动方式（`host.initialize.launcher: true`）：这一趟走完真升级。
 *
 * 客户端那一侧的动作与「本机由客户端 npx 拉起」是同一串（挑版本 → 告诉宿主 → 等它回来），
 * 区别只在「等它回来」这一环：本机那一台由这一侧按 pin 拉起，远端那一台由那一台机器上的启动方式拉起。
 * 三种失败各有一句：拿不到这一版（宿主拒）/ 那台机器没起来 / 起来了但不是那一版。
 */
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

    expect(calls).toEqual([{ method: "host.upgrade", verb: "mutate", params: { version: NEWER } }]);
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
      // 两个 tag 都不比正在跑的那一版新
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

    expect(calls).toEqual([{ method: "host.upgrade", verb: "mutate", params: { version: NEWER } }]);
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

    expect(calls).toEqual([{ method: "host.upgrade", verb: "mutate", params: { version: NEWER } }]);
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

    expect(calls).toEqual([{ method: "host.upgrade", verb: "mutate", params: { version: NEWER } }]);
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

/** 这一份数据根上还活着的宿主 pid：认 `--ai-zen-dir <这一份>` 那一格，别的数据根不算 */
function hostPids(at: string): number[] {
  try {
    const out = execFileSync("pgrep", ["-f", "--", `--ai-zen-dir ${at}`], { encoding: "utf8" });
    return out
      .split("\n")
      .map((line) => Number(line.trim()))
      .filter((pid) => Number.isInteger(pid) && pid > 0);
  } catch {
    // `pgrep` 一条都没找到时以 1 退出：那正是「一台都没有」
    return [];
  }
}

/**
 * 等到这一份数据根上真的没有宿主了。
 *
 * 「看见空的」要连着看见几次才算数：`SIGKILL` 之后内核回收那个进程有几毫秒的浮动，`pgrep` 在那
 * 一段里仍认得出它。宿主是 `detached` 起的常驻进程，不收干净 vitest 会跟着它挂着不退。
 */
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
        } catch {
          // 已经退了
        }
      }
    }
    await benchClock.wait(40);
  }
  throw new Error(`这一份数据根上还有宿主没收掉：「${at}」（等了 ${timeoutMs}ms）`);
}
