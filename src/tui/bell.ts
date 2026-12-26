export const BELL = "\u0007";

export const BELL_IDLE_MS = 10_000;

interface BellStream {
  readonly isTTY?: boolean;
  write(text: string): unknown;
}

export function ringBell(stream: BellStream = process.stdout): boolean {
  if (stream.isTTY !== true) return false;
  stream.write(BELL);
  return true;
}
