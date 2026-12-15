/**
 * 连接门 —— 「进界面之前那一趟连上宿主」这条次序的护栏。
 *
 * 这一组用假 `open` 与两块假屏钉住六件只能靠读代码确认的事：
 *
 *   1. 能连上就**一次都不摆屏**（记住的那一台 / 显式地址 / 本机），交回的是那一条连接本身；
 *   2. 连不上才摆连接屏，而且屏上带的是**原话**：`ClientError` 那一句、`openHost` 那句「这个数据根上没有
 *      令牌」、「要一串访问令牌」—— 都不折成第二句「连接失败」（那几件事的下一步不一样）；
 *   3. 本机那一台走拉起那一屏（进度在那儿看），远端那一台直连：**不悄悄改连本机** —— 那是这一层最坏
 *      的失败方式（屏幕上什么错都没有，人却在别人的项目里说话）；
 *   4. 记住的只有**用户答过的那一份**：连接屏交回来的方案才写进 `connection.json`，令牌跟着
 *      「记住密码」那一问走（说了不记，文件里一个令牌字符都不许有）；
 *   5. 这一层自己不重试：一次失败就是一次失败，重试是用户按的那一下；
 *   6. 屏上选退出 → 不是失败，也不进界面（`kind: "exited"`）。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathsFor } from "@ai-zen/agents-sdk/host";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClientError } from "@ai-zen/agents-sdk/server-client";

import type { ConnectPlan } from "../connect-plan.js";
import type { CliEnv } from "../env.js";
import { DEFAULT_LOCALE, setLocale } from "../i18n/index.js";
import type { HostHandles, OpenHostOptions } from "../server-client/index.js";
import { settleConnection, type ConnectionGateDeps } from "./connection-gate.js";
import type { ConnectAttempt, ConnectScreenResult } from "./screens/connect.js";
import type { HostDownloadScreenResult } from "./screens/host-download.js";

let env: CliEnv;
let dirs: string[] = [];
const warnings: string[] = [];
const warn = (line: string) => void warnings.push(line);

/**
 * 每个用例一个临时数据根，语言钉成中文：那几句诊断的断言逐字比中文原文，而语言是模块级状态
 * （`vitest.config.ts` 的 `isolate: false`）—— 不钉的话这一册的成败取决于谁先跑。跑完还原。
 */
beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), "aiz-gate-"));
  dirs.push(dir);
  env = { aiZenDir: dir };
  setLocale("zh");
  warnings.length = 0;
});

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
  setLocale(DEFAULT_LOCALE);
});

/** 一条「连上了」的宿主把手：这一层只把它原样交出去（`mode` 是它自己那一格） */
const fakeHost = {
  mode: "local",
  url: "ws://127.0.0.1:8790",
  version: "9.9.9",
} as unknown as HostHandles;

const remoteHost = {
  mode: "remote",
  url: "wss://ai-zen.example.com/ai-zen",
  version: "9.9.9",
} as unknown as HostHandles;

/** 记下递给 `openHost` 的每一格，再按剧本回答 */
function fakeOpen(answer: (options: OpenHostOptions) => Promise<HostHandles>) {
  const seen: OpenHostOptions[] = [];
  const open = async (options: OpenHostOptions): Promise<HostHandles> => {
    seen.push(options);
    return await answer(options);
  };
  return { open, seen };
}

/** 两块假屏：把「摆了哪一块、带的是什么」记下来，再按剧本回答 */
function fakeScreens(
  script: {
    connect?: (
      input: Parameters<ConnectionGateDeps["showConnect"]>[0],
    ) => Promise<ConnectScreenResult>;
    download?: (
      input: Parameters<ConnectionGateDeps["showHostDownload"]>[0],
    ) => Promise<HostDownloadScreenResult>;
  } = {},
) {
  const connectScreens: Array<Parameters<ConnectionGateDeps["showConnect"]>[0]> = [];
  const downloadScreens: Array<Parameters<ConnectionGateDeps["showHostDownload"]>[0]> = [];

  const showConnect: ConnectionGateDeps["showConnect"] = async (input) => {
    connectScreens.push(input);
    if (script.connect !== undefined) return await script.connect(input);
    return { kind: "exit" };
  };
  const showHostDownload: ConnectionGateDeps["showHostDownload"] = async (input) => {
    downloadScreens.push(input);
    if (script.download !== undefined) return await script.download(input);
    // 缺省：由屏把那一趟真做掉（打桩的 `open` 会回答），成了就是 `connected`
    const reason = await input.connect({ onStage: () => {}, signal: new AbortController().signal });
    return reason === null ? { kind: "connected" } : { kind: "fallback", reason };
  };
  return { showConnect, showHostDownload, connectScreens, downloadScreens };
}

