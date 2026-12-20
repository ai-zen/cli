import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { render } from "../../test-support/ink.js";
import { DEFAULT_LOCALE, setLocale } from "../../i18n/index.js";
import { displayWidth } from "../text.js";
import { NoticeBar, noticeBarWidth } from "./notice-bar.js";
import { noticeBarContent, noticeTextWidth, type Notice } from "./notice.js";

beforeEach(() => setLocale("zh"));
afterEach(() => setLocale(DEFAULT_LOCALE));

const notice = (text: string, tone: "info" | "error" = "info", seq = 1): Notice => ({
  text,
  tone,
  origin: "app",
  seq,
});

const draw = (notices: Notice[], columns = 80): string => {
  const content = noticeBarContent(notices, columns);
  const { lastFrame, unmount } = render(<NoticeBar lines={content.lines} columns={columns} />);
  const frame = lastFrame() ?? "";
  unmount();
  return frame;
};

describe("NoticeBar（通知栏渲染）", () => {
  it("队列里的每一条都上屏（不是只剩最后一条）", () => {
    const frame = draw([
      notice("配置已更新：模型名", "info", 1),
      notice("配置已更新：默认 Agent", "info", 2),
    ]);
    expect(frame).toContain("配置已更新：模型名");
    expect(frame).toContain("配置已更新：默认 Agent");
  });

  it("同一批摘要合成的一条多行也整体上屏", () => {
    const multi = notice("配置已更新：\n  模型名\n  默认 Agent", "info", 1);
    const frame = draw([multi]);
    expect(frame).toContain("模型名");
    expect(frame).toContain("默认 Agent");
  });

  it("info / error 两种语气都从行首开始，靠颜色区分", () => {
    const frame = draw([notice("已保存", "info", 1), notice("读取出错", "error", 2)]);
    expect(frame).toContain("已保存");
    expect(frame).toContain("读取出错");
    expect(frame).not.toContain("·");
    expect(frame).not.toContain("✖");
  });

  it("空队列不渲染任何内容", () => {
    expect(draw([])).toBe("");
  });
});

describe("NoticeBar（这一栏只说通知，不说键位）", () => {
  it("清通知那几条键不画在栏内（归输入块下面那行键位提示）", () => {
    const frame = draw([notice("配置已更新")]);
    expect(frame).toContain("配置已更新");
    expect(frame).not.toContain("Ctrl+X");
    expect(frame.split("\n")).toHaveLength(1);
  });

  it("没有通知时什么都不画（空栏位上按什么也没有可清的）", () => {
    expect(draw([])).toBe("");
  });
});

describe("NoticeBar（照输入块那副样子：左边色条 + 右边底色块）", () => {
  it("外框与输入块同宽、正文让出色条与块内边距（左起 3 列：色条 1 + 内边距 2）", () => {
    expect(noticeBarWidth(80)).toBe(76);
    const frame = draw([notice("配置已更新：模型名", "info", 1)], 80);
    expect(frame.split("\n")[0]).toBe("   配置已更新：模型名");
  });

  it("折行宽度跟着块内宽走（与输入块里那一列同宽：整屏宽 − 9）", () => {
    expect(noticeTextWidth(80)).toBe(71);
    const text = "长".repeat(200);
    const content = noticeBarContent([notice(text, "info", 1)], 80);
    for (const line of content.lines) expect(displayWidth(line.text)).toBeLessThanOrEqual(71);
  });
});
