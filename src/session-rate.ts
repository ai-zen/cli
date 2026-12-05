export const LIVE_WINDOW_MS = 2000;

export const MIN_SPAN_MS = 400;

const CJK = /[\u2e80-\u9fff\u3000-\u303f\uff00-\uffef\uac00-\ud7af]/;

export function estimateTokens(text: string): number {
  if (!text) return 0;
  let tokens = 0;
  for (const char of text) {
    if (/\s/.test(char)) tokens += 0.1;
    else tokens += CJK.test(char) ? 0.7 : 0.25;
  }
  return tokens;
}

export interface RateSample {
  live: number | null;
  average: number | null;
  running: boolean;
}

export const IDLE_RATE: RateSample = { live: null, average: null, running: false };

interface Sample {
  t: number;
  tokens: number;
}

export class TokenRateMeter {
  private samples: Sample[] = [];
  private estimated = 0;
  private exact = 0;
  private startedAt: number | null = null;
  private firstOutputAt: number | null = null;
  private lastOutputAt: number | null = null;
  private finished = false;
  private averageValue: number | null = null;

  begin(now: number = Date.now()): void {
    this.samples = [];
    this.estimated = 0;
    this.exact = 0;
    this.startedAt = now;
    this.firstOutputAt = null;
    this.lastOutputAt = null;
    this.finished = false;
    this.averageValue = null;
  }

  addDelta(text: string, now: number = Date.now()): void {
    const tokens = estimateTokens(text);
    if (tokens <= 0) return;
    if (this.startedAt == null) this.begin(now);
    this.estimated += tokens;
    this.firstOutputAt ??= now;
    this.lastOutputAt = now;
    this.samples.push({ t: now, tokens: this.estimated });
    this.trim(now);
  }

  setExact(completionTokens: number | undefined | null): void {
    if (typeof completionTokens !== "number" || !Number.isFinite(completionTokens)) return;
    if (completionTokens < 0) return;
    this.exact = completionTokens;
  }

  finish(now: number = Date.now()): void {
    this.finished = true;
    const tokens = this.exact > 0 ? this.exact : this.estimated;
    const from = this.firstOutputAt ?? this.startedAt;
    const to = this.lastOutputAt ?? now;
    if (tokens <= 0 || from == null) {
      this.averageValue = null;
      return;
    }
    const spanMs = to - from;
    this.averageValue = spanMs >= MIN_SPAN_MS ? tokens / (spanMs / 1000) : null;
  }

  snapshot(now: number = Date.now()): RateSample {
    if (this.startedAt == null) return IDLE_RATE;
    if (this.finished) return { live: null, average: this.averageValue, running: false };
    return { live: this.liveRate(now), average: null, running: true };
  }

  reset(): void {
    this.samples = [];
    this.estimated = 0;
    this.exact = 0;
    this.startedAt = null;
    this.firstOutputAt = null;
    this.lastOutputAt = null;
    this.finished = false;
    this.averageValue = null;
  }

  private liveRate(now: number): number | null {
    if (this.samples.length === 0) return null;
    const from = this.firstOutputAt ?? this.startedAt!;
    const windowStart = Math.max(from, now - LIVE_WINDOW_MS);
    const spanMs = now - windowStart;
    if (spanMs < MIN_SPAN_MS) return null;

    let base = 0;
    for (const sample of this.samples) {
      if (sample.t <= windowStart) base = sample.tokens;
      else break;
    }
    return Math.max(0, this.estimated - base) / (spanMs / 1000);
  }

  private trim(now: number): void {
    const cutoff = now - LIVE_WINDOW_MS;
    let keepFrom = 0;
    for (let i = 0; i < this.samples.length; i += 1) {
      if (this.samples[i]!.t <= cutoff) keepFrom = i;
      else break;
    }
    if (keepFrom > 0) this.samples = this.samples.slice(keepFrom);
  }
}
