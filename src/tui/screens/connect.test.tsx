/**
 * 连接屏：选本机 / 远端（地址 + 令牌 + 要不要记住）、连不上把真原因摆出来、退出。
 *
 * 这一组用 ink-testing-library 真渲染（键盘操作只有真按键能验），结局用注入的办法接住 —— 屏本身
 * 走的是 ink 的 `exit`，而用例要读的是它交出去的那一份。
 *
 * 三条钉的是 PRD 4.5 的那两句：
 *
 * - 「连不上要给出真原因」：那一句是 `connect` 交回来的成品句子，屏不改写；
 * - 「令牌要不要落盘由用户答」：地址、令牌之后**还有一问**（记住 / 不记），而且默认高亮的是「不记」——
 *   选错一次的代价只是下次再填一遍，反过来是把凭据悄悄写到盘上。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { render } from "ink-testing-library";

import type { ConnectPlan } from "../../connect-plan.js";
import { DEFAULT_LOCALE, setLocale } from "../../i18n/index.js";
import type { HostHandles } from "../../server-client/index.js";
import { ConnectScreen, type ConnectAttempt, type ConnectScreenResult } from "./connect.js";

beforeEach(() => setLocale("zh"));
// 语言是模块级状态（`vitest.config.ts` 的 `isolate: false`）：锁了就要还原
afterEach(() => setLocale(DEFAULT_LOCALE));

/** 让出几拍宏任务：让的是执行顺序，不是时长（敲键之前必须先让一拍） */
const settle = async (turns = 2) => {
  for (let turn = 0; turn < turns; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

/** 等到 `check()` 成立就返回；超时抛错，错误里说清等的是什么 */
const until = async (check: () => boolean, what: string, timeoutMs = 1000) => {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(`等不到：${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

const ENTER = "\r";
const ESC = "\u001b";

const fakeHost = {
  mode: "remote",
  url: "wss://ai-zen.example.com",
  version: "9.9.9",
} as unknown as HostHandles;

/**
 * 摆一屏：结局用 `onResult` 接住（不去动 ink 的退出通道），`connect` 收过的每一份也记下来。
 */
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
    // 四个选项都在：本机 / 远端 / 退出（没有「重试」——这一趟还没试过远端那一台）
    expect(screen.frame()).toContain("本机");
    expect(screen.frame()).toContain("远端");
    expect(screen.frame()).toContain("退出");
    expect(screen.frame()).not.toContain("重试");
    screen.view.unmount();
  });

  it("第一次进来（没有原因）：说清这是让人选一台", () => {
    const screen = mountScreen();
    expect(screen.frame()).toContain("请选择要连哪一台宿主");
    screen.view.unmount();
  });
});

describe("选本机：把那一格交回去，连不连由门外那一层做", () => {
  it("回车 → `chosen` 本机（这一屏自己不连，拉起那一屏由门外那一层摆）", async () => {
    const screen = mountScreen({
      connect: async () => {
        throw new Error("选了本机不该在这一屏里连");
      },
    });

    await settle();
    screen.stdin.write(ENTER);
    await until(() => screen.results.length > 0, "选了本机的结局");

    expect(screen.results).toEqual([{ kind: "chosen", plan: { mode: "local" } }]);
    screen.view.unmount();
  });
});

describe("选远端：地址 → 令牌 → 要不要记住 → 连", () => {
  it("一路填下来：地址归一化成 ws://，令牌带进 plan，默认那一项是「不记」", async () => {
    const screen = mountScreen();

    // 远端 → 地址
    await settle();
    screen.stdin.write("\u001b[B"); // ↓
    await settle();
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("宿主地址"), "地址那一屏");
    // 裸 host:port 也认（按 ws:// 读）
    screen.stdin.write("10.0.0.5:8790");
    await settle();
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("访问令牌"), "令牌那一屏");
    screen.stdin.write("tok-new");
    await settle();
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("记住这一串令牌吗"), "记住那一问");
    // 默认高亮的是「不记」：带着选中标记 `❯` 的那一行就是它（选错一次的代价只是下次再填一遍）
    const selected =
      screen
        .frame()
        .split("\n")
        .find((line) => line.includes("❯")) ?? "";
    expect(selected).toContain("不记");
    screen.stdin.write(ENTER);
    await until(() => screen.results.length > 0, "连上的结局");

    expect(screen.seen).toEqual([{ mode: "remote", url: "ws://10.0.0.5:8790", token: "tok-new" }]);
    // 「不记」那一份交回去时带的是 `rememberToken: false`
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

    await settle();
    screen.stdin.write("\u001b[B");
    await settle();
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("宿主地址"), "地址那一屏");
    screen.stdin.write("wss://ai-zen.example.com");
    await settle();
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("访问令牌"), "令牌那一屏");
    screen.stdin.write("tok-new");
    await settle();
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("记住这一串令牌吗"), "记住那一问");
    screen.stdin.write("\u001b[B"); // ↓ 到「记住」
    await settle();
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

    await settle();
    screen.stdin.write("\u001b[B");
    await settle();
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("宿主地址"), "地址那一屏");
    screen.stdin.write("ftp://example.com");
    await settle();
    screen.stdin.write(ENTER);
    await settle();

    // 屏上还是地址那一屏，并且带着那一句错（原串在里面，人认得出自己敲了什么）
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

    await settle();
    screen.stdin.write("\u001b[B");
    await settle();
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("宿主地址"), "地址那一屏");
    screen.stdin.write("wss://ai-zen.example.com");
    await settle();
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("访问令牌"), "令牌那一屏");
    screen.stdin.write("tok-bad");
    await settle();
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("记住这一串令牌吗"), "记住那一问");
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("令牌无效"), "失败原因回到选项那一屏");

    expect(calls).toBe(1);
    expect(screen.results).toEqual([]);
    // 回来之后多了「重试」那一项（这一趟试过远端那一台）
    expect(screen.frame()).toContain("重试");
    screen.view.unmount();
  });

  it("Esc 在选项那一屏上是退出（交回去的是 `kind: exit`，不是失败）", async () => {
    const screen = mountScreen({
      connect: async () => {
        throw new Error("不该走到连这一步");
      },
    });

    await settle();
    screen.stdin.write(ESC);
    await until(() => screen.results.length > 0, "Esc 被处理成「退出」");

    expect(screen.results).toEqual([{ kind: "exit" }]);
    screen.view.unmount();
  });
});
