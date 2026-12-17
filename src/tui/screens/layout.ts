import { RLine } from "./lines.js";
import { inputLines, INPUT_MAX_ROWS } from "./input.js";
import { usableFrameRows } from "../text.js";
import { PANEL_CHROME_ROWS } from "../components.js";

export const STATUS_BAR_LINES = 2;

/**
 * 输入框上下各一行内边距（`paddingY={1}`）：输入框是底带上墊高的一层。
 *
 * 旧版这个位置是一条 `─` 分隔线（1 行），现在是亮一档的底色块加两行内边距 —— 分隔线没了、
 * 高度多了 1 行，这一格就是那笔账。
 */
export const INPUT_FIELD_PADDING_ROWS = 2;

/**
 * 浮层面板高几行：内容条数加上面板的固定行数（`PANEL_CHROME_ROWS`，那份在 `components.tsx` 的
 * `Panel` 上 —— 面板长什么样与这个数必须是一份，否则算出来的条数能把面板撑出屏）。
 *
 * 它**不进**对话的排版账：面板是浮在整屏上面的（绝对定位居中），不占对话的行，也不顶开输入区。
 */
export function pickerLines(itemCount: number): number {
  return PANEL_CHROME_ROWS + itemCount;
}

/**
 * 浮层最多能摆几条候选：整屏行数减掉面板的固定行数。
 *
 * 不再减状态栏那两行：浮层压在所有东西上面，底下有什么与它能不能放下不相干。
 */
export function pickerCapacity(terminalRows: number): number {
  return Math.max(1, usableFrameRows(terminalRows) - pickerLines(0));
}

export const AGENT_TABS_LINES = 1;

export interface ChatLayoutInput {
  columns: number;
  rows: number;
  transcript: RLine[];
  input: string;
  hintCount: number;
  noticeCount?: number;
  attachmentLines?: number;
  phaseLines?: number;
  inboxLines?: number;
  agentTabLines?: number;
  viewTop?: number | null;
  statusBarLines?: number;
  anchor?: "bottom" | "center";
}

export interface ChatLayout {
  lines: RLine[];
  bottomLines: number;
  totalLines: number;
  hintRows: number;
  budget: number;
  viewTop: number;
  scrolled: boolean;
}

export function clampViewTop(totalLines: number, budget: number, nextTop: number): number | null {
  const maxTop = Math.max(0, totalLines - budget);
  const clamped = Math.max(0, Math.min(maxTop, nextTop));
  return clamped >= maxTop ? null : clamped;
}

export function computeChatLayout(input: ChatLayoutInput): ChatLayout {
  const transcript = input.transcript;

  const inputHeight = Math.min(inputLines(input.input, input.columns).length, INPUT_MAX_ROWS);
  const noticeCount = input.noticeCount ?? 0;
  const attachmentLines = input.attachmentLines ?? 0;
  const phaseLines = input.phaseLines ?? 0;
  const inboxLines = input.inboxLines ?? 0;
  const agentTabLines = input.agentTabLines ?? 0;
  const statusBarLines = Math.max(1, input.statusBarLines ?? STATUS_BAR_LINES);
  const fixedBottom =
    agentTabLines +
    noticeCount +
    attachmentLines +
    phaseLines +
    inboxLines +
    INPUT_FIELD_PADDING_ROWS +
    inputHeight +
    statusBarLines;
  const hintRows = Math.min(Math.max(0, input.hintCount), Math.max(0, input.rows - fixedBottom));
  const bottomLines = fixedBottom + hintRows;

  const budget = Math.max(0, input.rows - bottomLines);
  const totalLines = transcript.length;
  const maxTop = Math.max(0, totalLines - budget);
  const top = input.viewTop == null ? maxTop : Math.min(Math.max(0, input.viewTop), maxTop);
  const viewLines = transcript.slice(top, top + budget);
  const slack = Math.max(0, budget - viewLines.length);
  const padTop = input.anchor === "center" ? Math.floor(slack / 2) : slack;
  const padBottom = slack - padTop;
  const lines: RLine[] = [
    ...Array.from({ length: padTop }, (_, i) => ({
      key: `pad-${i}`,
      kind: "gap" as const,
      text: " ",
    })),
    ...viewLines,
    ...Array.from({ length: padBottom }, (_, i) => ({
      key: `tail-${i}`,
      kind: "gap" as const,
      text: " ",
    })),
  ];
  return { lines, bottomLines, totalLines, budget, viewTop: top, scrolled: top < maxTop, hintRows };
}
