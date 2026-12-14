/**
 * 连接门 —— 「进界面之前那一趟连上宿主」这条次序的护栏。
 *
 * 今天这一层只剩两件事（旧版那两块屏都不在了，见 `dev-docs/ledger/SESSION-SURFACE.md` §7.5）：
 * **把没落的那条路明说**，以及**把失败原话带上来**。这一组用假 `open` 钉住五件只能靠读代码确认的事：
 *
 *   1. 通了只走一次 `open`，交回的是那一条连接本身（`{ ok: true, host }`），不再自己探一次活；
 *   2. 给 `openHost` 的那两格只有数据根与宿主入口 —— 令牌**不传**（本机那一串由 `openHost` 里
 *      `localToken` 读，拉起宿主那一趟才写下来，读早了读到的是空）；
 *   3. 失败交回**原话**：`ClientError` 那一句、`openHost` 自己抛的那句「这个数据根上没有令牌」——
 *      都不折成第二句「连接失败」（那两件事的下一步不一样：一个去要令牌，一个先起一次宿主）；
 *   4. 给了地址（`--server` / `AI_ZEN_SERVER_URL`）就**一次调用都不发**：远端缺令牌是一句、
 *      给了地址这一版连不上是另一句。悄悄改连本机是这一层最坏的失败方式 —— 屏幕上什么错都没有，
 *      人却在别人的项目里说话；
 *   5. 不重试：一次失败就是一次失败（重试会把「宿主起不来」拖成十几秒的无反应）；
 *   6. 那两句「没落的路」是词条（键即中文原文）：换个语言，同一条来路交回的是另一种语言的那一句。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClientError } from "@ai-zen/agents-sdk/server-client";

import type { CliEnv } from "../env.js";
import { DEFAULT_LOCALE, setLocale } from "../i18n/index.js";
import type { HostHandles, OpenHostOptions } from "../server-client/index.js";
import { settleConnection } from "./connection-gate.js";

let env: CliEnv;
let dirs: string[] = [];

/**
 * 每个用例一个临时数据根：这一层只读它一格（数据根），不必落在真的 `~/.ai-zen` 上。
 *
 * 语言钉成中文：那两句诊断的断言逐字比中文原文，而语言是模块级状态（`vitest.config.ts` 的
 * `isolate: false`）—— 不钉的话这一册的成败取决于谁先跑（默认那一档是英文）。跑完还原，不把自己
 * 这一档塞给下一个文件。
 */
beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), "aiz-gate-"));
  dirs.push(dir);
  env = { aiZenDir: dir };
  setLocale("zh");
});

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
  setLocale(DEFAULT_LOCALE);
});

/** 一条「连上了」的宿主把手：这一层只把它原样交出去，不读它任何一格 */
const fakeHost = { url: "ws://127.0.0.1:8790", version: "9.9.9" } as unknown as HostHandles;

/** 记下递给 `openHost` 的那两格，再按剧本回答 */
function fakeOpen(answer: () => Promise<HostHandles>) {
  const seen: OpenHostOptions[] = [];
  const open = async (options: OpenHostOptions): Promise<HostHandles> => {
    seen.push(options);
    return await answer();
  };
  return { open, seen };
}

describe("本机那一台（没给地址）", () => {
  it("通了：只走一次 `open`，交回它给的那条连接", async () => {
    const { open, seen } = fakeOpen(async () => fakeHost);

    const result = await settleConnection({ env, open });

    expect(result).toEqual({ ok: true, host: fakeHost });
    expect(seen).toHaveLength(1);
  });

  it("递给 `openHost` 的只有数据根与宿主入口（令牌那一格不传）", async () => {
    const { open, seen } = fakeOpen(async () => fakeHost);

    await settleConnection({ env, open });

    // 数据根是这一趟的事实（`--data-root` / `AI_ZEN_DIR` 由 `CliApp` 定下来），不在这里重新读环境
    expect(seen[0]!.dataRoot).toBe(env.aiZenDir);
    // 宿主入口：不给它，`ensureHost` 会去拉 `process.argv[1]`（那是命令行自己，不是宿主）。
    // 它按包自己的 `exports` 解析出来（`@ai-zen/agents-host` 的 `.` 就是 `dist/cli.js`），不拼路径
    expect(typeof seen[0]!.entry).toBe("string");
    expect(seen[0]!.entry).toContain(join("packages", "host"));
    expect(seen[0]!.entry?.endsWith("cli.js")).toBe(true);
    // 令牌不传：本机那一串由 `openHost` 自己 `localToken` 读（宿主拉起那一刻才写下来）
    expect("token" in seen[0]!).toBe(false);
  });

  it("宿主拒了：交回它那一句原话（不折成「连接失败」）", async () => {
    const said = "宿主「ws://127.0.0.1:8790」拒绝了这次调用：令牌不对";
    const { open } = fakeOpen(async () => {
      throw new ClientError("not-found", "agent-missing", said);
    });

    const result = await settleConnection({ env, open });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe(said);
  });

  it("本机那一串令牌读不到：交回 `openHost` 那句原话（它说清了是哪个数据根）", async () => {
    const { open } = fakeOpen(async () => {
      throw new Error(
        `连不上宿主：数据根「${env.aiZenDir}」下没有那一串令牌（${env.aiZenDir}/run/token.v2）。`,
      );
    });

    const result = await settleConnection({ env, open });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("没有那一串令牌");
      expect(result.reason).toContain(env.aiZenDir);
    }
  });

  it("失败只试一次：不重试、不降级（重试会把「宿主起不来」拖成十几秒的无反应）", async () => {
    let calls = 0;
    const { open, seen } = fakeOpen(async () => {
      calls += 1;
      throw new Error("宿主没起来");
    });

    const result = await settleConnection({ env, open });

    expect(result.ok).toBe(false);
    expect(calls).toBe(1);
    expect(seen).toHaveLength(1);
  });
});

