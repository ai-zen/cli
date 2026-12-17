// 通知栏渲染：断言「多条通知真的都画出来了」。
//
// 为什么单独成文件：内联在 `Chat` 的 JSX 里时没法单独渲染（`Chat` 依赖整条会话链路：
// 读配置 / 建 Agent / 连 MCP）。而「只显示最后一条」这个 bug 恰恰就出在这一层之上
// （单槽 state），所以渲染映射必须可测。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { render } from "ink-testing-library";
import { DEFAULT_LOCALE, setLocale } from "../../i18n/index.js";
import { theme } from "../theme.js";
import { displayWidth } from "../text.js";
import { NoticeBar, noticeBarWidth, noticeToneBar } from "./notice-bar.js";
import { noticeBarContent, noticeTextWidth, type Notice } from "./notice.js";

// 钉住语言：断的那一行是给人看的那句话，而这句话的长短是文案事实。`noticeBarContent(notices, 80)`
// 按 80 列算出来的提示，中文那一句 71 列、英文那一句 102 列，而 `render(<NoticeBar/>)` 落在
// `ink-testing-library` 的 100 列 stdout 上（栏位左右各 1 列 padding，可用 98）—— 英文那一句会被
// Ink 截成 `Ctrl+X clears this session'…`，`expect(frame).toContain(content.hint!)` 于是必红。
// 也不能跟着前一个文件的语言走：本仓全部文件共享一个模块图（`vitest.config.ts` 的 `isolate: false`）。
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
  const { lastFrame, unmount } = render(
    <NoticeBar lines={content.lines} hint={content.hint} columns={columns} />,
  );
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
    // 不加 `· ` / `✖ ` 前缀：文本与分隔线、输入行左对齐（语气差异由着色的 tone 表达）
    expect(frame).not.toContain("·");
    expect(frame).not.toContain("✖");
  });

  it("空队列不渲染任何内容", () => {
    expect(draw([])).toBe("");
  });
});

describe("NoticeBar（全部清空的入口）", () => {
  it("有通知时「全部清空」的提示跟着栏位一起上屏", () => {
    const content = noticeBarContent([notice("配置已更新")], 80);
    const frame = draw([notice("配置已更新")]);
    expect(frame).toContain("配置已更新");
    // 提示文字就是栏位那一行（键位在 common-keys 的 handleClearNoticesKey）
    expect(content.hint).not.toBeNull();
    expect(frame).toContain(content.hint!);
  });

  it("没有通知时既不画正文，也不画入口（空栏位上按什么也没有可清的）", () => {
    expect(draw([])).toBe("");
  });
});

describe("NoticeBar（照输入块那副样子：左边色条 + 右边底色块）", () => {
  it("三种档位三种颜色，彼此分得开（info / warn / error 各有各的指示）", () => {
    const bars = [noticeToneBar("info"), noticeToneBar("warn"), noticeToneBar("error")];
    expect(new Set(bars).size).toBe(3);
    expect(noticeToneBar("warn")).toBe(theme.warn);
    expect(noticeToneBar("error")).toBe(theme.error);
  });

  it("外框与输入块同宽、正文让出色条与块内边距（左起 3 列：色条 1 + 内边距 2）", () => {
    expect(noticeBarWidth(80)).toBe(76);
    const frame = draw([notice("配置已更新：模型名", "info", 1)], 80);
    // 整屏两侧那 2 列留白在 `Chat` 那一层给，这里只画块本身
    expect(frame.split("\n")[0]).toBe("   配置已更新：模型名");
  });

  it("折行宽度跟着块内宽走（与输入块里那一列同宽：整屏宽 − 9）", () => {
    expect(noticeTextWidth(80)).toBe(71);
    const text = "长".repeat(200);
    const content = noticeBarContent([notice(text, "info", 1)], 80);
    for (const line of content.lines) expect(displayWidth(line.text)).toBeLessThanOrEqual(71);
  });
});
