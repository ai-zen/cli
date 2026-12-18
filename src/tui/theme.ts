export const theme = {
  brand: ["#22d3ee", "#818cf8", "#f472b6"] as const,
  accent: "#a78bfa",
  user: "#22d3ee",
  assistant: "#e2e8f0",
  reasoning: "#8b9cb3",
  tool: "#fbbf24",
  error: "#f87171",
  ok: "#34d399",
  running: "#60a5fa",
  warn: "#fbbf24",
  dim: "#64748b",
  faint: "#475569",
  border: "#334155",
  highlight: "#c4b5fd",
  /**
   * 「块」的底色（输入块）：启动时由终端底色推出来（`applyTerminalBackground`）—— 跟终端同色系才不会
   * 像一张贴上去的纸。这两个值是**问不到底色时**的兵：中性灰，不是 navy（navy 跟哪台终端都对不上）。
   */
  surface: "#262626",
  /** 比 `surface` 再垫高一档：弹窗卡片（压暗的背景上那张卡片）用它 */
  surfaceRaised: "#3a3a3a",
};

/** 灰阶的 12 档：暗色终端往白抬、亮色终端往黑压，每档最大 40%（照 opencode 的 `generateGrayScale`） */
export function surfaceRamp(bg: string): Readonly<Record<number, string>> {
  const [r, g, b] = parseHex(bg);
  const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
  const dark = luminance < 128;
  const ramp: Record<number, string> = {};
  for (let step = 1; step <= 12; step += 1) {
    const factor = (step / 12) * 0.4;
    // 纯黑（亮度 < 10）与近白（> 245）那两头按比例缩放没意义，直接给灰
    if (dark && luminance < 10) {
      const gray = Math.round(factor * 255);
      ramp[step] = toHex([gray, gray, gray]);
      continue;
    }
    if (!dark && luminance > 245) {
      const gray = Math.round(255 - factor * 255);
      ramp[step] = toHex([gray, gray, gray]);
      continue;
    }
    const next = dark ? luminance + (255 - luminance) * factor : luminance * (1 - factor);
    const ratio = next / luminance;
    ramp[step] = toHex([r * ratio, g * ratio, b * ratio]);
  }
  return ramp;
}

/**
 * 拿终端底色把界面里那两层底色换成同一色系的灰阶。`undefined`（没问到）就落到上面那两个中性灰。
 *
 * 只改这两格：它们是这一版唯一的两层「面」。文字的颜色不动 —— 那些已是照深色底调好的，
 * 换掉只会让对比度更差。
 */
export function applyTerminalBackground(bg: string | undefined): void {
  if (bg === undefined) return;
  const ramp = surfaceRamp(bg);
  theme.surface = ramp[2]!;
  theme.surfaceRaised = ramp[4]!;
}

export interface TextStyle {
  color?: string;
  dim?: boolean;
  bold?: boolean;
  italic?: boolean;
}

export const syntax: Record<string, TextStyle> = {
  keyword: { color: "#c4b5fd", bold: true },
  built_in: { color: "#67e8f9" },
  type: { color: "#5eead4" },
  literal: { color: "#c4b5fd" },
  number: { color: "#fca5a5" },
  string: { color: "#86efac" },
  comment: { color: "#64748b", italic: true, dim: true },
  attr: { color: "#7dd3fc" },
  attribute: { color: "#7dd3fc" },
  property: { color: "#7dd3fc" },
  title: { color: "#fbbf24" },
  function: { color: "#fbbf24" },
  selector: { color: "#fbbf24" },
  tag: { color: "#f472b6" },
  name: { color: "#f472b6" },
  punctuation: { color: "#64748b" },
  operator: { color: "#94a3b8" },
  meta: { color: "#94a3b8" },
  addition: { color: "#86efac" },
  deletion: { color: "#f87171" },
  section: { color: "#a78bfa", bold: true },
  strong: { bold: true },
  emphasis: { italic: true },
  bullet: { color: "#a78bfa" },
  quote: { dim: true },
  code: { color: "#7dd3fc" },
  link: { color: "#7dd3fc" },
};

export function syntaxStyle(scope: string): TextStyle {
  return scope ? (syntax[scope] ?? {}) : {};
}

type RGB = [number, number, number];

export function parseHex(hex: string): RGB {
  const h = hex.replace("#", "");
  return [
    Number.parseInt(h.slice(0, 2), 16),
    Number.parseInt(h.slice(2, 4), 16),
    Number.parseInt(h.slice(4, 6), 16),
  ];
}

