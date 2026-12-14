import { displayWidth, graphemes, layoutInput, INPUT_PREFIX_WIDTH } from "../text.js";
import { t } from "../../i18n/index.js";

export function inputLines(text: string, columns: number): string[] {
  const width = Math.max(4, columns - 4);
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

export function computeInputCursorPosition(input: {
  transcriptLines: number;
  agentTabCount?: number;
  noticeCount?: number;
  attachmentCount?: number;
  phaseCount?: number;
  inboxCount?: number;
  hintCount: number;
  cursorRow: number;
  cursorCol: number;
  lineText: string;
  placeholder: boolean;
}): { x: number; y: number } {
  const before = input.placeholder
    ? ""
    : graphemes(input.lineText).slice(0, input.cursorCol).join("");
  return {
    x: INPUT_PREFIX_WIDTH + displayWidth(before),
    y:
      input.transcriptLines +
      (input.agentTabCount ?? 0) +
      (input.noticeCount ?? 0) +
      (input.attachmentCount ?? 0) +
      input.hintCount +
      (input.phaseCount ?? 0) +
      (input.inboxCount ?? 0) +
      1 +
      input.cursorRow,
  };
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

export function isWordChar(ch: string): boolean {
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

function clampCursor(chars: string[], cursor: number): number {
  return Math.max(0, Math.min(cursor, chars.length));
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
