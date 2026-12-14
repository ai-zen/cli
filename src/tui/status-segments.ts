import { clusterWidth, graphemes } from "./text.js";

export interface StatusSegment {
  text: string;
  color?: string;
  bold?: boolean;
}

interface StyledChar {
  ch: string;
  color?: string;
  bold?: boolean;
  width: number;
}

function toChars(segments: StatusSegment[]): StyledChar[] {
  const chars: StyledChar[] = [];
  for (const segment of segments) {
    for (const ch of graphemes(segment.text)) {
      chars.push({ ch, color: segment.color, bold: segment.bold, width: clusterWidth(ch) });
    }
  }
  return chars;
}

function toSegments(chars: StyledChar[]): StatusSegment[] {
  const segments: StatusSegment[] = [];
  for (const char of chars) {
    const last = segments[segments.length - 1];
    if (last && last.color === char.color && last.bold === char.bold) {
      last.text += char.ch;
    } else {
      segments.push({ text: char.ch, color: char.color, bold: char.bold });
    }
  }
  return segments;
}

function trimTail(line: StyledChar[]): void {
  while (line.length > 0 && line[line.length - 1]!.ch === " ") line.pop();
}

export function wrapSegments(segments: StatusSegment[], width: number): StatusSegment[][] {
  const limit = Math.max(1, width);
  const chars = toChars(segments);
  const lines: StyledChar[][] = [];
  let line: StyledChar[] = [];
  let lineWidth = 0;

  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index]!;
    if (char.ch === " " && lineWidth + char.width > limit && line.length > 0) {
      trimTail(line);
      lines.push(line);
      line = [];
      lineWidth = 0;
      continue;
    }
    if (lineWidth + char.width > limit && line.length > 0) {
      let spaceAt = -1;
      for (let i = line.length - 1; i > 0; i -= 1) {
        if (line[i]!.ch === " ") {
          spaceAt = i;
          break;
        }
      }
      if (spaceAt > 0) {
        const carry = line.slice(spaceAt + 1);
        line = line.slice(0, spaceAt);
        trimTail(line);
        lines.push(line);
        line = carry;
        lineWidth = carry.reduce((sum, item) => sum + item.width, 0);
      } else {
        trimTail(line);
        lines.push(line);
        line = [];
        lineWidth = 0;
      }
    }
    if (line.length === 0) {
      if (char.ch === " ") continue;
      if (char.ch === "·" && index > 0) {
        while (index + 1 < chars.length && chars[index + 1]!.ch === " ") index += 1;
        continue;
      }
    }
    line.push(char);
    lineWidth += char.width;
  }
  trimTail(line);
  lines.push(line);

  return lines.map(toSegments);
}

export function segmentsWidth(segments: StatusSegment[]): number {
  let width = 0;
  for (const segment of segments) {
    for (const ch of graphemes(segment.text)) width += clusterWidth(ch);
  }
  return width;
}

export function packSegments(
  blocks: StatusSegment[][],
  width: number,
  separator: StatusSegment[] = [{ text: " · " }],
): StatusSegment[][] {
  const limit = Math.max(1, width);
  const separatorWidth = segmentsWidth(separator);
  const lines: StatusSegment[][] = [];
  let line: StatusSegment[] = [];
  let lineWidth = 0;

  const flush = () => {
    if (line.length === 0) return;
    lines.push(line);
    line = [];
    lineWidth = 0;
  };

  for (const block of blocks) {
    const blockWidth = segmentsWidth(block);
    if (blockWidth === 0) continue;
    if (line.length > 0) {
      if (lineWidth + separatorWidth + blockWidth <= limit) {
        line = [...line, ...separator, ...block];
        lineWidth += separatorWidth + blockWidth;
        continue;
      }
      flush();
    }
    if (blockWidth <= limit) {
      line = [...block];
      lineWidth = blockWidth;
      continue;
    }
    const chunks = wrapSegments(block, limit);
    const tail = chunks.pop()!;
    lines.push(...chunks);
    line = tail;
    lineWidth = segmentsWidth(tail);
  }
  flush();

  return lines.length > 0 ? lines : [[]];
}
