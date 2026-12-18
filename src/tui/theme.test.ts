import { describe, it, expect } from "vitest";
import {
  theme,
  syntax,
  surfaceRamp,
  applyTerminalBackground,
  parseHex,
  toHex,
  mixColor,
  gradientAt,
  pickLogo,
  logoGradientColors,
  logoStops,
  logoColorAt,
  LOGO_WIDE,
  LOGO_WIDE_WIDTH,
  LOGO_COMPACT,
  contrastRatio,
  readableTextOn,
} from "./theme.js";

describe("颜色工具", () => {
  it("parseHex 按 RGB 通道拆分，toHex 反向拼接并做钳制", () => {
    // 通道顺序必须钉死：往返恒等式发现不了 R/B 互换
    expect(parseHex("#22d3ee")).toEqual([0x22, 0xd3, 0xee]);
    expect(toHex([0x22, 0xd3, 0xee])).toBe("#22d3ee");
    // mixColor 的插值结果是浮点、端点外也可能越界，靠 toHex 的钳制 + 四舍五入兜住
    expect(toHex([-5, 300, 12.6])).toBe("#00ff0d");
  });

  it("mixColor 端点与中值", () => {
    expect(mixColor("#000000", "#ffffff", 0)).toBe("#000000");
    expect(mixColor("#000000", "#ffffff", 1)).toBe("#ffffff");
    expect(mixColor("#000000", "#ffffff", 0.5)).toBe("#808080");
  });

  it("gradientAt 单点与多点取值", () => {
    expect(gradientAt(["#000000"], 0.42)).toBe("#000000");
    const mid = gradientAt(["#000000", "#ffffff"], 0.5);
    expect(mid).toBe("#808080");
  });
});

