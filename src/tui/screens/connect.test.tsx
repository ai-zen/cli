import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { render, waitUntilRenderFlush } from "../../test-support/ink.js";

import type { ConnectPlan } from "../../connect-plan.js";
import { DEFAULT_LOCALE, setLocale } from "../../i18n/index.js";
import type { HostHandles } from "../../server-client/index.js";
import { ConnectScreen, type ConnectAttempt, type ConnectScreenResult } from "./connect.js";
import { until } from "../../test-support/clock.js";

beforeEach(() => setLocale("zh"));
afterEach(() => setLocale(DEFAULT_LOCALE));

const ENTER = "\r";
const ESC = "\u001b";

const fakeHost = {
  mode: "remote",
  url: "wss://ai-zen.example.com",
  version: "9.9.9",
} as unknown as HostHandles;

function mountScreen(props: Partial<Parameters<typeof ConnectScreen>[0]> = {}) {
  const seen: ConnectPlan[] = [];
  const results: ConnectScreenResult[] = [];
  const view = render(
    <ConnectScreen
      initial={props.initial ?? null}
      {...(props.reason === undefined ? {} : { reason: props.reason })}
      onResult={(result) => results.push(result)}
      connect={
        props.connect ??
        (async (plan) => {
          seen.push(plan);
          return { ok: true, host: fakeHost } satisfies ConnectAttempt;
        })
      }
    />,
  );
  return { view, seen, results, frame: () => view.lastFrame() ?? "", stdin: view.stdin };
}

describe("摆出来的那一屏：带上真原因", () => {
  it("连不上的原因摆在第 2 行上一字不改（不是一句「连接失败」）", () => {
    const screen = mountScreen({ reason: "远端宿主「wss://ai-zen.example.com」拒绝了这一串令牌" });

    expect(screen.frame()).toContain("✖ 远端宿主「wss://ai-zen.example.com」拒绝了这一串令牌");
    expect(screen.frame()).toContain("本机");
    expect(screen.frame()).toContain("远端");
    expect(screen.frame()).toContain("退出");
    expect(screen.frame()).not.toContain("重试");
    screen.view.unmount();
  });

  it("第一次进来（没有原因）：说清这是让人选一台", () => {
    const screen = mountScreen();
    expect(screen.frame()).toContain("请选择要连接的宿主");
    screen.view.unmount();
  });
});

describe("选项那一屏：不连接也能先进界面，本机与远端照旧", () => {
  it("回车（第一项）→ `offline`：不连接宿主，界面照进", async () => {
    const screen = mountScreen({
      connect: async () => {
        throw new Error("选了不连接不该在这一屏里连");
      },
    });

    await waitUntilRenderFlush();
    expect(screen.frame()).toContain("不连接宿主，先进界面");
    screen.stdin.write(ENTER);
    await until(() => screen.results.length > 0, "选了不连接的结局");

    expect(screen.results).toEqual([{ kind: "offline" }]);
    screen.view.unmount();
  });

  it("第二项本机：回车 → `chosen` 本机（这一屏自己不连，拉起那一屏由门外那一层摆）", async () => {
    const screen = mountScreen({
      connect: async () => {
        throw new Error("选了本机不该在这一屏里连");
      },
    });

    await waitUntilRenderFlush();
    screen.stdin.write("\u001b[B");
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await until(() => screen.results.length > 0, "选了本机的结局");

    expect(screen.results).toEqual([{ kind: "chosen", plan: { mode: "local" } }]);
    screen.view.unmount();
  });
});

describe("选远端：地址 → 令牌 → 要不要记住 → 连", () => {
  it("一路填下来：地址归一化成 ws://，令牌带进 plan，默认那一项是「不记」", async () => {
    const screen = mountScreen();

    await waitUntilRenderFlush();
    screen.stdin.write("\u001b[B");
    await waitUntilRenderFlush();
    screen.stdin.write("\u001b[B");
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("宿主地址"), "地址那一屏");
    screen.stdin.write("10.0.0.5:8790");
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("访问令牌"), "令牌那一屏");
    screen.stdin.write("tok-new");
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("是否记住该令牌"), "记住那一问");
    const selected =
      screen
        .frame()
        .split("\n")
        .find((line) => line.includes("❯")) ?? "";
    expect(selected).toContain("不记");
    screen.stdin.write(ENTER);
    await until(() => screen.results.length > 0, "连上的结局");

    expect(screen.seen).toEqual([{ mode: "remote", url: "ws://10.0.0.5:8790", token: "tok-new" }]);
    expect(screen.results).toEqual([
      {
        kind: "connected",
        plan: { mode: "remote", url: "ws://10.0.0.5:8790", token: "tok-new" },
        host: fakeHost,
        rememberToken: false,
      },
    ]);
    screen.view.unmount();
  });

  it("在记住那一问上选「记住」：交回去的是 `rememberToken: true`", async () => {
    const screen = mountScreen();

    await waitUntilRenderFlush();
    screen.stdin.write("\u001b[B");
    await waitUntilRenderFlush();
    screen.stdin.write("\u001b[B");
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("宿主地址"), "地址那一屏");
    screen.stdin.write("wss://ai-zen.example.com");
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("访问令牌"), "令牌那一屏");
    screen.stdin.write("tok-new");
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("是否记住该令牌"), "记住那一问");
    screen.stdin.write("\u001b[B");
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await until(() => screen.results.length > 0, "连上的结局");

    expect(screen.results[0]).toMatchObject({ kind: "connected", rememberToken: true });
    screen.view.unmount();
  });

  it("地址敲错：当场说，不进令牌那一屏", async () => {
    const screen = mountScreen({
      connect: async () => {
        throw new Error("不该走到连这一步");
      },
    });

    await waitUntilRenderFlush();
    screen.stdin.write("\u001b[B");
    await waitUntilRenderFlush();
    screen.stdin.write("\u001b[B");
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("宿主地址"), "地址那一屏");
    screen.stdin.write("ftp://example.com");
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await waitUntilRenderFlush();

    expect(screen.frame()).toContain("ftp://example.com");
    expect(screen.frame()).not.toContain("访问令牌");
    screen.view.unmount();
  });

  it("连不上：回到选项那一屏，把真原因摆出来（屏自己不重试）", async () => {
    let calls = 0;
    const screen = mountScreen({
      connect: async () => {
        calls += 1;
        return { ok: false, reason: "令牌无效" };
      },
    });

    await waitUntilRenderFlush();
    screen.stdin.write("\u001b[B");
    await waitUntilRenderFlush();
    screen.stdin.write("\u001b[B");
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("宿主地址"), "地址那一屏");
    screen.stdin.write("wss://ai-zen.example.com");
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("访问令牌"), "令牌那一屏");
    screen.stdin.write("tok-bad");
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("是否记住该令牌"), "记住那一问");
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("令牌无效"), "失败原因回到选项那一屏");

    expect(calls).toBe(1);
    expect(screen.results).toEqual([]);
    expect(screen.frame()).toContain("重试");
    screen.view.unmount();
  });

  it("Esc 在选项那一屏上是退出（交回去的是 `kind: exit`，不是失败）", async () => {
    const screen = mountScreen({
      connect: async () => {
        throw new Error("不该走到连这一步");
      },
    });

    await waitUntilRenderFlush();
    screen.stdin.write(ESC);
    await until(() => screen.results.length > 0, "Esc 被处理成「退出」");

    expect(screen.results).toEqual([{ kind: "exit" }]);
    screen.view.unmount();
  });
});
