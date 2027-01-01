import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { render, waitUntilRenderFlush } from "../../test-support/ink.js";
import { until } from "../../test-support/clock.js";

import { DEFAULT_LOCALE, setLocale, t } from "../../i18n/index.js";
import type { LocalHostFacts, LocalHostStop, LocalHostUpgrade } from "../../local-host-control.js";
import type { HostHandles } from "../../server-client/index.js";
import {
  HostDiagnoseScreen,
  type HostDiagnoseProps,
  type HostDiagnoseResult,
} from "./host-diagnose.js";

beforeEach(() => setLocale("zh"));
afterEach(() => setLocale(DEFAULT_LOCALE));

const ENTER = "\r";
const ESC = "\u001b";
const DOWN = "\u001b[B";

const fakeHost = {
  mode: "local",
  url: "ws://127.0.0.1:8790",
  version: "9.9.9",
} as unknown as HostHandles;

const FACTS: LocalHostFacts = { pid: 4242, running: true, version: "1.0.0" };

function mountScreen(overrides: Partial<HostDiagnoseProps> = {}) {
  const results: HostDiagnoseResult[] = [];
  const calls: string[] = [];
  const stopped: LocalHostStop = { kind: "stopped", pid: 4242 };
  const view = render(
    <HostDiagnoseScreen
      reason="宿主没起来"
      facts={() => FACTS}
      connect={async () => {
        calls.push("connect");
        return fakeHost;
      }}
      stop={async () => {
        calls.push("stop");
        return stopped;
      }}
      upgrade={async () => {
        calls.push("upgrade");
        return { version: "9.9.9" } satisfies LocalHostUpgrade;
      }}
      {...overrides}
    />,
  );
  void view.waitUntilExit().then((result) => {
    results.push(result as HostDiagnoseResult);
  });
  return {
    view,
    calls,
    results,
    frame: () => view.lastFrame() ?? "",
    stdin: view.stdin,
  };
}

async function choose(screen: ReturnType<typeof mountScreen>, index: number): Promise<void> {
  await waitUntilRenderFlush();
  for (let i = 0; i < index; i += 1) {
    screen.stdin.write(DOWN);
    await waitUntilRenderFlush();
  }
  screen.stdin.write(ENTER);
}

describe("诊断屏：原因、本机那台的事实与六个动作", () => {
  it("第一屏摆出失败原因与本机宿主的事实，六项动作都在", () => {
    const screen = mountScreen();

    expect(screen.frame()).toContain(t("diagnose.title"));
    expect(screen.frame()).toContain(t("diagnose.reason", { reason: "宿主没起来" }));
    expect(screen.frame()).toContain("4242");
    expect(screen.frame()).toContain("1.0.0");
    for (const key of [
      "diagnose.retry",
      "diagnose.restart",
      "diagnose.kill",
      "diagnose.upgrade",
      "diagnose.back",
      "diagnose.exit",
    ] as const) {
      expect(screen.frame()).toContain(t(key));
    }
    screen.view.unmount();
  });

  it("重试连着上了：交回 connected 与那条连接", async () => {
    const screen = mountScreen();

    await choose(screen, 0);
    await until(() => screen.results.length > 0, "重试的结局");

    expect(screen.calls).toEqual(["connect"]);
    expect(screen.results).toEqual([{ kind: "connected", host: fakeHost }]);
  });

  it("重启：先停旧进程，再连；成了交回 connected", async () => {
    const screen = mountScreen();

    await choose(screen, 1);
    await until(() => screen.results.length > 0, "重启的结局");

    expect(screen.calls).toEqual(["stop", "connect"]);
    expect(screen.results).toEqual([{ kind: "connected", host: fakeHost }]);
  });

  it("杀死：只停进程，不重连，留在这一屏说一句", async () => {
    const screen = mountScreen();

    await choose(screen, 2);
    await until(() => screen.frame().includes(t("diagnose.killed", { pid: 4242 })), "关掉那句");

    expect(screen.calls).toEqual(["stop"]);
    expect(screen.results).toEqual([]);
    expect(screen.frame()).toContain(t("diagnose.retry"));
  });

  it("重启时停进程失败：把原因摆出来，一次连接都不发", async () => {
    const screen = mountScreen({
      stop: async () => ({ kind: "failed", why: "权限不够" }),
    });

    await choose(screen, 1);
    await until(() => screen.frame().includes("权限不够"), "停进程失败那句");

    expect(screen.calls).toEqual([]);
    expect(screen.results).toEqual([]);
  });

  it("升级：查版本、记下并重启，然后连着上了", async () => {
    const screen = mountScreen();

    await choose(screen, 3);
    await until(() => screen.results.length > 0, "升级的结局");

    expect(screen.calls).toEqual(["upgrade", "connect"]);
    expect(screen.results).toEqual([{ kind: "connected", host: fakeHost }]);
  });

  it("升级查不到新版本：摆出那一句原因，不重连", async () => {
    const screen = mountScreen({
      upgrade: async () => ({ reason: "已是最新版本 v9.9.9，无需升级" }),
    });

    await choose(screen, 3);
    await until(() => screen.frame().includes("已是最新版本 v9.9.9，无需升级"), "升级失败那句");

    expect(screen.calls).toEqual([]);
    expect(screen.results).toEqual([]);
  });

  it("重连又失败：把新的失败原因摆出来，留在这一屏", async () => {
    const screen = mountScreen({ connect: async () => "宿主还是没起来" });

    await choose(screen, 0);
    await until(() => screen.frame().includes("宿主还是没起来"), "新的失败原因");

    expect(screen.results).toEqual([]);
    expect(screen.frame()).toContain(t("diagnose.retry"));
  });

  it("Esc 回连接屏；Ctrl+C 直接退出", async () => {
    const back = mountScreen();
    await waitUntilRenderFlush();
    back.stdin.write(ESC);
    await until(() => back.results.length > 0, "Esc 的结局");
    expect(back.results).toEqual([{ kind: "back" }]);

    const quit = mountScreen();
    await waitUntilRenderFlush();
    quit.stdin.write("\u0003");
    await until(() => quit.results.length > 0, "Ctrl+C 的结局");
    expect(quit.results).toEqual([{ kind: "exit" }]);
  });
});
