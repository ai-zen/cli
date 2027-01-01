import { displayWidth, clusterWidth, graphemes } from "../text.js";
import { innerColumns } from "../layout-constants.js";
import { theme, syntaxStyle } from "../../theme.js";
import { highlightCode, highlightJson, splitFences, type HlToken } from "../highlight.js";

export type LineKind =
  | "gap"
  | "user-header"
  | "user-text"
  | "ai-header"
  | "status"
  | "reasoning"
  | "tool"
  | "content"
  | "brief"
  | "notice"
  | "error";

export interface Span {
  text: string;
  color?: string;
  dim?: boolean;
  bold?: boolean;
  italic?: boolean;
}

export interface RLine {
  key: string;
  kind: LineKind;
  text: string;
  spans?: Span[];
  struck?: boolean;
}

export function innerWidth(columns: number): number {
  return innerColumns(columns);
}

function scopeSpan(text: string, scope: string): Span {
  return { text, ...syntaxStyle(scope) };
}

function tokensToSpans(tokens: HlToken[]): Span[] {
  return tokens.map((t) => scopeSpan(t.text, t.scope));
}

function splitTokenLines(tokens: HlToken[]): HlToken[][] {
  const rows: HlToken[][] = [[]];
  for (const t of tokens) {
    t.text.split("\n").forEach((part, i) => {
      if (i > 0) rows.push([]);
      if (part) rows[rows.length - 1]!.push({ text: part, scope: t.scope });
    });
  }
  return rows;
}

interface SpanCell {
  ch: string;
  color?: string;
  dim?: boolean;
  bold?: boolean;
  italic?: boolean;
}

function toCells(spans: Span[]): SpanCell[] {
  const cells: SpanCell[] = [];
  for (const s of spans) {
    for (const ch of graphemes(s.text)) {
      cells.push({ ch, color: s.color, dim: s.dim, bold: s.bold, italic: s.italic });
    }
  }
  return cells;
}

function cellsToSpans(cells: SpanCell[]): Span[] {
  const out: Span[] = [];
  for (const cell of cells) {
    const last = out[out.length - 1];
    if (
      last &&
      last.color === cell.color &&
      last.dim === cell.dim &&
      last.bold === cell.bold &&
      last.italic === cell.italic
    ) {
      last.text += cell.ch;
    } else {
      out.push({
        text: cell.ch,
        color: cell.color,
        dim: cell.dim,
        bold: cell.bold,
        italic: cell.italic,
      });
    }
  }
  return out;
}

function wrapSpans(spans: Span[], limit: number, preferSpace = false): Span[][] {
  const max = Math.max(1, limit);
  const cells = toCells(spans);
  const rows: SpanCell[][] = [];
  let row: SpanCell[] = [];
  let width = 0;
  let lastSpace = -1;
  const reset = () => {
    row = [];
    width = 0;
    lastSpace = -1;
  };
  for (const cell of cells) {
    const w = clusterWidth(cell.ch);
    if (row.length && width + w > max) {
      if (preferSpace && lastSpace > 0) {
        rows.push(row.slice(0, lastSpace));
        const tail = row.slice(lastSpace + 1);
        reset();
        row = tail;
        width = tail.reduce((sum, c) => sum + clusterWidth(c.ch), 0);
        for (let i = tail.length - 1; i >= 0; i -= 1) {
          if (tail[i]!.ch === " ") {
            lastSpace = i;
            break;
          }
        }
      } else {
        rows.push(row);
        reset();
      }
    }
    row.push(cell);
    width += w;
    if (cell.ch === " ") lastSpace = row.length - 1;
  }
  if (row.length || rows.length === 0) rows.push(row);
  return rows.map(cellsToSpans);
}

export function clipSpans(spans: Span[], max: number): Span[] {
  const limit = Math.max(1, max);
  const total = spans.reduce((sum, s) => sum + displayWidth(s.text), 0);
  if (total <= limit) return spans;
  const out: Span[] = [];
  let width = 0;
  for (const span of spans) {
    let text = "";
    for (const ch of graphemes(span.text)) {
      const w = clusterWidth(ch);
      if (width + w > limit - 1) {
        if (text) out.push({ ...span, text });
        out.push({ text: "…" });
        return out;
      }
      text += ch;
      width += w;
    }
    if (text) out.push({ ...span, text });
  }
  out.push({ text: "…" });
  return out;
}

export function spanLine(key: string, kind: LineKind, spans: Span[]): RLine {
  return { key, kind, text: spans.map((s) => s.text).join(""), spans };
}

export function toolSpans(name: string, args: string): Span[] {
  const spans: Span[] = [{ text: name, color: theme.tool }];
  const inline = args.replace(/\s+/g, " ").trim();
  if (inline) {
    spans.push(scopeSpan("(", "punctuation"));
    spans.push(...tokensToSpans(highlightJson(inline)));
    spans.push(scopeSpan(")", "punctuation"));
  }
  return spans;
}

export function isJsonText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return false;
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
}

export function jsonLine(kind: LineKind, key: string, text: string, width: number): RLine {
  const compact = text.replace(/\s+/g, " ").trim();
  return spanLine(key, kind, clipSpans(tokensToSpans(highlightJson(compact)), width));
}

export function contentLines(kind: LineKind, key: string, text: string, width: number): RLine[] {
  const out: RLine[] = [];
  let n = 0;
  for (const seg of splitFences(text.replace(/\r\n?/g, "\n"))) {
    const isCode = seg.type === "code";
    if (isCode) {
      const open = seg.lang ? `\`\`\`${seg.lang}` : "```";
      out.push(spanLine(`${key}-${n++}`, kind, [{ text: open, color: theme.dim }]));
    }
    const lang = isCode ? seg.lang : isJsonText(seg.text) ? "json" : "markdown";
    for (const rowTokens of splitTokenLines(highlightCode(seg.text, lang))) {
      for (const rowSpans of wrapSpans(tokensToSpans(rowTokens), width, !isCode)) {
        out.push(spanLine(`${key}-${n++}`, kind, rowSpans));
      }
    }
    if (isCode) {
      out.push(spanLine(`${key}-${n++}`, kind, [{ text: "```", color: theme.dim }]));
    }
  }
  return out;
}
