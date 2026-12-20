import { render, waitUntilRenderFlush } from "../../test-support/ink.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingRowWithLayer } from "@ai-zen/agents-sdk";

import { DEFAULT_LOCALE, setLocale, t } from "../../i18n/index.js";
import { SettingsScreen } from "./settings.js";
import type { SelectItem } from "../components.js";
import { until } from "../../test-support/clock.js";
import { settingRows } from "../../test-support/settings.js";

beforeEach(() => setLocale("zh"));
afterEach(() => setLocale(DEFAULT_LOCALE));

const SIZE = { columns: 100, rows: 24 };
const DOWN = "\u001B[B";
const ENTER = "\r";
const ESC = "\u001B";

function mount(
  options: {
    settings?: readonly SettingRowWithLayer[];
    choiceLists?: Partial<
      Record<NonNullable<SettingRowWithLayer["choices"]>, readonly SelectItem<string>[]>
    >;
    onSet?: (key: string, value: unknown) => Promise<string | null>;
  } = {},
) {
  const written: Array<{ key: string; value: unknown }> = [];
  const onSet =
    options.onSet ??
    (async (key: string, value: unknown) => {
      written.push({ key, value });
      return null;
    });
  const onBack = vi.fn();
  const view = render(
    <SettingsScreen
      columns={SIZE.columns}
      rows={SIZE.rows}
      settings={options.settings ?? settingRows()}
      choiceLists={options.choiceLists}
      onSet={onSet}
      onBack={onBack}
    />,
  );
  return { ...view, written, onBack };
}

describe("设置那一屏：一行一格，照登记表长出来", () => {
  it("十一格逐行都在，那一句人话就是行上那个 label", async () => {
    const { lastFrame, unmount } = mount();
    await waitUntilRenderFlush();
    const frame = lastFrame() ?? "";
    for (const row of settingRows()) expect(frame).toContain(row.label);
    unmount();
  });

  it("加一格设置（宿主多一行）：客户端不改一行就看得见它", async () => {
    const extra: SettingRowWithLayer = {
      key: "acmeKnob",
      type: "string",
      values: ["low", "high"],
      default: "low",
      label: "某个新加的那一格（用例里编的）",
      value: "low",
      layer: "default",
    };
    const { lastFrame, unmount } = mount({ settings: [...settingRows(), extra] });
    await waitUntilRenderFlush();
    const frame = lastFrame() ?? "";
    expect(frame).toContain("某个新加的那一格（用例里编的）");
    expect(frame).toContain("low");
    unmount();
  });

  it("开关：一下就是另一档（不必再进一层屏）", async () => {
    const { stdin, written, unmount } = mount({
      settings: [settingRows().find((row) => row.key === "autoTitle")!],
    });
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => written.length > 0, "写那一格落地");
    expect(written[0]).toEqual({ key: "autoTitle", value: false });
    unmount();
  });

  it("一列里挑一个：候选就是那一行的 values，末尾还有「恢复默认」", async () => {
    const { stdin, written, lastFrame, unmount } = mount({
      settings: [settingRows().find((row) => row.key === "abortedMessageStrategy")!],
    });
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => (lastFrame() ?? "").includes("drop"), "那一列画出来了");
    stdin.write(DOWN);
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => written.length > 0, "写那一格落地");
    expect(written[0]).toEqual({ key: "abortedMessageStrategy", value: "drop" });
    unmount();
  });

  it("「恢复默认」送 null（那一格从文件里删掉），不是写一个默认值", async () => {
    const { stdin, written, lastFrame, unmount } = mount({
      settings: [settingRows({ language: "zh" }).find((row) => row.key === "language")!],
    });
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => (lastFrame() ?? "").includes(t("settings.reset")), "「恢复默认」那一项在");
    stdin.write(DOWN);
    await waitUntilRenderFlush();
    stdin.write(DOWN);
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => written.length > 0, "恢复默认落地");
    expect(written[0]).toEqual({ key: "language", value: null });
    unmount();
  });

  it("数：输入框里那一串是数就交数上去（值域由宿主判，这一层不判）", async () => {
    const { stdin, written, unmount } = mount({
      settings: [settingRows().find((row) => row.key === "maxToolOutput")!],
    });
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    stdin.write("\u0015");
    await waitUntilRenderFlush();
    stdin.write("4096");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => written.length > 0, "写那一格落地");
    expect(written[0]).toEqual({ key: "maxToolOutput", value: 4096 });
    unmount();
  });

  it("数：填的不是数就不发（那一句在屏上），一个往返都不发", async () => {
    const { stdin, written, lastFrame, unmount } = mount({
      settings: [settingRows().find((row) => row.key === "maxToolOutput")!],
    });
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    stdin.write("\u0015");
    await waitUntilRenderFlush();
    stdin.write("很多");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(
      () => (lastFrame() ?? "").includes(t("settings.notANumber")),
      "「请填写一个数」那一句上屏",
    );
    expect(written).toEqual([]);
    unmount();
  });

  it("文本（没有 values 的那几行）：把那一串字交上去", async () => {
    const { stdin, written, lastFrame, unmount } = mount({
      settings: [settingRows({ defaultModel: null }).find((row) => row.key === "defaultModel")!],
    });
    await waitUntilRenderFlush();
    expect(lastFrame() ?? "").toContain(t("settings.unset"));
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    stdin.write("m-1");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => written.length > 0, "写那一格落地");
    expect(written[0]).toEqual({ key: "defaultModel", value: "m-1" });
    unmount();
  });

  it("宿主拒了：那一句原话留在屏上，不换屏、也不假装写成了", async () => {
    const { stdin, lastFrame, unmount } = mount({
      settings: [settingRows().find((row) => row.key === "autoTitle")!],
      onSet: async () => "设置「autoTitle」收不下：它只能收 true 或 false",
    });
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => (lastFrame() ?? "").includes("只能收 true 或 false"), "宿主那一句原话上屏");
    unmount();
  });

  it("Esc 退出去：交回给外面那一层（这一屏自己不猜退到哪儿）", async () => {
    const { stdin, onBack, unmount } = mount();
    await waitUntilRenderFlush();
    stdin.write(ESC);
    await until(() => onBack.mock.calls.length > 0, "Esc 交回给外面");
    unmount();
  });
});

