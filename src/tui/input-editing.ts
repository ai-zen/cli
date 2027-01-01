import { graphemes } from "./text.js";

export interface EditState {
  text: string;
  cursor: number;
}

export function clampCursor(chars: readonly string[], cursor: number): number {
  return Math.max(0, Math.min(cursor, chars.length));
}

export function deleteToPrevWhitespace(text: string, cursor: number): EditState {
  const chars = graphemes(text);
  const cp = clampCursor(chars, cursor);
  let from = cp;
  while (from > 0 && /\s/.test(chars[from - 1])) from -= 1;
  while (from > 0 && !/\s/.test(chars[from - 1])) from -= 1;
  return {
    text: chars.slice(0, from).join("") + chars.slice(cp).join(""),
    cursor: from,
  };
}

export function killedText(before: string, after: string): string {
  const a = graphemes(before);
  const b = graphemes(after);
  let prefix = 0;
  while (prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix])
    suffix += 1;
  return a.slice(prefix, a.length - suffix).join("");
}

export const KILL_RING_SIZE = 5;

export function pushKill(ring: string[], killed: string, limit = KILL_RING_SIZE): string[] {
  if (!killed) return ring;
  if (ring[0] === killed) return ring;
  return [killed, ...ring].slice(0, limit);
}

export function killAt(ring: string[], index: number): string | undefined {
  if (index < 0 || index >= ring.length) return undefined;
  return ring[index];
}

export const UNDO_LIMIT = 100;

export function pushUndo(stack: EditState[], state: EditState, limit = UNDO_LIMIT): EditState[] {
  const top = stack[stack.length - 1];
  if (top && top.text === state.text && top.cursor === state.cursor) return stack;
  return [...stack, state].slice(-limit);
}

export function popUndo(stack: EditState[]): { state: EditState; rest: EditState[] } | null {
  if (stack.length === 0) return null;
  return { state: stack[stack.length - 1], rest: stack.slice(0, -1) };
}
