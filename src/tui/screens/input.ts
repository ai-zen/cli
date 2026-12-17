import { displayWidth, graphemes, layoutInput, INPUT_PREFIX_WIDTH } from "../text.js";
import { t } from "../../i18n/index.js";

/**
 * 会话屏输入框那一行左边让出几列：整屏留白 2 列 + 竖线 1 列 + 块内边距 2 列 = 5。
 *
 * 与 `INPUT_PREFIX_WIDTH`（配置向导那个输入框，没有竖线）分开算：多出来的那一列是画竖线的，
 * 两边挤成一个常数就等于让向导去替会话屏背这个数。
 */
export const CHAT_INPUT_PREFIX_WIDTH = 5;

/** 折行宽度：终端宽减左边那 5 列（整屏留白 2 + 竖线 1 + 块内边距 2），右边再让出块的内边距 2 列 */
export function chatInputWidth(columns: number): number {
  return Math.max(4, columns - CHAT_INPUT_PREFIX_WIDTH - 2);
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

export function computeInputCursorPosition(input: {
  transcriptLines: number;
  /** 对话区与底部之间那一行空行（`TRANSCRIPT_GAP_LINES`）：它顶在输入块上面，不缺就偏高一行 */
  transcriptGapLines?: number;
  agentTabCount?: number;
  noticeCount?: number;
  attachmentCount?: number;
  inboxCount?: number;
  hintCount: number;
  cursorRow: number;
  cursorCol: number;
  lineText: string;
  placeholder: boolean;
  /** 提示符那几列占多宽：不传就是 `INPUT_PREFIX_WIDTH`（配置向导那个输入框）；会话屏那一条有竖线，传 4 */
  prefixWidth?: number;
}): { x: number; y: number } {
  const before = input.placeholder
    ? ""
    : graphemes(input.lineText).slice(0, input.cursorCol).join("");
  return {
    x: (input.prefixWidth ?? INPUT_PREFIX_WIDTH) + displayWidth(before),
    y:
      input.transcriptLines +
      (input.transcriptGapLines ?? 0) +
      (input.agentTabCount ?? 0) +
      (input.noticeCount ?? 0) +
      (input.attachmentCount ?? 0) +
      input.hintCount +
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