/** 一份完整的依赖：给出的那几格压过缺省值（缺省的连接屏是「用户直接退出」） */
function gateWith(
  screens: ReturnType<typeof fakeScreens>,
  overrides: Partial<ConnectionGateDeps> & Pick<ConnectionGateDeps, "open">,
): ConnectionGateDeps {
  return { env, warn, ...screens, ...overrides };
}

/** 同上，但屏由这一份自己造（只验「摆了没摆」、不读屏上内容的用例用它） */
function gate(
  overrides: Partial<ConnectionGateDeps> & Pick<ConnectionGateDeps, "open">,
): ConnectionGateDeps {
  return gateWith(fakeScreens(), overrides);
}

describe("能连上就一次都不摆屏", () => {
  it("本机那一台：走一次 `open`，交回那条连接（`mode: local`）", async () => {
    const { open, seen } = fakeOpen(async () => fakeHost);
    const screens = fakeScreens();

    const result = await settleConnection({ env, warn, open, ...screens });

    expect(result).toEqual({ kind: "connected", host: fakeHost });
    expect(seen).toHaveLength(1);
    // 拉起那一屏摆过一次（进度在那儿），连接屏一次都没有（没失败）
    expect(screens.downloadScreens).toHaveLength(1);
    expect(screens.connectScreens).toHaveLength(0);
  });

  it("递给 `openHost` 的那几格：数据根、宿主入口、进度与取消；令牌那一格不传", async () => {
    const { open, seen } = fakeOpen(async () => fakeHost);

    await settleConnection(gate({ open }));

    expect(seen[0]!.dataRoot).toBe(env.aiZenDir);
    // 宿主入口：不给它，`ensureHost` 会去拉 `process.argv[1]`（那是命令行自己，不是宿主）
    expect(seen[0]!.entry).toContain(join("packages", "host"));
    expect(seen[0]!.entry?.endsWith("cli.js")).toBe(true);
    // 令牌不传：本机那一串由 `openHost` 自己 `localToken` 读（宿主拉起那一刻才写下来）
    expect("token" in seen[0]!).toBe(false);
    // 也没有地址：本机那一台走发现文件
    expect("url" in seen[0]!).toBe(false);
    // 进度与取消是那一屏要的两格
    expect(typeof seen[0]!.onStage).toBe("function");
    expect(seen[0]!.signal).toBeInstanceOf(AbortSignal);
  });

  it("记住的远端那一台：带地址与令牌走同一条 `open`，一块屏都不摆", async () => {
    remember({
      mode: "remote",
      url: "wss://ai-zen.example.com/ai-zen",
      rememberToken: true,
      token: "tok-remembered",
    });
    const { open, seen } = fakeOpen(async () => remoteHost);
    const screens = fakeScreens();

    const result = await settleConnection({ env, warn, open, ...screens });

    expect(result).toEqual({ kind: "connected", host: remoteHost });
    expect(seen[0]!.url).toBe("wss://ai-zen.example.com/ai-zen");
    expect(seen[0]!.token).toBe("tok-remembered");
    expect(screens.connectScreens).toHaveLength(0);
    expect(screens.downloadScreens).toHaveLength(0);
  });

  it("`--server` 给的地址压过记住的那一台（显式来的说了算）", async () => {
    remember({
      mode: "remote",
      url: "wss://remembered.example.com",
      rememberToken: true,
      token: "tok-old",
    });
    const { open, seen } = fakeOpen(async () => remoteHost);

    await settleConnection(
      gate({
        open,
        env: { ...env, serverUrl: "wss://explicit.example.com", serverToken: "tok-env" },
      }),
    );

    expect(seen[0]!.url).toBe("wss://explicit.example.com");
    expect(seen[0]!.token).toBe("tok-env");
  });
});

