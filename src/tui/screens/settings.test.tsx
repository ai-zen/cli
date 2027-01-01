import { render, waitUntilRenderFlush } from "../../test-support/ink.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingRowWithLayer } from "@ai-zen/agents-sdk";

import { DEFAULT_LOCALE, setLocale, t } from "../../i18n/index.js";
import { SettingsScreen } from "./settings.js";
import type { SettingChoiceLists } from "../list.js";
import { until } from "../../test-support/clock.js";
import { settingRows } from "../../test-support/settings.js";

beforeEach(() => setLocale("zh"));
afterEach(() => setLocale(DEFAULT_LOCALE));

const SIZE = { columns: 100, rows: 40 };
const DOWN = "\u001B[B";
const ENTER = "\r";
const ESC = "\u001B";

function mount(
  options: {
    settings?: readonly SettingRowWithLayer[];
    choiceLists?: SettingChoiceLists;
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

describe("设置那一屏：一格一行只摆短名与值，说明进二级屏才显示", () => {
  it("十一格短名都在；列表里一句说明都不印", async () => {
    const { lastFrame, unmount } = mount();
    await waitUntilRenderFlush();
    const frame = lastFrame() ?? "";
    const rows = settingRows();
    for (const row of rows) {
      expect(frame).toContain(row.title!);
      expect(frame).not.toContain(row.label);
    }
    unmount();
  });

  it("聚焦挪到下一格：列表照旧不印说明", async () => {
    const { stdin, lastFrame, unmount } = mount();
    await waitUntilRenderFlush();
    const rows = settingRows();
    stdin.write(DOWN);
    await waitUntilRenderFlush();
    const frame = lastFrame() ?? "";
    expect(frame).not.toContain(rows[0]!.label);
    expect(frame).not.toContain(rows[1]!.label);
    unmount();
  });

  it("按回车进二级屏：那一格的说明在二级屏上", async () => {
    const { stdin, lastFrame, unmount } = mount({ settings: [row("auto_title")] });
    await waitUntilRenderFlush();
    expect(lastFrame() ?? "").not.toContain("新会话首次回复后是否自动生成会话名称");
    stdin.write(ENTER);
    await until(
      () => (lastFrame() ?? "").includes("新会话首次回复后是否自动生成会话名称"),
      "二级屏上显示那一格的说明",
    );
    unmount();
  });

  it("短名同一行摆着现在的值，列表不再另起一行", async () => {
    const { lastFrame, unmount } = mount({ settings: [row("auto_title")] });
    await waitUntilRenderFlush();
    const frame = lastFrame() ?? "";
    const lines = frame.split("\n");
    const at = lines.findIndex((line) => line.includes("自动命名"));
    expect(lines[at]).toContain(t("settings.on"));
    expect(frame).not.toContain("新会话首次回复后是否自动生成会话名称");
    unmount();
  });

  it("加一格设置（宿主多一行）：客户端不改一行就看得见它", async () => {
    const extra: SettingRowWithLayer = {
      key: "acmeKnob",
      type: "string",
      values: ["low", "high"],
      default: "low",
      title: "例子开关",
      label: "某个新加的那一格（用例里编的）",
      value: "low",
      layer: "default",
    };
    const { lastFrame, unmount } = mount({ settings: [...settingRows(), extra] });
    await waitUntilRenderFlush();
    const frame = lastFrame() ?? "";
    expect(frame).toContain("例子开关");
    expect(frame).not.toContain("某个新加的那一格（用例里编的）");
    expect(frame).toContain("low");
    unmount();
  });

  it("旧宿主没给短名：那一句就当行首摆着", async () => {
    const legacy: SettingRowWithLayer = {
      key: "acmeOld",
      type: "boolean",
      default: false,
      label: "旧宿主只有这一句",
      value: true,
      layer: "default",
    };
    const { lastFrame, unmount } = mount({ settings: [legacy] });
    await waitUntilRenderFlush();
    expect(lastFrame() ?? "").toContain("旧宿主只有这一句");
    unmount();
  });

  it("开关：回车先进二级屏（说明在上），挑「关」才写", async () => {
    const { stdin, written, lastFrame, unmount } = mount({ settings: [row("auto_title")] });
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(
      () => (lastFrame() ?? "").includes("新会话首次回复后是否自动生成会话名称"),
      "二级屏带说明",
    );
    expect(written).toEqual([]);
    const frame = lastFrame() ?? "";
    expect(frame).toContain(t("settings.on"));
    expect(frame).toContain(t("settings.off"));
    expect(frame).toContain(t("settings.reset"));
    stdin.write(DOWN);
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => written.length > 0, "写那一格落地");
    expect(written[0]).toEqual({ key: "auto_title", value: false });
    unmount();
  });

  it("一列里挑一个：候选就是那一行的 values，末尾还有「恢复默认」", async () => {
    const { stdin, written, lastFrame, unmount } = mount({
      settings: [row("aborted_strategy")],
    });
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => (lastFrame() ?? "").includes("drop"), "那一列画出来了");
    stdin.write(DOWN);
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => written.length > 0, "写那一格落地");
    expect(written[0]).toEqual({ key: "aborted_strategy", value: "drop" });
    unmount();
  });

  it("「恢复默认」送 null（那一格从文件里删掉），不是写一个默认值", async () => {
    const { stdin, written, lastFrame, unmount } = mount({
      settings: [row("language", { language: "zh" })],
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
    const { stdin, written, unmount } = mount({ settings: [row("max_tool_output")] });
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    stdin.write("\u0015");
    await waitUntilRenderFlush();
    stdin.write("4096");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => written.length > 0, "写那一格落地");
    expect(written[0]).toEqual({ key: "max_tool_output", value: 4096 });
    unmount();
  });

  it("数：填的不是数就不发（那一句在屏上），一个往返都不发", async () => {
    const { stdin, written, lastFrame, unmount } = mount({ settings: [row("max_tool_output")] });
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

  it("文本（既没有 values 也没有 choices 的那几行）：把那一串字交上去", async () => {
    const textRow: SettingRowWithLayer = {
      key: "acmeText",
      type: "string",
      default: null,
      title: "文本格",
      label: "某个纯文本格（用例里编的）",
      value: null,
      layer: "default",
    };
    const { stdin, written, lastFrame, unmount } = mount({ settings: [textRow] });
    await waitUntilRenderFlush();
    expect(lastFrame() ?? "").toContain(t("settings.unset"));
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    stdin.write("m-1");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => written.length > 0, "写那一格落地");
    expect(written[0]).toEqual({ key: "acmeText", value: "m-1" });
    unmount();
  });

  it("宿主拒了：那一句原话留在屏上，不换屏、也不假装写成了", async () => {
    const { stdin, lastFrame, unmount } = mount({
      settings: [row("auto_title")],
      onSet: async () => "设置「auto_title」收不下：它只能收 true 或 false",
    });
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(
      () => (lastFrame() ?? "").includes("新会话首次回复后是否自动生成会话名称"),
      "二级屏带说明",
    );
    stdin.write(DOWN);
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => (lastFrame() ?? "").includes("只能收 true 或 false"), "宿主那一句原话上屏");
    expect(lastFrame() ?? "").toContain("新会话首次回复后是否自动生成会话名称");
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

function row(key: string, overrides: Record<string, unknown> = {}): SettingRowWithLayer {
  return settingRows(overrides).find((one) => one.key === key)!;
}

describe("choices：先选分组再选候选", () => {
  const deepseekModels = [
    { label: "DeepSeek-V4-Flash", value: "deepseek-v4-flash" },
    { label: "DeepSeek-V4-Pro", value: "deepseek-v4-pro" },
  ];
  const openaiModels = [{ label: "GPT-6.1 Sol", value: "gpt-6.1-sol" }];
  const modelGroups: SettingChoiceLists = {
    models: [
      { label: "DeepSeek", items: deepseekModels },
      { label: "OpenAI", items: openaiModels },
    ],
  };

  it("模型：进去先问分组（端点），分组行带候选数；还没到模型那一列", async () => {
    const { stdin, lastFrame, unmount } = mount({
      settings: [row("default_model")],
      choiceLists: modelGroups,
    });
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => (lastFrame() ?? "").includes("DeepSeek"), "分组那一列画出来了");
    const frame = lastFrame() ?? "";
    expect(frame).toContain("OpenAI");
    expect(frame).toContain(t("settings.groupCount", { n: 2 }));
    expect(frame).toContain(t("settings.groupCount", { n: 1 }));
    expect(frame).not.toContain("DeepSeek-V4-Flash");
    unmount();
  });

  it("挑完分组：模型那一屏只列该分组下的模型，标题带上分组名", async () => {
    const { stdin, lastFrame, unmount } = mount({
      settings: [row("default_model")],
      choiceLists: modelGroups,
    });
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => (lastFrame() ?? "").includes("DeepSeek"), "分组那一列画出来了");
    stdin.write(DOWN);
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => (lastFrame() ?? "").includes("GPT-6.1 Sol"), "OpenAI 那一组画出来了");
    const frame = lastFrame() ?? "";
    expect(frame).toContain("默认模型 · OpenAI");
    expect(frame).not.toContain("DeepSeek-V4-Flash");
    expect(frame).toContain(t("settings.reset"));
    unmount();
  });

  it("挑中模型：交的是那一项的 id", async () => {
    const { stdin, lastFrame, written, unmount } = mount({
      settings: [row("default_model")],
      choiceLists: modelGroups,
    });
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => (lastFrame() ?? "").includes("DeepSeek"), "分组那一列画出来了");
    stdin.write(DOWN);
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => (lastFrame() ?? "").includes("GPT-6.1 Sol"), "OpenAI 那一组画出来了");
    stdin.write(ENTER);
    await until(() => written.length > 0, "写那一格落地");
    expect(written[0]).toEqual({ key: "default_model", value: "gpt-6.1-sol" });
    unmount();
  });

  it("从模型那一屏往回退：回到刚才那一列分组，不是一步跳回总表", async () => {
    const { stdin, lastFrame, unmount } = mount({
      settings: [row("default_model")],
      choiceLists: modelGroups,
    });
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => (lastFrame() ?? "").includes("DeepSeek"), "分组那一列画出来了");
    stdin.write(ENTER);
    await until(() => (lastFrame() ?? "").includes("DeepSeek-V4-Flash"), "DeepSeek 那一组画出来了");
    stdin.write(ESC);
    await until(
      () => (lastFrame() ?? "").includes(t("settings.groupCount", { n: 2 })),
      "退回到分组那一列",
    );
    expect(lastFrame() ?? "").not.toContain("DeepSeek-V4-Flash");
    unmount();
  });

  it("图片模型同样先分组再挑（choices 决定用哪张清单）", async () => {
    const { stdin, lastFrame, written, unmount } = mount({
      settings: [row("default_image_model")],
      choiceLists: {
        image_models: [
          { label: "BigModelCN", items: [{ label: "CogView-4", value: "cogview-4" }] },
          { label: "OpenAI", items: [{ label: "gpt-image-2", value: "gpt-image-2" }] },
        ],
      },
    });
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => (lastFrame() ?? "").includes("OpenAI"), "分组那一列画出来了");
    expect(lastFrame() ?? "").not.toContain("CogView-4");
    stdin.write(DOWN);
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => (lastFrame() ?? "").includes("gpt-image-2"), "OpenAI 那一组画出来了");
    stdin.write(ENTER);
    await until(() => written.length > 0, "写那一格落地");
    expect(written[0]).toEqual({ key: "default_image_model", value: "gpt-image-2" });
    unmount();
  });

  it("只有一组（助手定义那张清单）：不问分组，直接列候选", async () => {
    const { stdin, lastFrame, unmount } = mount({
      settings: [row("default_agent")],
      choiceLists: {
        agents: [{ items: [{ label: "默认助手定义", value: "default" }] }],
      },
    });
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => (lastFrame() ?? "").includes("默认助手定义"), "那一列候选直接画出来了");
    expect(lastFrame() ?? "").toContain(t("settings.reset"));
    unmount();
  });

  it("没给那一张清单（宿主那条读不回来）：一列空着，不糊一份候选上去", async () => {
    const { stdin, lastFrame, unmount } = mount({
      settings: [row("default_model")],
      choiceLists: { agents: [{ items: [] }] },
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
    title: label,
    label,
    value: "low",
    layer,
  });

  it("混在一张表里：那一句只跟着 workspace 那一行的值同排，不单独占一行", async () => {
    const { lastFrame, unmount } = mount({
      settings: [rowAt("workspace", "acmeA", "甲格"), rowAt("user", "acmeB", "乙格")],
    });
    await waitUntilRenderFlush();
    const lines = (lastFrame() ?? "").split("\n");
    const at = lines.findIndex((line) => line.includes("甲格"));
    const a = lines[at] ?? "";
    const b = lines.find((line) => line.includes("乙格")) ?? "";
    const note = t("settings.fromWorkspace");
    expect(a).toContain("low");
    expect(a).toContain(note);
    expect(b).toContain("low");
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