describe("Logo", () => {
  it("pickLogo 按宽度选择宽/窄版", () => {
    expect(pickLogo(LOGO_WIDE_WIDTH + 10)).toBe(LOGO_WIDE);
    expect(pickLogo(20)).toBe(LOGO_COMPACT);
  });

  it("logo 的配色照网站那枚标志：蔚蓝 → 天青 → 青绿（不是界面那套品牌三色）", () => {
    expect(logoStops).toEqual(["#2563eb", "#0ea5e9", "#10b981"]);
    expect(logoColorAt(0)).toBe("#2563eb");
    expect(logoColorAt(0.5)).toBe("#0ea5e9");
    // 渐变走到右边那一头时色相已经离开蓝色往青绿去了（不是一路蓝到底）
    const left = parseHex(logoColorAt(0));
    const right = parseHex(logoColorAt(0.9));
    expect(left[2]).toBeGreaterThan(left[1]);
    expect(right[1]).toBeGreaterThan(left[1]);
    // 红通道一路压在低位：这套配色里没有紫 / 粉那一档
    expect(right[0]).toBeLessThan(0x60);
  });

  it("logoGradientColors 与 Logo 同形：空白不着色、非空白为合法 hex", () => {
    const colors = logoGradientColors(LOGO_WIDE, 0.3);
    expect(colors.length).toBe(LOGO_WIDE.length);
    colors.forEach((row, y) => {
      const chars = [...LOGO_WIDE[y]];
      expect(row.length).toBe(chars.length);
      row.forEach((color, x) => {
        if (chars[x] === " ") expect(color).toBeUndefined();
        else expect(color).toMatch(/^#[0-9a-f]{6}$/i);
      });
    });
  });
});

const luminanceOf = (hex: string): number => {
  const [r, g, b] = parseHex(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b;
};

describe("终端底色 → 灰阶（surfaceRamp）", () => {
  it("暗色终端：每档都比底色亮，逐档递增，且不换色相", () => {
    const ramp = surfaceRamp("#1e1e1e");
    for (let step = 1; step <= 12; step += 1) {
      expect(luminanceOf(ramp[step]!), `step ${step}`).toBeGreaterThan(luminanceOf("#1e1e1e"));
      if (step > 1) {
        expect(luminanceOf(ramp[step]!), `step ${step}`).toBeGreaterThan(
          luminanceOf(ramp[step - 1]!),
        );
      }
    }
    // 底色偏蓝（One Dark 那个 #282c34），抬完仍偏蓝（R < B）：灰阶是「同色系」，不是一律推成中性灰
    const [r, , b] = parseHex(surfaceRamp("#282c34")[6]!);
    expect(r).toBeLessThan(b);
  });

  it("亮色终端：每档都比底色暗（白底上不能往白抬）", () => {
    const ramp = surfaceRamp("#ffffff");
    for (let step = 1; step <= 12; step += 1) {
      expect(luminanceOf(ramp[step]!), `step ${step}`).toBeLessThan(luminanceOf("#ffffff"));
    }
  });

  it("纯黑：按比例缩放没意义，直接给灰", () => {
    // 第 6 档 = 6/12 × 0.4 × 255 = 51 = 0x33
    expect(surfaceRamp("#000000")[6]).toBe("#333333");
  });

  it("applyTerminalBackground 只换那两层底色；问不到时原样不动", () => {
    const before = { surface: theme.surface, surfaceRaised: theme.surfaceRaised };
    try {
      applyTerminalBackground(undefined);
      expect(theme.surface).toBe(before.surface);
      expect(theme.surfaceRaised).toBe(before.surfaceRaised);

      applyTerminalBackground("#1e1e1e");
      const ramp = surfaceRamp("#1e1e1e");
      expect(theme.surface).toBe(ramp[2]);
      expect(theme.surfaceRaised).toBe(ramp[4]);
      // 文字色不动（那些是照深色底调的，换掉只会更差）
      expect(theme.assistant).toBe("#e2e8f0");
    } finally {
      // 这一册的模块图是共享的（`isolate: false`）：动过的 theme 必须还原，别留给下一个文件
      theme.surface = before.surface;
      theme.surfaceRaised = before.surfaceRaised;
    }
  });
});

describe("readableTextOn（按底色挑前景色）", () => {
  it("三档光标底色都挑出 >= 4.5 对比度的前景；深底挑浅墨、浅底挑深墨", () => {
    for (const tone of [theme.brand[0], theme.running, theme.warn]) {
      const fg = readableTextOn(tone);
      expect(contrastRatio(fg, tone), tone).toBeGreaterThanOrEqual(4.5);
      // 这三个 tone 都是亮底：应挑那支深墨
      expect(parseHex(fg)[0]).toBeLessThan(0x40);
    }
    // 深色终端推出来的 surface / 亮色终端推出来的 surface 都能读
    expect(contrastRatio(readableTextOn("#262626"), "#262626")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(readableTextOn("#f0f0f0"), "#f0f0f0")).toBeGreaterThanOrEqual(4.5);
    expect(parseHex(readableTextOn("#262626"))[0]).toBeGreaterThan(0xc0);
    expect(parseHex(readableTextOn("#f0f0f0"))[0]).toBeLessThan(0x40);
  });
});

describe("色板", () => {
  it("品牌色为合法 hex", () => {
    for (const color of theme.brand) {
      expect(color).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
});

describe("syntax 色板（默认不写死近白 / 近黑）", () => {
  it("markdown 相关 scope 已映射；strong / emphasis / quote 用终端相对属性、不指定颜色", () => {
    expect(syntax.section?.bold).toBe(true);
    expect(syntax.strong?.bold).toBe(true);
    expect(syntax.strong?.color).toBeUndefined(); // 加粗 + 终端默认前景色
    expect(syntax.emphasis?.italic).toBe(true);
    expect(syntax.emphasis?.color).toBeUndefined();
    expect(syntax.quote?.dim).toBe(true);
    expect(syntax.bullet?.color).toBeDefined();
  });

  it("不留近白 token 色（亮色主题终端下会看不见）", () => {
    for (const [scope, style] of Object.entries(syntax)) {
      expect(style.color, scope).not.toBe("#e2e8f0");
      expect(style.color, scope).not.toBe("#cbd5e1");
      expect(style.color, scope).not.toBe("#ffffff");
      expect(style.color, scope).not.toBe("#000000");
    }
  });
});
