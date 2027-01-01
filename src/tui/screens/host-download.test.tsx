import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { render, waitUntilRenderFlush } from "../../test-support/ink.js";

import { DEFAULT_LOCALE, setLocale } from "../../i18n/index.js";
import type { HostLaunchStage } from "../../server-client/index.js";
import { HostDownloadScreen, type HostDownloadScreenResult } from "./host-download.js";
import { until } from "../../test-support/clock.js";

beforeEach(() => setLocale("zh"));
afterEach(() => setLocale(DEFAULT_LOCALE));

const delay = async (ms = 8) => {
  await new Promise((resolve) => setTimeout(resolve, ms));
};

function scriptedConnect(scenes: Array<{ stages?: HostLaunchStage[]; reason: string | null }>) {
  const calls: HostLaunchStage[][] = [];
  const connect = async (hooks: {
    onStage: (stage: HostLaunchStage) => void;
    signal: AbortSignal;
  }): Promise<string | null> => {
    const scene = scenes.shift();
    if (!scene) throw new Error("剧本用完了（屏不该再拉一次）");
    const reported: HostLaunchStage[] = [];
    calls.push(reported);
    for (const stage of scene.stages ?? []) {
      reported.push(stage);
      hooks.onStage(stage);
      await delay(2);
    }
    return scene.reason;
  };
  return { connect, calls };
}

function mountScreen(connect: Parameters<typeof HostDownloadScreen>[0]["connect"]) {
  const results: HostDownloadScreenResult[] = [];
  const view = render(<HostDownloadScreen connect={connect} />);
  void view.waitUntilExit().then((result) => {
    results.push(result as HostDownloadScreenResult);
  });
  return {
    results,
    stdin: view.stdin,
    frame: () => view.lastFrame() ?? "",
    frames: () => view.frames,
    unmount: view.unmount,
  };
}

describe("阶段：一行行往下换，不报百分比", () => {
  it("解析版本 → 下载 → 安装 → 启动宿主 → 连上，最后报 connected", async () => {
    const { connect } = scriptedConnect([
      {
        stages: ["resolving", "downloading", "installing", "starting", "connected"],
        reason: null,
      },
    ]);
    const screen = mountScreen(connect);

    await until(() => screen.results.length > 0, "连上的结局回来");
    expect(screen.results).toEqual([{ kind: "connected" }]);
    screen.unmount();
  });

  it("每个阶段都在屏幕上真的出现过（不是一口气跳到结尾），次序不乱", async () => {
    const connect = async (hooks: {
      onStage: (stage: HostLaunchStage) => void;
      signal: AbortSignal;
    }): Promise<string | null> => {
      for (const stage of [
        "resolving",
        "downloading",
        "installing",
        "starting",
      ] as HostLaunchStage[]) {
        hooks.onStage(stage);
        await delay(20);
      }
      return "拉不起来（这条只验阶段）";
    };
    const screen = mountScreen(connect);
    await until(() => screen.frame().includes("拉不起来"), "这条路的结局上屏");

    const frames = screen.frames();
    const at = (text: string) => frames.findIndex((frame) => frame.includes(text));
    expect(at("查询要下载的版本")).toBeGreaterThanOrEqual(0);
    expect(at("下载宿主")).toBeGreaterThan(at("查询要下载的版本"));
    expect(at("下载并安装宿主")).toBeGreaterThan(at("下载宿主"));
    expect(at("启动宿主")).toBeGreaterThan(at("下载并安装宿主"));
    expect(frames.join("")).not.toMatch(/\d+%/);
    screen.unmount();
  });

  it("只来了 connected（宿主本来就在跑）→ 一个字节都不画，也不该闪一下", async () => {
    const connect = async (hooks: {
      onStage: (stage: HostLaunchStage) => void;
      signal: AbortSignal;
    }): Promise<string | null> => {
      hooks.onStage("connected");
      await delay(20);
      return null;
    };
    const screen = mountScreen(connect);

    await delay(10);
    expect(screen.frame()).toBe("");
    await until(() => screen.results.length > 0, "connected 的结局回来");
    expect(screen.frame().trim()).toBe("");
    expect(screen.results).toEqual([{ kind: "connected" }]);
    screen.unmount();
  });
});

