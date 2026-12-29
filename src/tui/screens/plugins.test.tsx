import { render, waitUntilRenderFlush } from "../../test-support/ink.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_LOCALE, setLocale, t } from "../../i18n/index.js";
import { displayWidth } from "../text.js";
import { PluginsScreen } from "./plugins.js";
import { until } from "../../test-support/clock.js";
import { pluginRows, pluginsListing } from "../../test-support/plugins.js";

beforeEach(() => setLocale("zh"));
afterEach(() => setLocale(DEFAULT_LOCALE));

const SIZE = { columns: 100, rows: 24 };
const DOWN = "\u001B[B";
const ENTER = "\r";
const ESC = "\u001B";

function mount(
  options: {
    plugins?: ReturnType<typeof pluginRows>;
    stateError?: string | null;
    notice?: string | null;
    onToggle?: (id: string, enabled: boolean) => Promise<string | null>;
  } = {},
) {
  const toggled: Array<{ id: string; enabled: boolean }> = [];
  const onToggle =
    options.onToggle ??
    (async (id: string, enabled: boolean) => {
      toggled.push({ id, enabled });
      return null;
    });
  const onBack = vi.fn();
  const listing = pluginsListing(options.plugins ?? pluginRows());
  const view = render(
    <PluginsScreen
      columns={SIZE.columns}
      rows={SIZE.rows}
      plugins={listing.plugins}
      stateError={options.stateError ?? listing.stateError ?? null}
      notice={options.notice}
      onToggle={onToggle}
      onBack={onBack}
    />,
  );
  return { ...view, toggled, onBack };
}

describe("插件那一屏：内置只读、用户带开关", () => {
  it("一份表进来：两行都在，内置那行印只读、用户那行印开关与本次结果，来源写「内置」", async () => {
    const { lastFrame, unmount } = mount();
    await waitUntilRenderFlush();
    const frame = lastFrame() ?? "";
    expect(frame).toContain("handoff");
    expect(frame).toContain("smoke");
    expect(frame).toContain(t("plugins.origin.factory"));
    expect(frame).toContain(t("plugins.readonly"));
    expect(frame).toContain(t("plugins.origin.user"));
    expect(frame).toContain(t("plugins.enabled"));
    expect(frame).toContain(t("plugins.state.installed"));
    unmount();
  });

  it("内置那行按 Enter 不发调用；用户那行按 Enter 发的是它自己那一颗的新愿望", async () => {
    const { stdin, toggled, unmount } = mount();
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    expect(toggled).toEqual([]);
    stdin.write(DOWN);
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => toggled.length > 0, "用户那一行的开关调用落地");
    expect(toggled).toEqual([{ id: "smoke", enabled: false }]);
    unmount();
  });

  it("列头与每一行对齐：来源、启用、状态三列各从同一格开始", async () => {
    const { lastFrame, unmount } = mount();
    await waitUntilRenderFlush();
    const lines = (lastFrame() ?? "").split("\n");
    const header = lines.find((line) => line.includes(t("plugins.col.origin")))!;
    const factory = lines.find((line) => line.includes("handoff"))!;
    const user = lines.find((line) => line.includes("smoke"))!;
    const at = (line: string, text: string): number =>
      displayWidth(line.slice(0, line.indexOf(text)));
    expect(at(factory, t("plugins.origin.factory"))).toBe(at(header, t("plugins.col.origin")));
    expect(at(user, t("plugins.origin.user"))).toBe(at(header, t("plugins.col.origin")));
    expect(at(factory, t("plugins.readonly"))).toBe(at(header, t("plugins.col.enabled")));
    expect(at(user, t("plugins.enabled"))).toBe(at(header, t("plugins.col.enabled")));
    expect(at(factory, t("plugins.state.installed"))).toBe(at(header, t("plugins.col.state")));
    expect(at(user, t("plugins.state.installed"))).toBe(at(header, t("plugins.col.state")));
    unmount();
  });

  it("state 的本次结果照宿主给的画：failed 那一行把 reason 原样摆上来（不再译一遍）", async () => {
    const reason = "「smoke」装不上：入口 index.mjs 读不出来";
    const { lastFrame, unmount } = mount({
      plugins: pluginRows({ smoke: { enabled: false, state: "failed", reason } }),
    });
    await waitUntilRenderFlush();
    const frame = lastFrame() ?? "";
    expect(frame).toContain(t("plugins.state.failed"));
    expect(frame).toContain(reason);
    unmount();
  });
});

describe("两格分开：enabled 是愿望、state 是本次启动的结果", () => {
  it("已停用但本次仍在跑（愿望关、实际 installed）：行里写已停用与正在运行，下面说重启宿主后生效", async () => {
    const { lastFrame, unmount } = mount({
      plugins: pluginRows({ smoke: { enabled: false, state: "installed" } }),
    });
    await waitUntilRenderFlush();
    const lines = (lastFrame() ?? "").split("\n");
    const at = lines.findIndex((line) => line.includes("smoke"));
    expect(lines[at]).toContain(t("plugins.disabled"));
    expect(lines[at]).toContain(t("plugins.state.installed"));
    expect(lines[at + 1]).toContain(t("plugins.pending"));
    unmount();
  });

  it("已启用但本次没装（愿望开、实际 disabled）：行里写已启用与本次未运行，下面同样说重启宿主后生效", async () => {
    const { lastFrame, unmount } = mount({
      plugins: pluginRows({ smoke: { enabled: true, state: "disabled" } }),
    });
    await waitUntilRenderFlush();
    const lines = (lastFrame() ?? "").split("\n");
    const at = lines.findIndex((line) => line.includes("smoke"));
    expect(lines[at]).toContain(t("plugins.enabled"));
    expect(lines[at]).toContain(t("plugins.state.disabled"));
    expect(lines[at + 1]).toContain(t("plugins.pending"));
    unmount();
  });

  it("两格一致（愿望开、实际 installed）：不说待重启", async () => {
    const { lastFrame, unmount } = mount();
    await waitUntilRenderFlush();
    const frame = lastFrame() ?? "";
    expect(frame).not.toContain(t("plugins.pending"));
    unmount();
  });
});

describe("顶层 stateError 与失败", () => {
  it("状态表读不出来那一句摆在屏顶（原样上屏），行照样在", async () => {
    const stateError = "插件状态表 plugins.json 读不出来：它不是合法 JSON，未改动它";
    const { lastFrame, unmount } = mount({
      plugins: pluginRows({ smoke: { state: "failed" } }),
      stateError,
    });
    await waitUntilRenderFlush();
    const frame = lastFrame() ?? "";
    expect(frame).toContain(stateError);
    expect(frame).toContain("handoff");
    unmount();
  });

  it("开关被宿主拒了：那一句原话留在屏上，不假装改成了", async () => {
    const failure = "插件「smoke」找不到：这一台宿主上没有这一颗（plugin-missing）";
    const { stdin, lastFrame, unmount } = mount({
      onToggle: async () => failure,
    });
    await waitUntilRenderFlush();
    stdin.write(DOWN);
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => (lastFrame() ?? "").includes(failure), "宿主那一句原话上屏");
    unmount();
  });

  it("Esc 退出去：交回给外面那一层", async () => {
    const { stdin, onBack, unmount } = mount();
    await waitUntilRenderFlush();
    stdin.write(ESC);
    await until(() => onBack.mock.calls.length > 0, "Esc 交回给外面");
    unmount();
  });
});
