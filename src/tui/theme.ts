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
   * 浮层面板的底色（slate-900）。面板不画框线，「这是一块浮起来的区域」全靠这层底块加上左边那条色条
   * 划出来 —— 所以它得比常见终端底色深一档，否则底块与终端底色糊在一起。
   *
   * 代价写在 `components.tsx` 的 `Panel` 上：面板里每一句都得显式给色。终端的默认前景色在浅色主题下
   * 是黑的，落在这块 #0f172a 上等于看不见。
   */
  surface: "#0f172a",
  /**
   * 底带上垫高一层的那一档（slate-800）：输入框用它，比底带亮一档就浮起来了。
   * 与 `surface` 一起构成「对话区（终端底色）/ 底带 / 输入框」三层，代替旧的框线与分隔线。
   */
  surfaceRaised: "#1e293b",
};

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

export function logoGradientColors(lines: string[], phase = 0): (string | undefined)[][] {
  const height = lines.length;
  const width = Math.max(...lines.map((l) => l.length), 1);
  return lines.map((line, y) =>
    [...line].map((ch, x) => {
      if (ch === " ") return undefined;
      const t = (x / width) * 0.7 + (y / Math.max(height - 1, 1)) * 0.3 + phase;
      return gradientAt(theme.brand, t);
    }),
  );
}
