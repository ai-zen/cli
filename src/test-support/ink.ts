/**
 * TUI 用例的渲染台面：真 ink 渲染 ＋ 三只假流（`stdout` / `stderr` / `stdin`），并把 ink 的两个等法交出来 ——
 * 每块屏上的 `view.waitUntilRenderFlush()` 与 `view.waitUntilExit()`，外加这一个用例的
 * {@link waitUntilRenderFlush}。
 *
 * 为什么不用 `ink-testing-library`：它那个 `render()` 只交回 `rerender / unmount / stdout / stderr /
 * stdin / frames / lastFrame`，把 ink 的实例收在自己肚子里 —— 于是用例拿不到 `waitUntilRenderFlush()`
 * （ink 7 的正式信号：先让出一个宏任务让 React 的 passive effect 跑完，再把这帧的待写冲出去），
 * 「等这一帧画完」只能靠 `setTimeout` 猜时长。三只假流照 `ink-testing-library@4.0.0` 原样来（几十行
 * EventEmitter，它没把这三只类导出来），别的一格不变。
 *
 * `debug: true` 沿用那条路子：ink 见 `debug` 就把合帧关掉（`renderThrottleMs = 0`），每一帧直接写进
 * `stdout.frames`。`exitOnCtrlC: false` 把 Ctrl+C 留给屏自己处理；`patchConsole: false` 不动 console。
 */
import { EventEmitter } from "node:events";

import { render as inkRender } from "ink";
import type { Instance } from "ink";
import type { ReactElement } from "react";

/** 假 stdout：一帧写进来就落在 `frames` 里（列数固定 100，与 `ink-testing-library` 那一格同） */
class Stdout extends EventEmitter {
  get columns(): number {
    return 100;
  }
  readonly frames: string[] = [];
  private last: string | undefined;
  write = (frame: string): void => {
    this.frames.push(frame);
    this.last = frame;
  };
  lastFrame = (): string | undefined => this.last;
}

/** 假 stderr：与 {@link Stdout} 同一份形状（屏往 stderr 写的那几行） */
class Stderr extends EventEmitter {
  readonly frames: string[] = [];
  private last: string | undefined;
  write = (frame: string): void => {
    this.frames.push(frame);
    this.last = frame;
  };
  lastFrame = (): string | undefined => this.last;
}

/** 假 stdin：`write` 把一串键当 `data` 喂进去（`useInput` 就是从这儿读的） */
class Stdin extends EventEmitter {
  isTTY: boolean;
  data: string | null = null;
  constructor(options: { isTTY?: boolean } = {}) {
    super();
    this.isTTY = options.isTTY ?? true;
  }
  write = (data: string): void => {
    this.data = data;
    this.emit("readable");
    this.emit("data", data);
  };
  setEncoding(): void {}
  setRawMode(): void {}
  resume(): void {}
  pause(): void {}
  ref(): void {}
  unref(): void {}
  read = (): string | null => {
    const { data } = this;
    this.data = null;
    return data;
  };
}

export interface Rendered {
  readonly rerender: Instance["rerender"];
  readonly unmount: Instance["unmount"];
  readonly cleanup: Instance["cleanup"];
  readonly stdout: Stdout;
  readonly stderr: Stderr;
  readonly stdin: Stdin;
  /** 写到 `stdout` 的每一帧（与 `stdout.frames` 是同一份） */
  readonly frames: string[];
  readonly lastFrame: () => string | undefined;
  /**
   * 等这一块屏把这一帧冲出去：ink 先让出一个宏任务（React 的 passive effect 在那儿跑完 —— `useInput`
   * 的订阅也是在哪儿装上的），再把这帧的待写冲掉。
   */
  readonly waitUntilRenderFlush: () => Promise<void>;
  /** 屏退出去（`unmount` / `exit`）那一刻才解开 */
  readonly waitUntilExit: () => Promise<unknown>;
}

/** 这一份文件里还挂着的那些屏：{@link waitUntilRenderFlush} 逐个等它们 */
const mounted = new Set<() => Promise<void>>();

/**
 * 等这一个用例挂着的屏把这一帧都冲出去（逐个走 ink 的 `waitUntilRenderFlush()`）。
 *
 * 与 `view.waitUntilRenderFlush()` 同一件事；这一格是给「一次只挂一块屏、用例只拿到 destructure 出来的
 * 那几格」的用法（`mount()` 交回的那一份里也有 `waitUntilRenderFlush`）。屏 `unmount()` 之后自己摘掉。
 */
export async function waitUntilRenderFlush(): Promise<void> {
  await Promise.all([...mounted].map((one) => one()));
}

/** 真渲染一棵树：交回三只假流、`frames` / `lastFrame`，以及 ink 的两个等法 */
export function render(tree: ReactElement): Rendered {
  const stdout = new Stdout();
  const stderr = new Stderr();
  const stdin = new Stdin();
  const instance = inkRender(tree, {
    stdout: stdout as never,
    stderr: stderr as never,
    stdin: stdin as never,
    debug: true,
    exitOnCtrlC: false,
    patchConsole: false,
  });
  const flush = (): Promise<void> => instance.waitUntilRenderFlush();
  mounted.add(flush);
  return {
    rerender: instance.rerender,
    unmount: () => {
      mounted.delete(flush);
      instance.unmount();
    },
    cleanup: instance.cleanup,
    stdout,
    stderr,
    stdin,
    frames: stdout.frames,
    lastFrame: stdout.lastFrame,
    waitUntilRenderFlush: flush,
    waitUntilExit: instance.waitUntilExit,
  };
}