describe("给了地址（`--server` / AI_ZEN_SERVER_URL）", () => {
  it("远端 + 没给 AI_ZEN_SERVER_TOKEN：说清令牌要从环境变量给，一次 `open` 都不发", async () => {
    const { open, seen } = fakeOpen(async () => fakeHost);

    const result = await settleConnection({
      env: { ...env, serverUrl: "wss://ai-zen.example.com" },
      open,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      // 那一句点名了变量与「本机那一串与它无关」：两件事的下一步不一样
      expect(result.reason).toContain("AI_ZEN_SERVER_TOKEN");
      expect(result.reason).toContain("wss://ai-zen.example.com");
    }
    // 不悄悄改连本机那一台：那会让人在别人的项目里说话，而屏幕上什么错都没有
    expect(seen).toHaveLength(0);
  });

  it("远端 + 给了令牌：仍明说这一版连不到指定的地址（不悄悄连本机）", async () => {
    const { open, seen } = fakeOpen(async () => fakeHost);

    const result = await settleConnection({
      env: { ...env, serverUrl: "wss://ai-zen.example.com", serverToken: "t-from-env" },
      open,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("wss://ai-zen.example.com");
      expect(result.reason).toContain("本机那一台");
    }
    expect(seen).toHaveLength(0);
  });

  it("回环地址上的另一个端口也算「指定了地址」：同样明说，同样一次不发", async () => {
    const { open, seen } = fakeOpen(async () => fakeHost);

    const result = await settleConnection({
      env: { ...env, serverUrl: "127.0.0.1:8790" },
      open,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("127.0.0.1:8790");
    expect(seen).toHaveLength(0);
  });

  /**
   * `--server 127.0.0.1:8790` 与发现文件里那一台可能不是同一台（端口不同就是另一台）——
   * 这一条钉的正是「回环不等于那一台」：判据只决定说哪一句，不决定「那就连本机吧」。
   */
  it("回环 + 给了令牌：仍然不发（不因为地址在回环上就当成本机那一台）", async () => {
    const { open, seen } = fakeOpen(async () => fakeHost);

    const result = await settleConnection({
      env: { ...env, serverUrl: "127.0.0.1:9999", serverToken: "t-from-env" },
      open,
    });

    expect(result.ok).toBe(false);
    expect(seen).toHaveLength(0);
  });
});

/**
 * 那两句走词典，不内联在 `connection-gate.ts` 里。
 *
 * 为什么要单独断一条：键就是中文原文，中文那一档里「命中了词条」与「缺词条、回落成 key」交回的是同一句
 * 话 —— 上面几条逐字比中文的断言分不出这两件事，只有换一个语言才分得出。
 */
describe("两句诊断是词条（键即中文原文）", () => {
  it("语言是英文时，两条来路各自交回英文那一句", async () => {
    setLocale("en");
    const { open } = fakeOpen(async () => fakeHost);

    const remote = await settleConnection({
      env: { ...env, serverUrl: "wss://ai-zen.example.com" },
      open,
    });
    const addressOnly = await settleConnection({
      env: { ...env, serverUrl: "wss://ai-zen.example.com", serverToken: "t-from-env" },
      open,
    });

    // 缺令牌那一句：变量带在里面（url 与数据根里那一串的路径），说的是「令牌得从环境变量给」
    expect(remote.ok).toBe(false);
    if (!remote.ok) {
      expect(remote.reason).toContain("Cannot");
      expect(remote.reason).toContain("AI_ZEN_SERVER_TOKEN");
      expect(remote.reason).toContain("wss://ai-zen.example.com");
      expect(remote.reason).toContain(join(env.aiZenDir, "run", "token.v2"));
      // TRD 附录 A.4：句末不加句号
      expect(remote.reason.endsWith(".")).toBe(false);
    }
    // 给了地址那一句：说的是这一版只有本机那条路
    expect(addressOnly.ok).toBe(false);
    if (!addressOnly.ok) {
      expect(addressOnly.reason).toContain("Cannot");
      expect(addressOnly.reason).toContain("wss://ai-zen.example.com");
      expect(addressOnly.reason.endsWith(".")).toBe(false);
    }
  });
});