describe("连不上：屏上是那一句原话", () => {
  it("宿主拒了：连接屏上带的是它那一句（不折成「连接失败」）", async () => {
    const said = "宿主「ws://127.0.0.1:8790」拒绝了这次调用：令牌不对";
    const { open } = fakeOpen(async () => {
      throw new ClientError("not-found", "agent-missing", said);
    });
    const screens = fakeScreens();
    // 拉起那一屏那一次失败：它把原因折回连接屏（用户在那里看到它）
    screens.showHostDownload = async (input) => {
      const reason = await input.connect({
        onStage: () => {},
        signal: new AbortController().signal,
      });
      return reason === null ? { kind: "connected" } : { kind: "fallback", reason };
    };

    const result = await settleConnection({ env, warn, open, ...screens });

    expect(result).toEqual({ kind: "exited" });
    expect(screens.connectScreens).toHaveLength(1);
    expect(screens.connectScreens[0]!.reason).toBe(said);
  });

  it("本机那一串令牌读不到：那一句原话（它说清了是哪个数据根）", async () => {
    const { open } = fakeOpen(async () => {
      throw new Error(
        `连不上宿主：数据根「${env.aiZenDir}」下没有那一串令牌（${pathsFor(env.aiZenDir).tokenFile}）。`,
      );
    });
    const screens = fakeScreens();

    await settleConnection({ env, warn, open, ...screens });

    const reason = screens.connectScreens[0]?.reason ?? "";
    expect(reason).toContain("没有那一串令牌");
    expect(reason).toContain(env.aiZenDir);
  });

  it("远端没给令牌：说清那一串要从哪儿来（AI_ZEN_SERVER_TOKEN 或者连接屏）", async () => {
    const { open } = fakeOpen(async () => {
      throw new Error(
        "远端宿主「wss://ai-zen.example.com/ai-zen」要一串访问令牌：用 AI_ZEN_SERVER_TOKEN 给，或者在连接屏上填",
      );
    });
    const screens = fakeScreens();

    await settleConnection(
      gateWith(screens, { open, env: { ...env, serverUrl: "wss://ai-zen.example.com/ai-zen" } }),
    );

    const reason = screens.connectScreens[0]?.reason ?? "";
    expect(reason).toContain("AI_ZEN_SERVER_TOKEN");
    expect(reason).toContain("wss://ai-zen.example.com/ai-zen");
  });

  /**
   * 不悄悄改连本机：`--server` 指的那一台连不上，摆出来的连接屏上写的是**它**为什么连不上，
   * 用户不选本机就绝不落到本机。
   */
  it("远端连不上：不落到本机（`open` 一次都没有拿本机那一格去试）", async () => {
    const { open, seen } = fakeOpen(async () => {
      throw new Error("连不上宿主");
    });
    const screens = fakeScreens();

    await settleConnection(
      gateWith(screens, {
        open,
        env: { ...env, serverUrl: "wss://ai-zen.example.com/ai-zen", serverToken: "tok" },
      }),
    );

    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("wss://ai-zen.example.com/ai-zen");
    // 摆的是连接屏（不是拉起那一屏）：这一趟从头到尾没有「本机」这回事
    expect(screens.connectScreens).toHaveLength(1);
    expect(screens.downloadScreens).toHaveLength(0);
  });

  it("失败只试一次：不重试（重试是用户按的那一下）", async () => {
    let calls = 0;
    const { open } = fakeOpen(async () => {
      calls += 1;
      throw new Error("宿主没起来");
    });

    await settleConnection(
      gate({
        open,
        env: { ...env, serverUrl: "wss://ai-zen.example.com/ai-zen", serverToken: "tok" },
      }),
    );

    expect(calls).toBe(1);
  });
});

