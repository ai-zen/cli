import { describe, it, expect } from "vitest";
import {
  clusterWidth,
  displayWidth,
  graphemes,
  layoutInput,
  wrapHintLine,
  wrapText,
  clipWidth,
  clipCells,
  clipCellsStart,
} from "./text.js";

describe("graphemes：按用户感知的「一个字符」切分", () => {
  it("VS16 序列是一个簇（✌️ / ❤️ / ⚠️）", () => {
    expect(graphemes("✌️")).toEqual(["✌️"]);
    expect(graphemes("❤️")).toEqual(["❤️"]);
    expect(graphemes("⚠️")).toEqual(["⚠️"]);
  });

  it("ZWJ 序列是一个簇（👨‍👩‍👧 / 🏳️‍🌈）", () => {
    expect(graphemes("👨‍👩‍👧")).toHaveLength(1);
    expect(graphemes("🏳️‍🌈")).toHaveLength(1);
  });

  it("国旗（一对区域指示符）是一个簇", () => {
    expect(graphemes("🇨🇳")).toEqual(["🇨🇳"]);
  });

  it("字符 + 肤色修饰符 / keycap 是一个簇", () => {
    expect(graphemes("👍🏽")).toHaveLength(1);
    expect(graphemes("1️⃣")).toHaveLength(1);
  });

  it("普通文本逐字切分，CJK / ASCII 都对", () => {
    expect(graphemes("中文ab")).toEqual(["中", "文", "a", "b"]);
    expect(graphemes("")).toEqual([]);
  });

  it("换行符自成一簇（layoutInput 靠它判断行边界）", () => {
    expect(graphemes("a\nb")).toEqual(["a", "\n", "b"]);
  });

  it("CRLF 是一个簇（不是两个）", () => {
    expect(graphemes("a\r\nb")).toEqual(["a", "\r\n", "b"]);
  });

  it("组合附加符跟着基字走（拉丁 / 天城文 / 阿拉伯文）", () => {
    expect(graphemes("a\u0301")).toEqual(["a\u0301"]);
    expect(graphemes("नमस्ते")).toEqual(["न", "म", "स्ते"]);
    expect(graphemes("مَرْحَبًا")).toEqual(["مَ", "رْ", "حَ", "بً", "ا"]);
  });

  it("韩文组合字母合成一簇", () => {
    expect(graphemes("\u1100\u1161\u11A8")).toHaveLength(1);
  });

  it("ZWNJ / ZWJ 不断开字素簇", () => {
    expect(graphemes("a\u200Cb")).toEqual(["a\u200C", "b"]);
    expect(graphemes("क्‍ष")).toEqual(["क्‍ष"]);
  });

  it("tag 序列（旗帜细分）不按码位切散", () => {
    expect(graphemes("🏴󠁧󠁢󠁥󠁮󠁧󠁿‌")).toHaveLength(1);
  });

  it("astral 平面汉字（扩展 B）是一个簇", () => {
    expect(graphemes("𠮷𪚥")).toEqual(["𠮷", "𪚥"]);
  });
});

describe("displayWidth / clusterWidth：直接使用 Ink 同款 string-width", () => {
  it("整串宽度 == 逐簇宽度之和（两条路径不能脆裂）", () => {
    const samples = ["⚡", "✅", "✨", "⭐", "✌️", "👨‍👩‍👧", "🇨🇳", "1️⃣", "中文ab", "→…─①", "👍🏽", "🏳️‍🌈"];
    for (const sample of samples) {
      const sum = graphemes(sample).reduce((acc, cluster) => acc + clusterWidth(cluster), 0);
      expect(displayWidth(sample)).toBe(sum);
    }
  });

  it("emoji 序列整体 2 列（不是成员累加）", () => {
    expect(clusterWidth("👨‍👩‍👧")).toBe(2);
    expect(displayWidth("👨‍👩‍👧")).toBe(2);
    expect(displayWidth("🏳️‍🌈")).toBe(2);
    expect(displayWidth("🇨🇳")).toBe(2);
    expect(displayWidth("1️⃣")).toBe(2);
    expect(displayWidth("✌️")).toBe(2);
  });

  it("不带 VS16 的同一个字符按窄字符算（✌ ≠ ✌️）", () => {
    expect(displayWidth("✌")).toBe(1);
    expect(displayWidth("⚠")).toBe(1);
  });

  it("East Asian Wide 符号按 2 列（⚡ ✅ ✨ ⭐ 🀄）", () => {
    expect(displayWidth("⚡")).toBe(2);
    expect(displayWidth("✅")).toBe(2);
    expect(displayWidth("✨")).toBe(2);
    expect(displayWidth("⭐")).toBe(2);
    expect(displayWidth("🀄")).toBe(2);
  });

  it("窄符号仍按 1 列（→ … ─ ① ⚠）", () => {
    expect(displayWidth("→")).toBe(1);
    expect(displayWidth("…")).toBe(1);
    expect(displayWidth("─")).toBe(1);
    expect(displayWidth("①")).toBe(1);
  });

  it("组合附加符号不占列", () => {
    expect(displayWidth("a\u0301")).toBe(1);
  });
});

