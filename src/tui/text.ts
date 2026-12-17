import { clusterWidth, displayWidth, graphemes } from "../text.js";
import { isMouseSequence } from "./mouse.js";

export { clusterWidth, displayWidth, graphemes };
export { stripCwdNote, truncate } from "../text.js";

export function wrapText(text: string, limit: number): string[] {
  const width = Math.max(1, limit);
  const out: string[] = [];
  for (const raw of text.split("\n")) {
    if (raw === "") {
      out.push("");
      continue;
    }
    let line = "";
    let lineWidth = 0;
    for (const ch of graphemes(raw)) {
      const w = clusterWidth(ch);
      if (lineWidth + w > width && line !== "") {
        const space = line.lastIndexOf(" ");
        if (space > 0) {
          out.push(line.slice(0, space));
          line = line.slice(space + 1);
          lineWidth = displayWidth(line);
        } else {
          out.push(line);
          line = "";
          lineWidth = 0;
        }
      }
      line += ch;
      lineWidth += w;
    }
    out.push(line);
  }
  return out.length > 0 ? out : [""];
}

export interface InputLayout {
  lines: string[];
  rowStarts: number[];
  cursorRow: number;
  cursorCol: number;
}

export function layoutInput(text: string, cursor: number, width: number): InputLayout {
  const limit = Math.max(1, width);
  const chars = graphemes(text);
  const pos = Math.max(0, Math.min(cursor, chars.length));
  const lines: string[] = [];
  const rowStarts: number[] = [];
  let line = "";
  let lineWidth = 0;
  let row = 0;
  let col = 0;
  let cursorRow = 0;
  let cursorCol = 0;
  let processed = 0;
  rowStarts.push(0);
  const mark = () => {
    if (processed === pos) {
      cursorRow = row;
      cursorCol = col;
    }
  };
  mark();
  for (const ch of chars) {
    if (ch === "\n") {
      lines.push(line);
      line = "";
      lineWidth = 0;
      row += 1;
      col = 0;
      processed += 1;
      rowStarts.push(processed);
      mark();
      continue;
    }
    const w = clusterWidth(ch);
    if (col > 0 && lineWidth + w > limit) {
      lines.push(line);
      line = "";
      lineWidth = 0;
      row += 1;
      col = 0;
      rowStarts.push(processed);
    }
    line += ch;
    lineWidth += w;
    col += 1;
    processed += 1;
    mark();
  }
  lines.push(line);
  mark();
  return { lines, rowStarts, cursorRow, cursorCol };
}

export const INPUT_PREFIX_WIDTH = 3;

export function isTerminalReply(sequence: string): boolean {
  return (
    /^\[\?\d+u$/.test(sequence) ||
    /^\[\d+;\d+R$/.test(sequence) ||
    /^\[\?\d+n$/.test(sequence) ||
    isMouseSequence(sequence)
  );
}

export function clipWidth(text: string, max: number): string {
  const limit = Math.max(1, max);
  if (displayWidth(text) <= limit) return text;
  let out = "";
  let width = 0;
  for (const ch of graphemes(text)) {
    const w = clusterWidth(ch);
    if (width + w > limit - 1) break;
    out += ch;
    width += w;
  }
  return `${out}…`;
}

/**
 * 整帧能用几行：终端行数 **减 1**（末行留着）。
 *
 * 为什么必须留那一行（实测过一回，别再去掉）：整帧正好等于终端行数时 ink 每帧末尾还会补一个换行
 * （`renderInteractiveFrame` 的 `outputToRender = output + '\n'`），而最后一行已经贴着终端底边 ——
 * 那一个换行就把整屏往上滚一行：键位提示被顶上去，**底下每刷一帧就多一行空行**。留出一行，换行落在
 * 那一行上，屏幕就不动。
 *
 * 代价：键位提示底下常留着这一行空行（`ai` 退出后刚才那一屏也还留在终端上，不会被 ink 清掉）。
 */
export function usableFrameRows(terminalRows: number): number {
  return Math.max(1, terminalRows - 1);
}

export function bottomPadding(terminalRows: number, contentLines: number): number {
  return Math.max(0, usableFrameRows(terminalRows) - Math.max(0, contentLines));
}
