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
 * 整帧能用几行：用满终端行数（键位提示落在最后一行，底下不留空行）。
 *
 * 整帧高度等于终端行数时 ink 认这是全屏帧（`isFullscreen`），不再补末尾那个换行。副作用：退出那一刻
 * ink 会清一次屏（`shouldClearOnUnmount`），终端上不再留着刚才那一屏。
 */
export function usableFrameRows(terminalRows: number): number {
  return Math.max(1, terminalRows);
}

export function bottomPadding(terminalRows: number, contentLines: number): number {
  return Math.max(0, usableFrameRows(terminalRows) - Math.max(0, contentLines));
}
