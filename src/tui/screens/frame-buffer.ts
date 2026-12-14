export const STREAM_FRAME_MS = 60;

export class FrameBuffer<T> {
  private pending: T[] = [];
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly onFlush: (items: T[]) => void,
    private readonly delayMs: number = STREAM_FRAME_MS,
  ) {}

  push(item: T, immediate = false): void {
    this.pending.push(item);
    if (immediate) {
      this.flushNow();
      return;
    }
    if (this.timer == null) {
      this.timer = setTimeout(() => this.flushNow(), this.delayMs);
      this.timer.unref?.();
    }
  }

  flushNow(): void {
    if (this.timer != null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.pending.length === 0) return;
    const items = this.pending.splice(0, this.pending.length);
    this.onFlush(items);
  }

  dispose(): void {
    if (this.timer != null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pending.length = 0;
  }
}