describe("失败：真原因 + R 重试", () => {
  it("失败 → 屏上是那一句原话；按 R 再拉一次（第二次成功）", async () => {
    const { connect, calls } = scriptedConnect([
      {
        stages: ["resolving", "installing"],
        reason: "起不来宿主：数据根上那一份在写出发现文件之前退了",
      },
      { stages: ["resolving"], reason: null },
    ]);
    const screen = mountScreen(connect);

    await until(() => screen.frame().includes("在写出发现文件之前退了"), "失败原因上屏");
    expect(screen.frame()).toContain("R");
    expect(screen.results).toEqual([]);

    await waitUntilRenderFlush();
    screen.stdin.write("r");
    await until(() => screen.results.length > 0, "按 R 之后第二次拉起的结局回来");

    expect(calls).toHaveLength(2);
    expect(screen.results).toEqual([{ kind: "connected" }]);
    screen.unmount();
  });

  it("还没失败时按 R 不会重拉（那个键只在有原因的时候有意义）", async () => {
    const gate: { open: (() => void) | null } = { open: null };
    let calls = 0;
    const connect = async (hooks: {
      onStage: (stage: HostLaunchStage) => void;
      signal: AbortSignal;
    }): Promise<string | null> => {
      calls += 1;
      if (calls > 1) return null;
      hooks.onStage("resolving");
      await new Promise<void>((resolve) => {
        gate.open = resolve;
      });
      return "第一条原因";
    };
    const screen = mountScreen(connect);

    await until(() => screen.frame().includes("查询要下载的版本"), "「正在拉起」上屏");
    await waitUntilRenderFlush();

    screen.stdin.write("r");
    await waitUntilRenderFlush();
    expect(calls).toBe(1);
    expect(screen.frame()).toContain("查询要下载的版本");

    gate.open?.();
    await until(() => screen.frame().includes("第一条原因"), "失败原因上屏");
    expect(calls).toBe(1);

    screen.stdin.write("r");
    await until(() => calls === 2, "失败之后按 R 真的重拉了");
    await until(() => screen.results.length > 0, "第二次拉起的结局回来");
    screen.unmount();
  });
});

describe("Esc / Ctrl+C：折回连接屏，不退出程序", () => {
  it("拉起中按 Esc → 停手并折回（原因是一句「已取消」）", async () => {
    let aborted = false;
    const connect = async (hooks: {
      onStage: (stage: HostLaunchStage) => void;
      signal: AbortSignal;
    }): Promise<string | null> => {
      hooks.onStage("resolving");
      await new Promise<void>((resolve) => {
        hooks.signal.addEventListener("abort", () => {
          aborted = true;
          resolve();
        });
      });
      return "已取消";
    };
    const screen = mountScreen(connect);

    await until(() => screen.frame().includes("查询要下载的版本"), "「正在拉起」上屏");
    await waitUntilRenderFlush();
    screen.stdin.write("\u001b");
    await until(() => screen.results.length > 0, "Esc 被处理成「折回」");

    expect(aborted).toBe(true);
    expect(screen.results).toEqual([{ kind: "fallback", reason: "已取消，本机宿主未启动" }]);
    screen.unmount();
  });

  it("失败之后按 Esc → 折回时带的是那句**真原因**（不是一句空话）", async () => {
    const { connect } = scriptedConnect([
      { stages: ["resolving"], reason: "起不来宿主：它的输出在 logs/app.log" },
    ]);
    const screen = mountScreen(connect);

    await until(() => screen.frame().includes("logs/app.log"), "失败原因上屏");
    await waitUntilRenderFlush();
    screen.stdin.write("\u001b");
    await until(() => screen.results.length > 0, "Esc 被处理成「折回」");

    expect(screen.results).toEqual([
      { kind: "fallback", reason: "起不来宿主：它的输出在 logs/app.log" },
    ]);
    screen.unmount();
  });

  it("Ctrl+C 与 Esc 同义：回连接屏，不退出程序", async () => {
    const { connect } = scriptedConnect([{ stages: ["resolving"], reason: "连不上" }]);
    const screen = mountScreen(connect);

    await until(() => screen.frame().includes("连不上"), "失败原因上屏");
    await waitUntilRenderFlush();
    screen.stdin.write("\u0003");
    await until(() => screen.results.length > 0, "Ctrl+C 被处理成「折回」");

    expect(screen.results).toEqual([{ kind: "fallback", reason: "连不上" }]);
    screen.unmount();
  });
});
