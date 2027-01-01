import { beforeEach, describe, it, expect } from "vitest";
import { Box, Text } from "ink";
import { render, waitUntilRenderFlush } from "../../test-support/ink.js";
import { ansiCells, withAnsiColors } from "../../test-support/ansi.js";
import { displayWidth } from "../text.js";
import { contrastRatio, readableTextOn, resetTheme, theme } from "../../theme.js";
import { CursorAnchor, CursorInputRow, type CursorPosition } from "./input-row.js";

function renderRow(input: {
  before: string;
  at: string;
  after: string;
  filler?: number;
  tone?: string;
  dim?: boolean;
}) {
  const measured: CursorPosition[] = [];
  const frame = render(
    <Box flexDirection="column" width={40}>
      {Array.from({ length: input.filler ?? 0 }, (_, i) => (
        <Text key={i}>{`L${i}`}</Text>
      ))}
      <Box paddingX={1}>
        <CursorInputRow
          tone={input.tone}
          dim={input.dim}
          before={input.before}
          at={input.at}
          after={input.after}
          onMeasure={(position) => measured.push(position)}
        />
      </Box>
    </Box>,
  );
  return { measured, frame };
}

beforeEach(() => resetTheme());

describe("CursorInputRow（渲染器实测的光标坐标）", () => {
  it("x = 左侧 padding(1) + 光标前文本宽度（输入行不再有提示符）", async () => {
    const { measured, frame } = renderRow({ before: "abc", at: "d", after: "ef" });
    await waitUntilRenderFlush();
    expect(measured.at(-1)).toEqual({ x: 4, y: 0 });
    expect(frame.lastFrame()).toContain("abcdef");
    frame.unmount();
  });

  it("宽字符按渲染器的 2 列计（中文 → 4 列）", async () => {
    const { measured, frame } = renderRow({ before: "中文", at: "a", after: "b" });
    await waitUntilRenderFlush();
    expect(measured.at(-1)).toEqual({ x: 5, y: 0 });
    frame.unmount();
  });

  it("y 跟随所在行的位置（前面 3 行 → y=3）", async () => {
    const { measured, frame } = renderRow({ before: "ab", at: "c", after: "", filler: 3 });
    await waitUntilRenderFlush();
    expect(measured.at(-1)?.y).toBe(3);
    frame.unmount();
  });

  it("整行就是一个 Text：光标格夹在前后文本中间，一格不多一格不少", async () => {
    const text = await withAnsiColors(async () => {
      const { frame } = renderRow({ before: "ab", at: "c", after: "de", tone: theme.brand[0] });
      await waitUntilRenderFlush();
      const rendered = frame.lastFrame() ?? "";
      frame.unmount();
      return rendered;
    });
    const cells = ansiCells(text).filter((cell) => cell.ch !== "\n" && cell.ch !== "");
    const rowText = cells
      .map((cell) => cell.ch)
      .join("")
      .trimEnd();
    expect(rowText).toBe(" abcde");
    expect(displayWidth(rowText)).toBe(6);
  });

  it("⚡ 这类宽符号按 Ink 的排版算（⚡ 占 2 列）", async () => {
    const { measured, frame } = renderRow({ before: "ab⚡cd", at: "e", after: "" });
    await waitUntilRenderFlush();
    expect(measured.at(-1)?.x).toBe(7);
    frame.unmount();
  });

  it("光标那一格用背景色画（不再反显），前景色按底色挑够对比度，dim 开着也不塌", async () => {
    for (const tone of [theme.brand[0], theme.running, theme.warn]) {
      for (const dim of [false, true]) {
        const text = await withAnsiColors(async () => {
          const { frame } = renderRow({ before: "ab", at: "c", after: "de", tone, dim });
          await waitUntilRenderFlush();
          const rendered = frame.lastFrame() ?? "";
          frame.unmount();
          return rendered;
        });
        expect(text, `tone ${tone} dim ${dim}`).not.toContain("\u001b[7m");
        const cells = ansiCells(text);
        const cursor = cells.find((cell) => cell.ch === "c");
        expect(cursor, `tone ${tone} dim ${dim}`).toBeDefined();
        expect(cursor?.bg, `tone ${tone} dim ${dim}`).toBe(tone);
        expect(cursor?.fg, `tone ${tone} dim ${dim}`).toBe(readableTextOn(tone));
        expect(cursor?.inverse).toBe(false);
        expect(cursor?.dim).toBe(false);
        expect(contrastRatio(cursor!.fg!, tone)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("行尾光标（at 是空格）也落成底色格，不会被输出末尾的 trim 吃掉", async () => {
    const text = await withAnsiColors(async () => {
      const { frame } = renderRow({ before: "ab", at: " ", after: "", tone: theme.brand[0] });
      await waitUntilRenderFlush();
      const rendered = frame.lastFrame() ?? "";
      frame.unmount();
      return rendered;
    });
    const cursor = ansiCells(text).find((cell) => cell.bg === theme.brand[0]);
    expect(cursor?.ch).toBe(" ");
  });

  it("位置没变化时不会重复上报（避免「测量→重渲染→再测量」打转）", async () => {
    const measured: CursorPosition[] = [];
    const view = (text: string) => (
      <Box flexDirection="column" width={40}>
        <Box paddingX={1}>
          <CursorInputRow
            before={text}
            at="c"
            after=""
            onMeasure={(position) => measured.push(position)}
          />
        </Box>
      </Box>
    );
    const frame = render(view("ab"));
    await waitUntilRenderFlush();
    const countAfterFirst = measured.length;
    expect(countAfterFirst).toBe(1);
    frame.rerender(view("ab"));
    await waitUntilRenderFlush();
    expect(measured).toHaveLength(1);
    frame.rerender(view("abcd"));
    await waitUntilRenderFlush();
    expect(measured.length).toBe(2);
    frame.unmount();
  });
});

describe("CursorAnchor（空草稿占位符那一行的光标坐标）", () => {
  it("x = 容器左侧 padding，y = 占位符那一行：空输入框也能给输入法一个锚点", async () => {
    const measured: CursorPosition[] = [];
    const frame = render(
      <Box flexDirection="column" width={40}>
        <Text>L0</Text>
        <Box paddingX={1}>
          <CursorAnchor onMeasure={(position) => measured.push(position)}>
            <Text>占位文字</Text>
          </CursorAnchor>
        </Box>
      </Box>,
    );
    await waitUntilRenderFlush();
    expect(measured.at(-1)).toEqual({ x: 1, y: 1 });
    frame.unmount();
  });
});