describe("layoutInput：光标按字素簇定位", () => {
  it("✌️✌️ 只有 3 个光标位置，不会停在簇中间", () => {
    const text = "✌️✌️";
    expect(graphemes(text)).toHaveLength(2);
    for (let cursor = 0; cursor <= 2; cursor += 1) {
      const layout = layoutInput(text, cursor, 38);
      const rowChars = graphemes(layout.lines[layout.cursorRow] ?? "");
      const at = rowChars[layout.cursorCol];
      expect(at === undefined || at === "✌️").toBe(true);
    }
  });

  it("折行按簇宽度：一行正好放下两个 ✌️（各 2 列）", () => {
    expect(layoutInput("✌️✌️", 0, 4).lines).toEqual(["✌️✌️"]);
    expect(layoutInput("✌️✌️", 0, 3).lines).toEqual(["✌️", "✌️"]);
  });

  it("CJK 仍按 2 列折行", () => {
    expect(layoutInput("中文中文", 0, 4).lines).toEqual(["中文", "中文"]);
  });

  it("CRLF 与单独的 CR 都算换行（字素簇会把 \\r\\n 合成一个簇）", () => {
    expect(layoutInput("第一行\r\n第二行", 4, 40)).toMatchObject({
      lines: ["第一行", "第二行"],
      cursorRow: 1,
      cursorCol: 0,
    });
    expect(layoutInput("第一行\r第二行", 4, 40).lines).toEqual(["第一行", "第二行"]);
    expect(wrapText("第一行\r\n第二行", 40)).toEqual(["第一行", "第二行"]);
  });

  it("光标跨行映射", () => {
    const layout = layoutInput("✌️✌️", 2, 3);
    expect(layout.cursorRow).toBe(1);
    expect(layout.cursorCol).toBe(1);
  });
});

describe("wrapText / clipWidth：也不会把 emoji 劈成两半", () => {
  it("wrapText 按簇断行", () => {
    expect(wrapText("✌️✌️", 3)).toEqual(["✌️", "✌️"]);
    expect(wrapText("👨‍👩‍👧👨‍👩‍👧", 2)).toEqual(["👨‍👩‍👧", "👨‍👩‍👧"]);
  });

  it("clipWidth 截断时保留完整簇", () => {
    const clipped = clipWidth("✌️✌️✌️", 5);
    expect(clipped.endsWith("…")).toBe(true);
    expect(clipped).not.toMatch(/\uFE0F(?![\uFE0E\uFE0F])$/);
    expect(displayWidth(clipped)).toBeLessThanOrEqual(5);
  });
});

describe("wrapText / displayWidth：纯文本折行（CJK 与换行）", () => {
  it("wrapText 按显示宽度折行且不超宽", () => {
    expect(wrapText("", 10)).toEqual([""]);
    const lines = wrapText("a".repeat(21), 10);
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(displayWidth(line)).toBeLessThanOrEqual(10);
  });

  it("CJK 每个字 2 列；已有的换行原样保留为分行", () => {
    expect(displayWidth("中文")).toBe(4);
    expect(wrapText("中文中文中文", 4)).toEqual(["中文", "中文", "中文"]);
    expect(wrapText("a\nb", 10)).toEqual(["a", "b"]);
  });
});

describe("wrapHintLine：键位提示优先整块换行", () => {
  const HINT = "Enter 发送 · Ctrl+J 换行 · / 命令";

  it("放得下就一行，前缀与提示用分隔符接上", () => {
    expect(wrapHintLine("~/p", HINT, 80)).toEqual([`~/p · ${HINT}`]);
  });

  it("整行放不下、提示自己放得下：提示整体挪到下一行，不拆提示", () => {
    expect(wrapHintLine("~/projects/ai-zen/cli", HINT, 40)).toEqual([
      "~/projects/ai-zen/cli",
      HINT,
    ]);
  });

  it("没有前缀且提示超宽：按「 · 」分段折，单条不拆", () => {
    expect(wrapHintLine(null, HINT, 30)).toEqual(["Enter 发送 · Ctrl+J 换行", "/ 命令"]);
  });

  it("单条自己超宽才按字符折", () => {
    expect(wrapHintLine(null, "abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
  });
});

describe("clipCells / clipCellsStart：按显示宽裁、不补省略号", () => {
  it("裁到不超宽、不拆宽字符与 emoji 簇，也不追加 …", () => {
    expect(clipCells("中文⚡✌️", 5)).toBe("中文");
    expect(clipCells("中文⚡✌️", 7)).toBe("中文⚡");
    expect(clipCells("中文⚡✌️", 2)).toBe("中");
    expect(clipCells("abc", 10)).toBe("abc");
    expect(clipCells("abc", 0)).toBe("");
    for (const out of [clipCells("中文⚡✌️", 5), clipCellsStart("中文⚡✌️", 5)]) {
      expect(out).not.toContain("…");
      expect(displayWidth(out)).toBeLessThanOrEqual(5);
      expect(graphemes(out).join("")).toBe(out);
    }
  });

  it("clipCellsStart 保留右侧尾巴（离光标最近的那几个簇）", () => {
    expect(clipCellsStart("abcd", 2)).toBe("cd");
    expect(clipCellsStart("中文⚡", 4)).toBe("文⚡");
    expect(clipCellsStart("中文", 10)).toBe("中文");
  });
});
