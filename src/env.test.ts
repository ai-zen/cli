import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { join } from "node:path";
import { applyCliEnv, cliEnv, resolveCliEnv, serverUrlError } from "./env.js";
import { DEFAULT_LOCALE, setLocale } from "./i18n/index.js";

beforeEach(() => setLocale("en"));
afterEach(() => setLocale(DEFAULT_LOCALE));

const ENV_URL = "AI_ZEN_SERVER_URL";
const ENV_TOKEN = "AI_ZEN_SERVER_TOKEN";

describe("resolveCliEnv：配置根（AI_ZEN_DIR > <home>/.ai-zen）", () => {
  it("AI_ZEN_DIR 优先", () => {
    const env = resolveCliEnv({ env: { AI_ZEN_DIR: "/tmp/aiz", HOME: "/home/u" } });
    expect(env.aiZenDir).toBe("/tmp/aiz");
  });

  it("没有 AI_ZEN_DIR → <home>/.ai-zen", () => {
    const env = resolveCliEnv({ env: { HOME: "/home/u" } });
    expect(env.aiZenDir).toBe(join("/home/u", ".ai-zen"));
  });

  it("空串的 AI_ZEN_DIR 等于没设（`AI_ZEN_DIR=` 是「别用它」的写法）", () => {
    const env = resolveCliEnv({ env: { AI_ZEN_DIR: "", HOME: "/home/u" } });
    expect(env.aiZenDir).toBe(join("/home/u", ".ai-zen"));
  });

  it("没有 HOME 时退到 USERPROFILE（Windows）", () => {
    const env = resolveCliEnv({ env: { USERPROFILE: "C:\\Users\\u" } });
    expect(env.aiZenDir).toBe(join("C:\\Users\\u", ".ai-zen"));
  });
});

describe("resolveCliEnv：显式地址的三种情形", () => {
  it("两样都没给 → undefined（= 走发现文件，连接层那条默认路）", () => {
    expect(resolveCliEnv({ env: {} }).serverUrl).toBeUndefined();
  });

  it("AI_ZEN_SERVER_URL 生效", () => {
    const env = resolveCliEnv({ env: { [ENV_URL]: "wss://example.com/ai-zen" } });
    expect(env.serverUrl).toBe("wss://example.com/ai-zen");
  });

  it("--server 覆盖 AI_ZEN_SERVER_URL", () => {
    const env = resolveCliEnv({
      env: { [ENV_URL]: "wss://from-env.example.com" },
      serverUrlFlag: "wss://from-flag.example.com",
    });
    expect(env.serverUrl).toBe("wss://from-flag.example.com");
  });

  it("环境变量只有空白 = 没设（不是一条非法地址）", () => {
    const env = resolveCliEnv({ env: { [ENV_URL]: "   " } });
    expect(env.serverUrl).toBeUndefined();
    expect(serverUrlError(env)).toBeNull();
  });

  it("--server 给了却没值（空串）≠ 没给：不当成「回落到环境变量」", () => {
    const env = resolveCliEnv({
      env: { [ENV_URL]: "wss://from-env.example.com" },
      serverUrlFlag: "",
    });
    expect(env.serverUrl).toBe("");
    expect(serverUrlError(env)).toContain("--server");
  });
});

describe("resolveCliEnv：显式凭证", () => {
  it("设了就取它（去空白）；空白 / 没设 → undefined（让客户端回落读文件）", () => {
    expect(resolveCliEnv({ env: { [ENV_TOKEN]: "  s3cret  " } }).serverToken).toBe("s3cret");
    expect(resolveCliEnv({ env: { [ENV_TOKEN]: "   " } }).serverToken).toBeUndefined();
    expect(resolveCliEnv({ env: {} }).serverToken).toBeUndefined();
  });
});

describe("serverUrlError：早期校验（D12）", () => {
  it("合法地址 → 没有错误可报（四种 scheme 都收，含 nginx 子路径）", () => {
    for (const url of [
      "ws://127.0.0.1:8790",
      "wss://example.com/ai-zen",
      "http://example.com",
      "https://example.com/ai-zen/",
    ]) {
      expect(serverUrlError({ aiZenDir: "/tmp/aiz", serverUrl: url })).toBeNull();
    }
  });

  it("裸 host:port 也合法（没写 scheme 按 ws:// 算：终端里最自然的写法）", () => {
    expect(serverUrlError({ aiZenDir: "/tmp/aiz", serverUrl: "example.com:8790" })).toBeNull();
  });

  it("没给地址 → 没有错误可报（默认那条路不归这里管）", () => {
    expect(serverUrlError({ aiZenDir: "/tmp/aiz" })).toBeNull();
  });

  it("非 ws/http 的 scheme 同样算非法（`ftp://` 不是「以后会支持」）", () => {
    const problem = serverUrlError({ aiZenDir: "/tmp/aiz", serverUrl: "ftp://example.com" });
    expect(problem).toContain("ftp://example.com");
    expect(problem).toContain("Invalid host address");
  });

  it("`--server` 给了却没值 → 一句对症的话，不是「空串不是合法地址」", () => {
    expect(serverUrlError({ aiZenDir: "/tmp/aiz", serverUrl: "" })).toBe(
      "--server needs an address (for example: --server wss://example.com/ai-zen)",
    );
  });
});

describe("applyCliEnv / cliEnv：根只有一个写点、一个读点", () => {
  afterAll(() => {
    applyCliEnv(resolveCliEnv({ env: process.env }));
  });

  it("applyCliEnv 之后 cliEnv() 原样给回来（同一个对象，不是拷贝）", () => {
    const mine = { aiZenDir: "/tmp/aiz-pinned", serverUrl: "ws://127.0.0.1:9" };
    applyCliEnv(mine);
    expect(cliEnv()).toBe(mine);
    expect(cliEnv().serverUrl).toBe("ws://127.0.0.1:9");
  });

  it("后一次 applyCliEnv 覆盖前一次（`/lang` 那类「换根」的路径只有一个入口）", () => {
    applyCliEnv({ aiZenDir: "/tmp/first" });
    expect(cliEnv().aiZenDir).toBe("/tmp/first");
    applyCliEnv({ aiZenDir: "/tmp/second" });
    expect(cliEnv().aiZenDir).toBe("/tmp/second");
  });
});
