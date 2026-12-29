import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  failureLines,
  failureLogText,
  failureOf,
  failureText,
  redactSecrets,
  screenFailure,
} from "./failure.js";
import { forgetFailures, recentFailures } from "./failure-ledger.js";
import { DEFAULT_LOCALE, setLocale } from "./i18n/index.js";

function hostFrame(message: string, data: Record<string, unknown>): Error {
  return Object.assign(new Error(message), {
    data: { code: "INTERNAL_SERVER_ERROR", hostCategory: "internal", ...data },
  });
}

function withCause(message: string, inner: unknown): Error {
  return new Error(message, { cause: inner });
}

beforeEach(() => {
  setLocale("zh");
  forgetFailures();
});

afterEach(() => setLocale(DEFAULT_LOCALE));

describe("failureText：一句能上屏、同时带着原文的失败", () => {
  it("宿主的失败帧：分类、哪一步、句子与原文都在明面上", () => {
    const error = hostFrame(
      "宿主返回的数据不符合契约，这是宿主自己的问题：0.name_source: Invalid option",
      {
        hostCode: "output_invalid",
        path: "session.list",
        original: '0.name_source: Invalid option: expected one of "openai"|"anthropic"',
        errorName: "ZodError",
        issues: ['0.name_source: Invalid option: expected one of "openai"|"anthropic"'],
      },
    );

    const text = failureText(error);
    const printed = failureLines(recentFailures()[0]!).join("\n");

    expect(text).toContain("宿主返回的数据不符合契约");
    expect(text).toContain("output_invalid");
    expect(text).toContain("session.list");
    expect(printed).toContain(text);
    expect(printed).toContain("0.name_source: Invalid option: expected one of");
    expect(printed).toContain("分类：internal");
    expect(printed).not.toContain("分类：output_invalid");

    const failure = recentFailures()[0]!;
    expect(failure.hostCode).toBe("output_invalid");
    expect(failure.hostCategory).toBe("internal");
    expect(failure.path).toBe("session.list");
    expect(failure.errorName).toBe("ZodError");
    expect(failure.original).toBe(
      '0.name_source: Invalid option: expected one of "openai"|"anthropic"',
    );
    expect(failure.issues).toHaveLength(1);
  });

  it("没有宿主帧时回落 message，并把 cause 链上的内层 message 带上", () => {
    const error = withCause("连不上宿主", withCause("fetch failed", new Error("ECONNREFUSED")));

    const text = failureText(error);

    expect(text).toContain("连不上宿主");
    expect(text).toContain("fetch failed");
    expect(text).toContain("ECONNREFUSED");
    expect(failureLines(recentFailures()[0]!).join("\n")).toContain("ECONNREFUSED");
    expect(failureOf(error).causes).toEqual(["fetch failed", "ECONNREFUSED"]);
  });

  it("不是 Error 的抛出物也有一句话", () => {
    expect(failureText("宿主关掉了")).toBe("宿主关掉了");
    expect(failureOf(undefined).message).toBe("undefined");
  });

  it("tRPC 把 ws 关闭事件当 cause：拿事件里的字说事，不写 Unknown error ← [object Object]", () => {
    const error = Object.assign(new Error("Unknown error"), {
      name: "TRPCClientError",
      cause: { type: "close", code: 1006, reason: Buffer.from("abnormal"), wasClean: false },
    });

    const text = failureText(error);

    expect(text).not.toContain("Unknown error");
    expect(text).not.toContain("[object Object]");
    expect(text).toContain("close");
    expect(text).toContain("1006");
    expect(text).toContain("abnormal");
  });

  it("tRPC 的 abandonedEvent（只有 code 1006）：报出是连接断了，不把一串数字当错误信息", () => {
    const error = Object.assign(new Error("Unknown error"), {
      name: "TRPCClientError",
      cause: { code: 1006 },
    });

    expect(failureText(error)).toBe("WebSocket closed (code 1006)");
  });

  it("普通对象 cause 也挑得出字段；真没字段就给 JSON，不落成 [object Object]", () => {
    expect(failureOf(withCause("坏了", { code: "E_ICS", message: "冰面崩了" })).causes).toEqual([
      "冰面崩了 E_ICS",
    ]);
    const bare = failureOf(withCause("坏了", { foo: 1 }));
    expect(bare.causes).toEqual(['{"foo":1}']);
    expect(bare.text).not.toContain("[object Object]");
  });

  it("上屏那一句打码，日志那一份留原文", () => {
    const error = hostFrame("401：sk-abcd1234efgh 不被接受", {
      hostCode: "downstream",
      path: "runtime.agent.send",
      original: "Authorization: Bearer sk-abcd1234efgh rejected",
    });

    const text = failureText(error);
    expect(text).not.toContain("sk-abcd1234efgh");
    expect(text).toContain("sk-***");
    expect(failureLines(recentFailures()[0]!).join("\n")).not.toContain("sk-abcd1234efgh");

    const shown = screenFailure(recentFailures()[0]!);
    expect(shown.original).toBe("Authorization: Bearer *** rejected");

    expect(failureLogText(error)).toContain("sk-abcd1234efgh");
    expect(failureOf(error).original).toBe("Authorization: Bearer sk-abcd1234efgh rejected");
  });

  it("本机那串令牌照样抹掉，短词与普通文字不动", () => {
    expect(redactSecrets("凭证 local-token 不对", "local-token")).toBe("凭证 *** 不对");
    expect(redactSecrets("sk-abc")).toBe("sk-abc");
    expect(redactSecrets("藏着 Bearer of bad news")).toBe("藏着 Bearer of bad news");
  });

  it("只有 tRPC 的 data.code 时不当成宿主失败帧：hostCode 仍是 null", () => {
    const error = Object.assign(new Error("宿主返回了一句普通错误"), {
      data: { code: "INTERNAL_SERVER_ERROR", hostCategory: "internal" },
    });

    const failure = failureOf(error);

    expect(failure.hostCode).toBeNull();
    expect(failure.hostCategory).toBeNull();
    expect(failure.text).toBe("宿主返回了一句普通错误");
  });
});

describe("failure-ledger：上屏过的失败留得下", () => {
  it("failureText 记一笔，failureLogText 不记", () => {
    failureLogText(new Error("只进日志"));
    expect(recentFailures()).toEqual([]);

    failureText(new Error("上过屏"));
    expect(recentFailures().map((failure) => failure.message)).toEqual(["上过屏"]);
  });
});
