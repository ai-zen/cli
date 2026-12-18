import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Box, Text } from "ink";
import { render, waitUntilRenderFlush } from "../../test-support/ink.js";
import { displayWidth } from "../text.js";
import { contrastRatio, readableTextOn, theme, toHex } from "../theme.js";
import { CursorInputRow, type CursorPosition } from "./input-row.js";

/**
 * 从 ink 的渲染结果里读颜色：假 stdout 不是 TTY，chalk 默认降到 0 级（只输出纯文本），颜色码一个都
 * 看不见。这里把 ink 用的那一个 chalk 实例（从 ink 的解析路径找到同一份）临时提到 3 级，跑完恢复。
 *
 * 只在这条用例里提：其它用例的断言都是纯文本片段，带不带 SGR 都按原样对；若全局提了，`.toContain`
 * 会被夹在字中间的色码打断。
 */
const requireFromInk = createRequire(import.meta.resolve("ink"));
const chalkUrl = pathToFileURL(requireFromInk.resolve("chalk")).href;

async function withAnsiColors<T>(run: () => Promise<T> | T): Promise<T> {
  const chalk = (await import(chalkUrl)).default as { level: number };
  const previous = chalk.level;
  chalk.level = 3;
  try {
    return await run();
  } finally {
    chalk.level = previous;
  }
}

interface StyledCell {
  ch: string;
  fg?: string;
  bg?: string;
  dim: boolean;
  inverse: boolean;
}

/** 把一帧按 SGR 拆成带前景 / 背景 / 属性的格子（够读 38;2 / 48;2 与 dim / inverse 这几档） */
function ansiCells(frame: string): StyledCell[] {
  const cells: StyledCell[] = [];
  let fg: string | undefined;
  let bg: string | undefined;
  let dim = false;
  let inverse = false;
  let i = 0;
  while (i < frame.length) {
    const sgr = /^\u001b\[([0-9;]*)m/.exec(frame.slice(i));
    if (sgr) {
      const params = (sgr[1] === "" ? "0" : sgr[1]).split(";").map(Number);
      for (let j = 0; j < params.length; j += 1) {
        const p = params[j]!;
        if (p === 0) {
          fg = undefined;
          bg = undefined;
          dim = false;
          inverse = false;
        } else if (p === 2) {
          dim = true;
        } else if (p === 22) {
          dim = false;
        } else if (p === 7) {
          inverse = true;
        } else if (p === 27) {
          inverse = false;
        } else if (p === 39) {
          fg = undefined;
        } else if (p === 49) {
          bg = undefined;
        } else if (p === 38 || p === 48) {
          const mode = params[j + 1];
          if (mode === 2) {
            const hex = toHex([params[j + 2]!, params[j + 3]!, params[j + 4]!]);
            if (p === 38) fg = hex;
            else bg = hex;
            j += 4;
          } else if (mode === 5) {
            j += 2;
          }
        }
      }
      i += sgr[0].length;
      continue;
    }
    const code = frame.codePointAt(i)!;
    const ch = String.fromCodePoint(code);
    cells.push({ ch, fg, bg, dim, inverse });
    i += ch.length;
  }
  return cells;
}

/**
 * `CursorInputRow` 的职责只有一件事：让渲染器说出光标在哪一列、哪一行。
 *
 * 这些断言的价值在于它们不依赖本仓的宽度模型：期望值取自 Ink 自身的排版结果
 * （`⚡` 算 2 列、` 中文 ` 算 4 列），而不是 `displayWidth`。最后一条用例专门把两者
 * 摆在一起对比 —— 手算会错 1 列，实测不会。
 */

/** 把目标行放在 `filler` 行内容之后，模拟真实帧里的位置 */
function renderRow(input: {
  before: string;
  at: string;
  after: string;
  filler?: number;
  width?: number;
  tone?: string;
  dim?: boolean;
  rowWidth?: number;
}) {
  const measured: CursorPosition[] = [];
  const frame = render(
    <Box flexDirection="column" width={input.width ?? 40}>
      {Array.from({ length: input.filler ?? 0 }, (_, i) => (
        <Text key={i}>{`L${i}`}</Text>
      ))}
      <Box paddingX={1}>
        <CursorInputRow
          tone={input.tone}
          dim={input.dim}
          width={input.rowWidth}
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

  it("超宽内容不会把行顶成两行（溢出让可截断的邻段吸收）", async () => {
    const { measured, frame } = renderRow({ before: "x".repeat(60), at: "c", after: "zzz" });
    await waitUntilRenderFlush();
    const lines = (frame.lastFrame() ?? "").split("\n");
    expect(lines).toHaveLength(1);
    // 光标被钳在可用区边缘，而不是溢出到屏幕外
    expect(measured.at(-1)?.x).toBeLessThanOrEqual(38);
    expect(measured.at(-1)?.x).toBeGreaterThan(30);
    frame.unmount();
  });

  it("⚡ 这类宽符号按 Ink 的排版算（⚡ 占 2 列）", async () => {
    // "ab⚡cd"：⚡ 在 Unicode 里是 East Asian Wide，Ink（string-width）按 2 列排
    const { measured, frame } = renderRow({ before: "ab⚡cd", at: "e", after: "" });
    await waitUntilRenderFlush();
    // 左侧 padding 1 + 「ab⚡cd」（⚡ 按 2 列）= 7
    expect(measured.at(-1)?.x).toBe(7);
    frame.unmount();
  });

  it("超宽内容按显示宽裁掉、整簇裁切，结果里不出现省略号", async () => {
    const { measured, frame } = renderRow({
      before: "中⚡".repeat(25),
      at: "文",
      after: "⚡文".repeat(25),
    });
    await waitUntilRenderFlush();
    const text = frame.lastFrame() ?? "";
    expect(text).not.toContain("…");
    expect(text.split("\n")).toHaveLength(1);
    // 左侧 1 列 padding + 最多 38 列内容
    expect(displayWidth(text.trimEnd())).toBeLessThanOrEqual(39);
    expect(measured.at(-1)?.x).toBeLessThanOrEqual(38);
    expect(measured.at(-1)?.x).toBeGreaterThan(0);
    frame.unmount();
  });

  it("光标落在行尾（at 是空格）时仍钳在可用区里，且不补省略号", async () => {
    const { measured, frame } = renderRow({ before: "中".repeat(30), at: " ", after: "" });
    await waitUntilRenderFlush();
    const text = frame.lastFrame() ?? "";
    expect(text).not.toContain("…");
    expect(text.split("\n")).toHaveLength(1);
    expect(measured.at(-1)?.x).toBeLessThanOrEqual(38);
    expect(measured.at(-1)?.x).toBeGreaterThan(30);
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
    // 内容不变的重渲染：坐标相同 → 不再上报
    frame.rerender(view("ab"));
    await waitUntilRenderFlush();
    expect(measured).toHaveLength(1);
    // 内容变化 → 重新上报
    frame.rerender(view("abcd"));
    await waitUntilRenderFlush();
    expect(measured.length).toBe(2);
    frame.unmount();
  });
});
