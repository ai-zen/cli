import { EventEmitter } from "node:events";

import { render as inkRender } from "ink";
import type { Instance } from "ink";
import type { ReactElement } from "react";

class Stdout extends EventEmitter {
  constructor(private readonly size: { columns?: number; rows?: number } = {}) {
    super();
  }
  get columns(): number {
    return this.size.columns ?? 100;
  }
  get rows(): number | undefined {
    return this.size.rows;
  }
  readonly frames: string[] = [];
  private last: string | undefined;
  write = (frame: string): void => {
    this.frames.push(frame);
    this.last = frame;
  };
  lastFrame = (): string | undefined => this.last;
}

class Stderr extends EventEmitter {
  readonly frames: string[] = [];
  private last: string | undefined;
  write = (frame: string): void => {
    this.frames.push(frame);
    this.last = frame;
  };
  lastFrame = (): string | undefined => this.last;
}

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
  readonly frames: string[];
  readonly lastFrame: () => string | undefined;
  readonly waitUntilRenderFlush: () => Promise<void>;
  readonly waitUntilExit: () => Promise<unknown>;
}

const mounted = new Set<() => Promise<void>>();

export async function waitUntilRenderFlush(): Promise<void> {
  await Promise.all([...mounted].map((one) => one()));
}

export function render(
  tree: ReactElement,
  options: { columns?: number; rows?: number } = {},
): Rendered {
  const stdout = new Stdout(options);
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