describe("choices：那一行有候选清单时画成一列", () => {
  const models: SelectItem<string>[] = [
    { label: "DeepSeek-V4-Flash", value: "deepseek-v4-flash" },
    { label: "GPT-6.1 Sol", value: "gpt-6.1-sol" },
  ];

  const pickRow = (over: Partial<SettingRowWithLayer> = {}): SettingRowWithLayer => ({
    key: "acmePick",
    type: "string",
    choices: "models",
    default: null,
    label: "挑一台（用例里编的那一格）",
    value: null,
    layer: "default",
    ...over,
  });

  it("有 choices：进去那一屏就是一列候选（名字 + id），不是打字框", async () => {
    const { stdin, lastFrame, unmount } = mount({
      settings: [pickRow()],
      choiceLists: { models },
    });
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => (lastFrame() ?? "").includes("DeepSeek-V4-Flash"), "那一列候选画出来了");
    const frame = lastFrame() ?? "";
    expect(frame).toContain("GPT-6.1 Sol");
    expect(frame).toContain(t("settings.reset"));
    unmount();
  });

  it("挑一个：交的是那一项的 id，不是它的名字", async () => {
    const { stdin, written, lastFrame, unmount } = mount({
      settings: [pickRow()],
      choiceLists: { models },
    });
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => (lastFrame() ?? "").includes("DeepSeek-V4-Flash"), "那一列候选画出来了");
    stdin.write(DOWN);
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => written.length > 0, "写那一格落地");
    expect(written[0]).toEqual({ key: "acmePick", value: "gpt-6.1-sol" });
    unmount();
  });

  it("那一格这回指的是另一张清单（agents）：就换那一张的候选 —— 与键名无关", async () => {
    const { stdin, lastFrame, unmount } = mount({
      settings: [pickRow({ choices: "agents" })],
      choiceLists: {
        agents: [{ label: "默认助手定义", value: "default" }],
        models,
      },
    });
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => (lastFrame() ?? "").includes("默认助手定义"), "那一列问的是 agents 那一张");
    expect(lastFrame() ?? "").not.toContain("DeepSeek-V4-Flash");
    unmount();
  });

  it("没给那一张清单（宿主那条读不回来）：一列空着，不糊一份候选上去", async () => {
    const { stdin, lastFrame, unmount } = mount({
      settings: [pickRow()],
      choiceLists: { agents: [] },
    });
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(
      () => (lastFrame() ?? "").includes(t("settings.reset")),
      "那一列还开着（只有恢复默认）",
    );
    const frame = lastFrame() ?? "";
    expect(frame).not.toContain("DeepSeek-V4-Flash");
    unmount();
  });
});

describe("设置那一屏：只有 workspace 的行带那句「来自项目那一份」", () => {
  const rowAt = (
    layer: SettingRowWithLayer["layer"],
    key: string,
    label: string,
  ): SettingRowWithLayer => ({
    key,
    type: "string",
    values: ["low", "high"],
    default: "low",
    label,
    value: "low",
    layer,
  });

  it("混在一张表里：那一句只跟着 workspace 那一行，摆在值右边", async () => {
    const { lastFrame, unmount } = mount({
      settings: [rowAt("workspace", "acmeA", "甲格"), rowAt("user", "acmeB", "乙格")],
    });
    await waitUntilRenderFlush();
    const lines = (lastFrame() ?? "").split("\n");
    const a = lines.find((line) => line.includes("甲格")) ?? "";
    const b = lines.find((line) => line.includes("乙格")) ?? "";
    const note = t("settings.fromWorkspace");
    expect(a).toContain(note);
    expect(a.indexOf("low")).toBeLessThan(a.indexOf(note));
    expect(b).not.toContain(note);
    unmount();
  });

  it("user 与 default 的行都不带那句（常态，不标）", async () => {
    for (const layer of ["user", "default"] as const) {
      const { lastFrame, unmount } = mount({ settings: [rowAt(layer, "acmeA", "甲格")] });
      await waitUntilRenderFlush();
      expect(lastFrame() ?? "").not.toContain(t("settings.fromWorkspace"));
      unmount();
    }
  });
});
