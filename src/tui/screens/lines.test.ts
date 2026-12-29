import { describe, it, expect } from "vitest";
import { clipSpans, contentLines, spanLine } from "./lines.js";
import { displayWidth, graphemes } from "../text.js";

const WIDTH = 40;
const HARD_LIMIT = WIDTH;

const lineWidths = (text: string): number[] =>
  contentLines("content", "k", text, WIDTH).map((line) => displayWidth(line.text));

describe("contentLines 折行宽度（字素簇）", () => {
  const samples: Array<[string, string]> = [
    ["VS16 序列 ✌️", "✌️"],
    ["VS16 序列 ❤️", "❤️"],
    ["ZWJ 家族 👨‍👩‍👧", "👨‍👩‍👧"],
    ["区域指示符 🇨🇳", "🇨🇳"],
    ["单码位宽字符 😀", "😀"],
    ["CJK 汉字", "中"],
    ["ASCII 字母", "a"],
  ];

  for (const [label, unit] of samples) {
    it(`${label} 重复 40 次后，没有一行超过硬上限`, () => {
      const widths = lineWidths(unit.repeat(40));
      expect(widths.length).toBeGreaterThan(0);
      for (const width of widths) expect(width).toBeLessThanOrEqual(HARD_LIMIT);
    });
  }

  it("ZWJ 家族按 2 列算，不再被算成 6 列（不提前折行）", () => {
    expect(contentLines("content", "k", "👨‍👩‍👧".repeat(40), WIDTH)).toHaveLength(2);
  });

  it("VS16 序列按 2 列算，20 个恰好装满一行", () => {
    const rows = contentLines("content", "k", "❤️".repeat(20), WIDTH);
    expect(rows).toHaveLength(1);
    expect(displayWidth(rows[0]!.text)).toBe(HARD_LIMIT);
  });

  it("折行不丢内容（按字素簇还原后与原文一致）", () => {
    const text = "❤️".repeat(30);
    const restored = contentLines("content", "k", text, WIDTH)
      .map((line) => line.text)
      .join("");
    expect(restored).toBe(text);
  });

  it("代码块（不优先按空格断）同样按字素簇计宽", () => {
    const rows = contentLines("content", "k", "```\n" + "❤️".repeat(40) + "\n```", WIDTH);
    for (const row of rows) expect(displayWidth(row.text)).toBeLessThanOrEqual(HARD_LIMIT);
  });
});

describe("clipSpans 裁剪（字素簇）", () => {
  it("截断时不切出孤立的变体选择符，且不超宽", () => {
    const spans = spanLine("k", "tool", [{ text: "❤️".repeat(20) }]).spans!;
    const text = clipSpans(spans, 10)
      .map((span) => span.text)
      .join("");

    const clusters = graphemes(text);
    expect(clusters.some((cluster) => cluster === "\u2764" || cluster === "\uFE0F")).toBe(false);
    expect(displayWidth(text)).toBeLessThanOrEqual(10);
    expect(text.endsWith("…")).toBe(true);
  });
});

describe("contentLines：CRLF 与单独的 CR 也按换行切，且不带进渲染文本", () => {
  it("三行文本（CRLF / LF / CR）切出的行与内容一致，没有 \\r 残留", () => {
    const lf = contentLines("content", "k", "第一行\n第二行\n第三行", 40).map((l) => l.text);
    expect(lf).toEqual(["第一行", "第二行", "第三行"]);
    const crlf = contentLines("content", "k", "第一行\r\n第二行\r\n第三行", 40).map((l) => l.text);
    expect(crlf).toEqual(lf);
    const cr = contentLines("content", "k", "第一行\r第二行\r第三行", 40).map((l) => l.text);
    expect(cr).toEqual(lf);
    for (const row of [...crlf, ...cr]) expect(row).not.toContain("\r");
  });
});

describe("contentLines 裸 JSON 正文", () => {
  it("没有围栏、整段是 JSON 时按 JSON 高亮（键、值带色）", () => {
    const lines = contentLines(
      "user-text",
      "k",
      '{"task":"async_exec","task_id":"async_exec-1"}',
      100,
    );
    expect(lines).toHaveLength(1);
    const spans = lines[0]!.spans ?? [];
    expect(spans.some((span) => span.color !== undefined)).toBe(true);
    expect(spans.map((span) => span.text).join("")).toBe(
      '{"task":"async_exec","task_id":"async_exec-1"}',
    );
  });

  it("普通正文照常按 markdown 走", () => {
    const lines = contentLines("user-text", "k", "这不是 JSON", 100);
    expect(lines.map((line) => line.text).join("")).toContain("这不是 JSON");
  });
});
