import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { toHex } from "../tui/theme.js";

const requireFromInk = createRequire(import.meta.resolve("ink"));
const chalkUrl = pathToFileURL(requireFromInk.resolve("chalk")).href;

export async function withAnsiColors<T>(run: () => Promise<T> | T): Promise<T> {
  const chalk = (await import(chalkUrl)).default as { level: number };
  const previous = chalk.level;
  chalk.level = 3;
  try {
    return await run();
  } finally {
    chalk.level = previous;
  }
}

export interface StyledCell {
  ch: string;
  fg?: string;
  bg?: string;
  dim: boolean;
  inverse: boolean;
}

export function ansiCells(frame: string): StyledCell[] {
  const cells: StyledCell[] = [];
  let fg: string | undefined;
  let bg: string | undefined;
  let dim = false;
  let inverse = false;
  let i = 0;
  while (i < frame.length) {
    const sgr = /^\u001b\[([0-9;]*)m/.exec(frame.slice(i));
    if (sgr) {
      const params = (sgr[1] === "" ? "0" : sgr[1]).split(";").map(Number);
      for (let j = 0; j < params.length; j += 1) {
        const p = params[j]!;
        if (p === 0) {
          fg = undefined;
          bg = undefined;
          dim = false;
          inverse = false;
        } else if (p === 2) {
          dim = true;
        } else if (p === 22) {
          dim = false;
        } else if (p === 7) {
          inverse = true;
        } else if (p === 27) {
          inverse = false;
        } else if (p === 39) {
          fg = undefined;
        } else if (p === 49) {
          bg = undefined;
        } else if (p === 38 || p === 48) {
          const mode = params[j + 1];
          if (mode === 2) {
            const hex = toHex([params[j + 2]!, params[j + 3]!, params[j + 4]!]);
            if (p === 38) fg = hex;
            else bg = hex;
            j += 4;
          } else if (mode === 5) {
            j += 2;
          }
        }
      }
      i += sgr[0].length;
      continue;
    }
    const code = frame.codePointAt(i)!;
    const ch = String.fromCodePoint(code);
    cells.push({ ch, fg, bg, dim, inverse });
    i += ch.length;
  }
  return cells;
}
