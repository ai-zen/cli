export const MOUSE_ENABLE = "\u001b[?1000h\u001b[?1006h";

export const MOUSE_DISABLE = "\u001b[?1000l\u001b[?1006l";

export const WHEEL_STEP = 3;

const SGR_MOUSE = /^(?:\u001b)?\[<(\d+);(\d+);(\d+)([Mm])$/;

const MODIFIER_BITS = 0b11100;

export interface WheelEvent {
  direction: -1 | 1;
  x: number;
  y: number;
}

export function isMouseSequence(input: string): boolean {
  return SGR_MOUSE.test(input);
}

export function parseWheel(input: string): WheelEvent | null {
  const match = SGR_MOUSE.exec(input);
  if (!match) return null;
  const code = Number(match[1]) & ~MODIFIER_BITS;
  if (code !== 64 && code !== 65) return null;
  return {
    direction: code === 64 ? -1 : 1,
    x: Number(match[2]),
    y: Number(match[3]),
  };
}

export function enableMouseTracking(stream: NodeJS.WriteStream = process.stdout): void {
  stream.write(MOUSE_ENABLE);
}

export function disableMouseTracking(stream: NodeJS.WriteStream = process.stdout): void {
  stream.write(MOUSE_DISABLE);
}
