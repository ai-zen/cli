/**
 * 用例台面那一格钟，以及「等到某一格成立」那一个环。
 *
 * 十几份用例各写过一份 `until`（`const deadline = Date.now() + timeoutMs` 那个形状）：判据是同一条，
 * 抄了十几遍 —— 谁把轮询改成别的东西、谁给 `openHost` 注一格钟，其余的照旧。这一份把那两件各收成一
 * 处，用例从同一格钟上读时间。
 *
 * 钟是**一个对象**、不是一格 `() => number`：{@link until} 是「读钟 → 到点就抛 → 否则等一会儿」的环，
 * 那两半要是从两处来，往里面塞一格不动的钟就真会死循环 —— deadline 永远不走，用例卡在那里，报的却是
 * 什么都没发生。绑在一个对象上，`wait` 走多久 `now` 就跟着走多久；换成假的那一格，推时间的是它自己的
 * `wait`，不可能只推一半。
 *
 * 交给 `openHost` 的那一格 `now`（`server-client/connection.ts` 的 `OpenHostOptions.now`）就是这个对象
 * 的 `now`：连接那一层只在断线那一刻读一次，不参与任何等待，所以给那一处一格固定的值不会把谁挂住。
 */
export interface BenchClock {
  /** 读此刻（毫秒） */
  readonly now: () => number;
  /** 等一会儿：{@link until} 的每一转都走它 */
  wait(ms: number): Promise<void>;
}

/** 台面缺省那一格：真时间。不注入的用例走的就是它，行为与从前逐格相同 */
export const benchClock: BenchClock = {
  now: () => Date.now(),
  wait: async (ms) => {
    await new Promise((done) => setTimeout(done, ms));
  },
};

/**
 * 等到 `check()` 成立就返回；到上界还没成立就抛一句说清「等的是什么」（不然失败的只是那条迟到的断言）。
 *
 * 上限是**失败上限**，不是等待时长：它不会为了等一件事先睡够这么久。轮询而不是「睡够 4ms」也是这个
 * 道理 —— 后者是赌时间够久，而这里要的是「真的发生了」。上限与每一转的等待都从台面那一格钟取，缺省
 * 真时间 —— 见 {@link BenchClock} 那一格为什么必须两半同源。
 */
export async function until(
  check: () => boolean,
  what: string,
  timeoutMs = 8_000,
  // 5 ms 而不是 20：这一转只决定「多久再看一眼」。按键与换屏的落定等的是台面的渲染信号
  // （`test-support/ink.ts` 的 `waitUntilRenderFlush`），不靠这一转的时长 —— 20 ms 那会儿是按「睡够一帧」配的。
  pollMs = 5,
  clock: BenchClock = benchClock,
): Promise<void> {
  const deadline = clock.now() + timeoutMs;
  for (;;) {
    if (check()) return;
    if (clock.now() > deadline) throw new Error(`等不到：${what}（上限 ${timeoutMs}ms）`);
    await clock.wait(pollMs);
  }
}
