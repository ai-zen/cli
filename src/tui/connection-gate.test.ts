import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathsFor } from "@ai-zen/agents-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hostError } from "../test-support/host-error.js";

import type { ConnectPlan } from "../connect-plan.js";
import type { CliEnv } from "../env.js";
import { DEFAULT_LOCALE, setLocale } from "../i18n/index.js";
import type { HostHandles, OpenHostOptions } from "../server-client/index.js";
import {
  reconnectLocalHost,
  settleConnection,
  type ConnectionGateDeps,
} from "./connection-gate.js";
import type { ConnectAttempt, ConnectScreenResult } from "./screens/connect.js";
import type { HostDiagnoseResult } from "./screens/host-diagnose.js";
import type { HostDownloadScreenResult } from "./screens/host-download.js";

let env: CliEnv;
let dirs: string[] = [];
const warnings: string[] = [];
const warn = (line: string) => void warnings.push(line);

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

function fakeOpen(answer: (options: OpenHostOptions) => Promise<HostHandles>) {
  const seen: OpenHostOptions[] = [];
  const open = async (options: OpenHostOptions): Promise<HostHandles> => {
    seen.push(options);
    return await answer(options);
  };
  return { open, seen };
}

function fakeScreens(
  script: {
    connect?: (
      input: Parameters<ConnectionGateDeps["showConnect"]>[0],
    ) => Promise<ConnectScreenResult>;
    download?: (
      input: Parameters<ConnectionGateDeps["showHostDownload"]>[0],
    ) => Promise<HostDownloadScreenResult>;
    diagnose?: (
      input: Parameters<ConnectionGateDeps["showDiagnose"]>[0],
    ) => Promise<HostDiagnoseResult>;
  } = {},
) {
  const connectScreens: Array<Parameters<ConnectionGateDeps["showConnect"]>[0]> = [];
  const downloadScreens: Array<Parameters<ConnectionGateDeps["showHostDownload"]>[0]> = [];
  const diagnoseScreens: Array<Parameters<ConnectionGateDeps["showDiagnose"]>[0]> = [];

  const showConnect: ConnectionGateDeps["showConnect"] = async (input) => {
    connectScreens.push(input);
    if (script.connect !== undefined) return await script.connect(input);
    return { kind: "exit" };
  };
  const showHostDownload: ConnectionGateDeps["showHostDownload"] = async (input) => {
    downloadScreens.push(input);
    if (script.download !== undefined) return await script.download(input);
    const reason = await input.connect({ onStage: () => {}, signal: new AbortController().signal });
    return reason === null ? { kind: "connected" } : { kind: "fallback", reason };
  };
  const showDiagnose: ConnectionGateDeps["showDiagnose"] = async (input) => {
    diagnoseScreens.push(input);
    if (script.diagnose !== undefined) return await script.diagnose(input);
    return { kind: "back" };
  };
  return {
    showConnect,
    showHostDownload,
    showDiagnose,
    connectScreens,
    downloadScreens,
    diagnoseScreens,
  };
}

function gateWith(
  screens: ReturnType<typeof fakeScreens>,
  overrides: Partial<ConnectionGateDeps> & Pick<ConnectionGateDeps, "open">,
): ConnectionGateDeps {
  return { env, warn, ...screens, ...overrides };
}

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
    expect(screens.downloadScreens).toHaveLength(1);
    expect(screens.connectScreens).toHaveLength(0);
  });

  it("递给 `openHost` 的那几格：数据根、宿主入口、进度与取消；令牌那一格不传", async () => {
    const { open, seen } = fakeOpen(async () => fakeHost);

    await settleConnection(gate({ open }));

    expect(seen[0]!.dataRoot).toBe(env.aiZenDir);
    expect(seen[0]!.entry).toContain(join("packages", "host"));
    expect(seen[0]!.entry?.endsWith("cli.js")).toBe(true);
    expect("token" in seen[0]!).toBe(false);
    expect("url" in seen[0]!).toBe(false);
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
  it("给的环境变量地址写错了：说一句，然后按没给地址继续（不当场抛）", async () => {
    remember({
      mode: "remote",
      url: "wss://remembered.example.com",
      rememberToken: true,
      token: "tok-old",
    });
    const { open, seen } = fakeOpen(async () => remoteHost);

    const result = await settleConnection(
      gate({ open, env: { ...env, serverUrl: "ftp://example.com/ai-zen" } }),
    );

    expect(result).toEqual({ kind: "connected", host: remoteHost });
    expect(seen[0]!.url).toBe("wss://remembered.example.com");
    expect(warnings.join("\n")).toContain("ftp://example.com/ai-zen");
  });
});