describe("连接屏上选的：本机、远端、退出", () => {
  it("选本机：摆拉起那一屏，成了就连上", async () => {
    // 第一趟（本机那一台）失败 → 连接屏 → 用户选本机 → 第二趟成了
    let attempts = 0;
    const { open } = fakeOpen(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("宿主没起来");
      return fakeHost;
    });
    const screens = fakeScreens({
      connect: async () => ({ kind: "chosen", plan: { mode: "local" } }),
    });

    const result = await settleConnection({ env, warn, open, ...screens });

    expect(result).toEqual({ kind: "connected", host: fakeHost });
    // 拉起那一屏摆过两次：第一次那趟失败、第二次那趟成了
    expect(screens.downloadScreens).toHaveLength(2);
    expect(screens.connectScreens).toHaveLength(1);
    // 记住的是「本机」：下次进来先试它
    expect(readMemory()).toEqual({ mode: "local" });
  });

  it("选远端并连上了：把「上次连的是哪一台」记下（令牌跟着「记住」那一问走）", async () => {
    // 第一趟（显式地址那一趟）失败；屏上填了令牌之后再连就成了
    const { open } = fakeOpen(async (options) => {
      if (options.token === "tok-new") return remoteHost;
      throw new Error("令牌不对");
    });
    const plan: ConnectPlan = {
      mode: "remote",
      url: "wss://ai-zen.example.com/ai-zen",
      token: "tok-new",
    };
    const screens = fakeScreens({
      connect: async (input) => {
        const attempted: ConnectAttempt = await input.connect(plan);
        if (!attempted.ok) return { kind: "exit" };
        return { kind: "connected", plan, host: attempted.host, rememberToken: true };
      },
    });

    const result = await settleConnection(
      gateWith(screens, { open, env: { ...env, serverUrl: "wss://ai-zen.example.com/ai-zen" } }),
    );

    expect(result.kind).toBe("connected");
    expect(readMemory()).toEqual({
      mode: "remote",
      url: "wss://ai-zen.example.com/ai-zen",
      rememberToken: "yes",
      token: "tok-new",
    });
  });

  it("说了「不记」：记着的那一串令牌要从文件里删掉（不是只改一个旗标）", async () => {
    remember({
      mode: "remote",
      url: "wss://ai-zen.example.com/ai-zen",
      rememberToken: true,
      token: "tok-old",
    });
    // 记住的那一台先失败（这样才会摆连接屏），屏上新填的那一串才连得上
    const { open } = fakeOpen(async (options) => {
      if (options.token === "tok-new") return remoteHost;
      throw new Error("令牌不对");
    });
    const plan: ConnectPlan = {
      mode: "remote",
      url: "wss://ai-zen.example.com/ai-zen",
      token: "tok-new",
    };
    const screens = fakeScreens({
      connect: async () => ({ kind: "connected", plan, host: remoteHost, rememberToken: false }),
    });

    const result = await settleConnection({ env, warn, open, ...screens });

    expect(result.kind).toBe("connected");
    const written = readMemory();
    expect(written?.["token"]).toBeUndefined();
    expect(written?.["rememberToken"]).toBe("no");
    expect(written?.["url"]).toBe("wss://ai-zen.example.com/ai-zen");
  });

  it("屏上选退出：`kind: exited`（不是失败），也不写记忆", async () => {
    const { open } = fakeOpen(async () => {
      throw new Error("宿主没起来");
    });
    const screens = fakeScreens({ connect: async () => ({ kind: "exit" }) });

    const result = await settleConnection({ env, warn, open, ...screens });

    expect(result).toEqual({ kind: "exited" });
    expect(readMemory()).toBeNull();
  });
});

// ─────────────────────────────── 记忆文件 ───────────────────────────────

/** 直接把「记住的那一台」写进 `cli/connection.json`（验「先试记住的那一台」那一组用例） */
function remember(record: {
  mode: "local" | "remote";
  url?: string;
  rememberToken?: boolean;
  token?: string;
}): void {
  mkdirSync(pathsFor(env.aiZenDir).cliDir, { recursive: true });
  writeFileSync(
    join(pathsFor(env.aiZenDir).cliDir, "connection.json"),
    JSON.stringify({
      mode: record.mode,
      ...(record.url === undefined ? {} : { url: record.url }),
      ...(record.rememberToken === undefined
        ? {}
        : { rememberToken: record.rememberToken ? "yes" : "no" }),
      ...(record.token === undefined ? {} : { token: record.token }),
    }),
    "utf-8",
  );
}

/** 读回那份记忆（没有就是 `null`） */
function readMemory(): Record<string, string> | null {
  try {
    return JSON.parse(
      readFileSync(join(pathsFor(env.aiZenDir).cliDir, "connection.json"), "utf-8"),
    );
  } catch {
    return null;
  }
}
