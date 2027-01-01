import { graphemes, layoutInput } from "../text.js";
import { clampCursor } from "../input-editing.js";
import { CHAT_INPUT_BAR_WIDTH, SCREEN_INSET, blockTextWidth } from "../layout-constants.js";
import { t } from "../../i18n/index.js";

export function chatInputWidth(columns: number): number {
  return blockTextWidth(columns);
}

export function chatInputRowWidth(columns: number): number {
  return columns - SCREEN_INSET;
}

export function chatInputInnerWidth(columns: number): number {
  return columns - SCREEN_INSET - CHAT_INPUT_BAR_WIDTH;
}

export function inputLines(text: string, columns: number): string[] {
  const width = chatInputWidth(columns);
  const body = text.length > 0 ? text : t("input.placeholder");
  return layoutInput(body, 0, width).lines;
}

export const INPUT_MAX_ROWS = 8;

export function inputWindow(
  total: number,
  cursorRow: number,
  max = INPUT_MAX_ROWS,
): { from: number; to: number } {
  const size = Math.min(total, Math.max(1, max));
  const from = Math.min(Math.max(0, cursorRow - size + 1), Math.max(0, total - size));
  return { from, to: from + size };
}

export function moveCursorRow(
  text: string,
  cursor: number,
  width: number,
  dir: -1 | 1,
): number | null {
  const layout = layoutInput(text, cursor, width);
  const target = layout.cursorRow + dir;
  if (target < 0 || target >= layout.lines.length) return null;
  const col = Math.min(layout.cursorCol, graphemes(layout.lines[target]!).length);
  return layout.rowStarts[target]! + col;
}

function isWordChar(ch: string): boolean {
  if (!ch) return false;
  const code = ch.codePointAt(0)!;
  if (code < 128) return /[A-Za-z0-9_]/.test(ch);
  return !/\s/.test(ch);
}

export function wordLeft(text: string, cursor: number): number {
  const chars = graphemes(text);
  let i = Math.max(0, Math.min(cursor, chars.length));
  while (i > 0 && !isWordChar(chars[i - 1])) i -= 1;
  while (i > 0 && isWordChar(chars[i - 1])) i -= 1;
  return i;
}

export function wordRight(text: string, cursor: number): number {
  const chars = graphemes(text);
  let i = Math.max(0, Math.min(cursor, chars.length));
  while (i < chars.length && !isWordChar(chars[i])) i += 1;
  while (i < chars.length && isWordChar(chars[i])) i += 1;
  return i;
}

export function deleteWordLeft(text: string, cursor: number): { text: string; cursor: number } {
  const chars = graphemes(text);
  const cp = clampCursor(chars, cursor);
  const from = wordLeft(text, cp);
  return {
    text: chars.slice(0, from).join("") + chars.slice(cp).join(""),
    cursor: from,
  };
}

export function deleteWordRight(text: string, cursor: number): { text: string; cursor: number } {
  const chars = graphemes(text);
  const cp = clampCursor(chars, cursor);
  const to = wordRight(text, cp);
  return {
    text: chars.slice(0, cp).join("") + chars.slice(to).join(""),
    cursor: cp,
  };
}

export function deleteToLineStart(text: string, cursor: number): { text: string; cursor: number } {
  const chars = graphemes(text);
  const cp = clampCursor(chars, cursor);
  let from = cp;
  while (from > 0 && chars[from - 1] !== "\n") from -= 1;
  return {
    text: chars.slice(0, from).join("") + chars.slice(cp).join(""),
    cursor: from,
  };
}

export function deleteToLineEnd(text: string, cursor: number): { text: string; cursor: number } {
  const chars = graphemes(text);
  const cp = clampCursor(chars, cursor);
  let to = cp;
  while (to < chars.length && chars[to] !== "\n") to += 1;
  if (to === cp && chars[cp] === "\n") to += 1;
  return {
    text: chars.slice(0, cp).join("") + chars.slice(to).join(""),
    cursor: cp,
  };
}