describe("连不上：屏上是那一句原话", () => {
  it("宿主拒了：连接屏上带的是它那一句（不折成「连接失败」）", async () => {
    const said = "宿主「ws://127.0.0.1:8790」拒绝了这次调用：令牌不对";
    const { open } = fakeOpen(async () => {
      throw hostError(said, "agent-missing", "not-found");
    });
    const screens = fakeScreens();
    screens.showHostDownload = async (input) => {
      const reason = await input.connect({
        onStage: () => {},
        signal: new AbortController().signal,
      });
      return reason === null ? { kind: "connected" } : { kind: "fallback", reason };
    };

    const result = await settleConnection({ env, warn, open, ...screens });

    expect(result).toEqual({ kind: "exited" });
    expect(screens.diagnoseScreens).toHaveLength(1);
    expect(screens.diagnoseScreens[0]!.reason).toBe(`[agent-missing]：${said}`);
  });

  it("本机那一串令牌读不到：那一句原话（它说清了是哪个数据根）", async () => {
    const { open } = fakeOpen(async () => {
      throw new Error(
        `连不上宿主：数据根「${env.aiZenDir}」下没有那一串令牌（${pathsFor(env.aiZenDir).tokenFile}）。`,
      );
    });
    const screens = fakeScreens();

    await settleConnection({ env, warn, open, ...screens });

    const reason = screens.diagnoseScreens[0]?.reason ?? "";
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
    expect(screens.downloadScreens).toHaveLength(2);
    expect(screens.connectScreens).toHaveLength(1);
    expect(readMemory()).toEqual({ mode: "local" });
  });

  it("选远端并连上了：把「上次连的是哪一台」记下（令牌跟着「记住」那一问走）", async () => {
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

function remember(record: {
  mode: "local" | "remote";
  url?: string;
  rememberToken?: boolean;
  token?: string;
}): void {
  mkdirSync(join(pathsFor(env.aiZenDir).generationDir, "cli"), { recursive: true });
  writeFileSync(
    join(pathsFor(env.aiZenDir).generationDir, "cli", "connection.json"),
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

function readMemory(): Record<string, string> | null {
  try {
    return JSON.parse(
      readFileSync(join(pathsFor(env.aiZenDir).generationDir, "cli", "connection.json"), "utf-8"),
    );
  } catch {
    return null;
  }
}

describe("本机宿主断了：重新 ensureHost 再连（远端不适用）", () => {
  it("第一次失败就退避重试，成了交回新那台；带的是本机那一格（不传地址与令牌）", async () => {
    let calls = 0;
    const { open, seen } = fakeOpen(async () => {
      calls += 1;
      if (calls === 1) throw new Error("宿主还没回来");
      return fakeHost;
    });
    const delays: number[] = [];

    const result = await reconnectLocalHost({
      env,
      host: fakeHost,
      open,
      delaysMs: [0, 10],
      sleep: async (ms) => void delays.push(ms),
    });

    expect(result).toBe(fakeHost);
    expect(calls).toBe(2);
    expect(delays).toEqual([10]);
    expect(seen[0]!.dataRoot).toBe(env.aiZenDir);
    expect(seen[0]!.entry).toContain(join("packages", "host"));
    expect("url" in seen[0]!).toBe(false);
    expect("token" in seen[0]!).toBe(false);
  });

  it("一直连不上：试完给定次数后把最后一次的原话抛出来", async () => {
    let calls = 0;
    const { open } = fakeOpen(async () => {
      calls += 1;
      throw new Error("宿主没起来");
    });

    await expect(
      reconnectLocalHost({
        env,
        host: fakeHost,
        open,
        delaysMs: [0, 0, 0],
        sleep: async () => {},
      }),
    ).rejects.toThrow("宿主没起来");
    expect(calls).toBe(3);
  });

  it("远端连接不走本机重连：一次 `open` 都不发", async () => {
    const { open, seen } = fakeOpen(async () => fakeHost);

    await expect(
      reconnectLocalHost({ env, host: remoteHost, open, delaysMs: [0] }),
    ).rejects.toThrow("只有本机宿主支持自动重连");
    expect(seen).toHaveLength(0);
  });
});

describe("本机宿主连不上 / 握手对不上：进诊断屏", () => {
  it("初次就连不上本机：直接进诊断屏，reason 是那一句原话，连接屏一次都不摆", async () => {
    const { open } = fakeOpen(async () => {
      throw new Error("宿主没起来");
    });
    const screens = fakeScreens({ diagnose: async () => ({ kind: "exit" }) });

    const result = await settleConnection(gateWith(screens, { open }));

    expect(result).toEqual({ kind: "exited" });
    expect(screens.diagnoseScreens).toHaveLength(1);
    expect(screens.diagnoseScreens[0]!.reason).toContain("宿主没起来");
    expect(screens.connectScreens).toHaveLength(0);
  });

  it("诊断屏里连上了：记下连的是本机，交回那条连接", async () => {
    let attempts = 0;
    const { open } = fakeOpen(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("宿主没起来");
      return fakeHost;
    });
    const screens = fakeScreens({
      diagnose: async (input) => {
        const outcome = await input.connect({
          onStage: () => {},
          signal: new AbortController().signal,
        });
        return typeof outcome === "string"
          ? { kind: "back" }
          : { kind: "connected", host: outcome };
      },
    });

    const result = await settleConnection(gateWith(screens, { open }));

    expect(result).toEqual({ kind: "connected", host: fakeHost });
    expect(readMemory()).toEqual({ mode: "local" });
    expect(screens.connectScreens).toHaveLength(0);
  });

  it("诊断屏里按返回：回连接屏，带着失败那一句", async () => {
    const { open } = fakeOpen(async () => {
      throw new Error("宿主没起来");
    });
    const screens = fakeScreens({ diagnose: async () => ({ kind: "back" }) });

    await settleConnection(gateWith(screens, { open }));

    expect(screens.diagnoseScreens).toHaveLength(1);
    expect(screens.connectScreens).toHaveLength(1);
    expect(screens.connectScreens[0]!.reason).toContain("宿主没起来");
  });

  it("握手对不上（宿主的自述没拿到）算连不上：关掉那条连接，进诊断屏", async () => {
    const mismatched = {
      ...(fakeHost as unknown as Record<string, unknown>),
      handshakeError: "协议版本对不上",
    } as unknown as HostHandles;
    const closed = { count: 0 };
    const host = {
      ...mismatched,
      close: async () => {
        closed.count += 1;
      },
    } as unknown as HostHandles;
    const { open } = fakeOpen(async () => host);
    const screens = fakeScreens({ diagnose: async () => ({ kind: "exit" }) });

    const result = await settleConnection(gateWith(screens, { open }));

    expect(result).toEqual({ kind: "exited" });
    expect(screens.diagnoseScreens[0]!.reason).toContain("协议版本对不上");
    expect(closed.count).toBe(1);
  });

  it("诊断屏拿得到停宿主与升级这两件事：`upgrade` 给了就用给的，没给就用默认那一条", async () => {
    const { open } = fakeOpen(async () => {
      throw new Error("宿主没起来");
    });
    const upgrade = async () => ({ version: "9.9.9" });
    const screens = fakeScreens({ diagnose: async () => ({ kind: "exit" }) });

    await settleConnection(gateWith(screens, { open, upgrade }));

    expect(screens.diagnoseScreens[0]!.upgrade).toBe(upgrade);
    expect(typeof screens.diagnoseScreens[0]!.stop).toBe("function");
    expect(typeof screens.diagnoseScreens[0]!.facts).toBe("function");
  });
});

describe("刚关掉或换掉宿主：先摆连接屏，不自动去拉", () => {
  it("pending 带进来的那一句一字不改地上了连接屏，`open` 一次都不发", async () => {
    const { open, seen } = fakeOpen(async () => fakeHost);
    const screens = fakeScreens();

    const result = await settleConnection({
      env,
      warn,
      open,
      ...screens,
      pending: { reason: "宿主已关闭，本机连接均已断开" },
    });

    expect(result).toEqual({ kind: "exited" });
    expect(seen).toHaveLength(0);
    expect(screens.downloadScreens).toHaveLength(0);
    expect(screens.connectScreens[0]?.reason).toBe("宿主已关闭，本机连接均已断开");
  });

  it("在那屏上选了本机：这才会拉起那一台", async () => {
    const { open, seen } = fakeOpen(async () => fakeHost);
    const screens = fakeScreens({
      connect: async () => ({ kind: "chosen", plan: { mode: "local" } }),
    });

    const result = await settleConnection({
      env,
      warn,
      open,
      ...screens,
      pending: { reason: "宿主已关闭" },
    });

    expect(result).toEqual({ kind: "connected", host: fakeHost });
    expect(screens.downloadScreens).toHaveLength(1);
    expect(seen.at(-1)!.url).toBeUndefined();
  });
});
