import { RLine } from "./lines.js";
import { usableFrameRows } from "../text.js";
import { PANEL_CHROME_ROWS } from "../components.js";

/**
 * 浮层面板高几行：内容条数加上面板的固定行数（`PANEL_CHROME_ROWS`，那份在 `components.tsx` 的
 * `Panel` 上 —— 面板长什么样与这个数必须是一份，否则算出来的条数能把面板撑出屏）。
 *
 * 它**不进**对话的排版账：面板是浮在整屏上面的（绝对定位居中），不占对话的行，也不顶开输入区。
 */
export function pickerLines(itemCount: number): number {
  return PANEL_CHROME_ROWS + itemCount;
}

/** 浮层最多能摆几条候选：整屏行数减掉面板的固定行数（面板自己那几行是死的，与内容无关） */
export function pickerCapacity(terminalRows: number): number {
  return Math.max(1, usableFrameRows(terminalRows) - pickerLines(0));
}

/**
 * 对话滚动区与底部那几块之间空一行。
 *
 * 为什么要空：最后一条消息紧贴着输入块那一层底色（块的上内边距本来就是个空行），读起来像是那条消息
 * 坐在块里。隔一行，滚动区与输入区才是两件事。
 */
export const TRANSCRIPT_GAP_LINES = 1;

export interface ChatLayoutInput {
  transcript: RLine[];
  /** 用户往上翻到的那一行（`null` = 跟着末尾走） */
  viewTop?: number | null;
  /**
   * 转录区**实测**能放几行：**量出来的**（`measureElement` 量那个 `flexGrow` 的盒子），不是按内容
   * 预演出来的。
   *
   * 从前这里是一串按内容算的账（输入折几行 + 通知折几行 + 状态栏折几行 + 排队几条 + 键位提示折几行），
   * 跟 ink 自己折行算两遍 —— 两边一分叉就出事（正文空行塌成 0 高那一次，多出来的行坠到键位提示底下）。
   * 现在底部那几块按自然高度排（`flexGrow` 的转录区吃剩下的），剩几行量出来就是几行。
   */
  visibleRows: number;
}

export interface ChatLayout {
  /** 从 `viewTop` 起该画的那几行（多出来的由转录区的 `overflowY="hidden"` 裁掉） */
  lines: RLine[];
  totalLines: number;
  /** 这一帧实际从哪一行起头（已钳制） */
  viewTop: number;
  /** 往上最多还能翻到哪一行 */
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
    // 只交**这一屏放得下的那几行**（`top` 起、`visibleRows` 行）。从前是 `slice(top)` 把后面全交出去、
    // 指望转录区的 `overflowY="hidden"` 裁 —— 那裁不掉：flex 子项的 `flex-shrink` 缺省是 1，行数一多，
    // yoga 把每一行按比例压到 1 行以下，ink 于是把两行文字挤在同一行上（滚动时正文挤成一团、换行丢失）。
    // 裁在这儿，`overflowY="hidden"` 就只是道保险。
    lines: input.transcript.slice(top, top + visibleRows),
    totalLines,
    viewTop: top,
    maxTop,
    scrolled: top < maxTop,
    visibleRows,
  };
}
