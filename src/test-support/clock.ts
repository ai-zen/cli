export interface BenchClock {
  readonly now: () => number;
  wait(ms: number): Promise<void>;
}

export const benchClock: BenchClock = {
  now: () => Date.now(),
  wait: async (ms) => {
    await new Promise((done) => setTimeout(done, ms));
  },
};

export async function until(
  check: () => boolean,
  what: string,
  timeoutMs = 8_000,
  pollMs = 5,
  clock: BenchClock = benchClock,
): Promise<void> {
  const deadline = clock.now() + timeoutMs;
  for (;;) {
    if (check()) return;
    if (clock.now() > deadline)
      throw new Error(`timed out waiting for ${what} (limit ${timeoutMs}ms)`);
    await clock.wait(pollMs);
  }
}