export function toHex([r, g, b]: RGB): string {
  const c = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** WCAG 相对亮度（sRGB 线性化）：挑前景色时看的是这个，不是 0.299/0.587/0.114 那张近似表 */
function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map((channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** 两色的对比度（1–21，WCAG 的算法） */
export function contrastRatio(a: string, b: string): number {
  const first = relativeLuminance(a);
  const second = relativeLuminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

/**
 * 坐在某块底色上的字该用什么前景色：在深墨与浅墨里挑对比度高的那个。
 *
 * 虚拟光标那一格用 `tone` 当底色（闲时品牌青、生成中蓝、收信闸拉上时黄），若固定挑一个近白或近黑，
 * 总有一档（或浅色终端里由 OSC 11 推出来的那层灰底）读不出来；真按底色算才不会挑瞎。
 *
 * 这两个墨色**不进 theme 档位**：它们只给「拿某个背景现算前景」用，不是可换肤的语义槽。用带一点蓝的
 * 近黑 / 近白而不是纯黑纯白，是让它跟这套 slate 色板坐在一起；实际对比度对整套 tone 都 >= 6.8。
 */
const DARK_INK = "#0b1220";
const LIGHT_INK = "#f8fafc";

export function readableTextOn(background: string): string {
  return contrastRatio(background, DARK_INK) >= contrastRatio(background, LIGHT_INK)
    ? DARK_INK
    : LIGHT_INK;
}

export function mixColor(a: string, b: string, t: number): string {
  const [r1, g1, b1] = parseHex(a);
  const [r2, g2, b2] = parseHex(b);
  return toHex([r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t]);
}

export function gradientAt(stops: readonly string[], t: number): string {
  const n = stops.length;
  if (n === 1) return stops[0];
  const wrapped = ((t % 1) + 1) % 1;
  const scaled = wrapped * (n - 1);
  const i = Math.floor(scaled);
  const f = scaled - i;
  return mixColor(stops[i], stops[(i + 1) % n], f);
}

export const LOGO_WIDE: string[] = [
  " █████╗ ██╗    ███████╗███████╗███╗   ██╗",
  "██╔══██╗██║    ╚══███╔╝██╔════╝████╗  ██║",
  "███████║██║      ███╔╝ █████╗  ██╔██╗ ██║",
  "██╔══██║██║     ███╔╝  ██╔══╝  ██║╚██╗██║",
  "██║  ██║██║    ███████╗███████╗██║ ╚████║",
  "╚═╝  ╚═╝╚═╝    ╚══════╝╚══════╝╚═╝  ╚═══╝",
];

export const LOGO_WIDE_WIDTH = Math.max(...LOGO_WIDE.map((l) => l.length));

export const LOGO_COMPACT: string[] = ["◢ AI · ZEN ◣"];

export function pickLogo(columns: number): string[] {
  return columns >= LOGO_WIDE_WIDTH + 6 ? LOGO_WIDE : LOGO_COMPACT;
}

/**
 * 欢迎块 logo 的渐变三段，照 `ai-zen/website` 那枚标志（`--grad-brand`／`gen-logo.mjs`）的配色：
 * 蔚蓝 `#2563EB` → 天青 `#0EA5E9` → 青绿 `#10B981`，三等分。
 *
 * 为什么不直接换 `theme.brand`：那三格还管着输入块竖线、转圈字符、选中标记、AI 那一行的颜色 ——
 * 那是界面自己的语汇，与 logo 的配色是两件事：跟着换会把整屏的色调一起带走。
 */
export const logoStops = ["#2563eb", "#0ea5e9", "#10b981"] as const;

/** logo 在 `t`（0 → 1 由蔚蓝走到青绿）那一处该是什么颜色 */
export function logoColorAt(t: number): string {
  return gradientAt(logoStops, t);
}

export function logoGradientColors(lines: string[], phase = 0): (string | undefined)[][] {
  const height = lines.length;
  const width = Math.max(...lines.map((l) => l.length), 1);
  return lines.map((line, y) =>
    [...line].map((ch, x) => {
      if (ch === " ") return undefined;
      const t = (x / width) * 0.7 + (y / Math.max(height - 1, 1)) * 0.3 + phase;
      return logoColorAt(t);
    }),
  );
}
