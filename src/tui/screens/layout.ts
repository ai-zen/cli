import { RLine } from "./lines.js";
import { usableFrameRows } from "../text.js";
import { PANEL_CHROME_ROWS } from "../components.js";

// PANEL_CHROME_ROWS 必须与 Panel 的固定行数是一份：对不上算出来的条数会把面板撑出屏
export function pickerLines(itemCount: number): number {
  return PANEL_CHROME_ROWS + itemCount;
}

export function pickerCapacity(terminalRows: number): number {
  return Math.max(1, usableFrameRows(terminalRows) - pickerLines(0));
}

export const TRANSCRIPT_GAP_LINES = 1;

export interface ChatLayoutInput {
  transcript: RLine[];
  viewTop?: number | null;
  visibleRows: number;
}

export interface ChatLayout {
  lines: RLine[];
  totalLines: number;
  viewTop: number;
  maxTop: number;
  scrolled: boolean;
  visibleRows: number;
}

export function clampViewTop(
  totalLines: number,
  visibleRows: number,
  nextTop: number,
): number | null {
  const maxTop = Math.max(0, totalLines - visibleRows);
  const clamped = Math.max(0, Math.min(maxTop, nextTop));
  return clamped >= maxTop ? null : clamped;
}

export function computeChatLayout(input: ChatLayoutInput): ChatLayout {
  const totalLines = input.transcript.length;
  const visibleRows = Math.max(0, input.visibleRows);
  const maxTop = Math.max(0, totalLines - visibleRows);
  const top = input.viewTop == null ? maxTop : Math.min(Math.max(0, input.viewTop), maxTop);
  return {
    // 只交放得下的那几行：交多了 flex 子项被 flex-shrink 压扁，yoga 会把两行文字挤到同一行上
    lines: input.transcript.slice(top, top + visibleRows),
    totalLines,
    viewTop: top,
    maxTop,
    scrolled: top < maxTop,
    visibleRows,
  };
}
