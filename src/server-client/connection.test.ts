import type { TRPCWebSocketClient } from "@ai-zen/agents-sdk/server-client";
import { describe, expect, it } from "vitest";

import { watchGone } from "./connection.js";

type StateName = "idle" | "connecting" | "pending";

class FakeSocket {
  private readonly listeners: ((state: { state: StateName; error: null }) => void)[] = [];
  closes = 0;

  readonly connectionState = {
    subscribe: (observer: { next: (state: { state: StateName; error: null }) => void }) => {
      this.listeners.push(observer.next);
      return {
        unsubscribe: () => {
          const at = this.listeners.indexOf(observer.next);
          if (at >= 0) this.listeners.splice(at, 1);
        },
      };
    },
  };

  emit(state: StateName): void {
    for (const listener of [...this.listeners]) listener({ state, error: null });
  }

  close(): Promise<void> {
    this.closes += 1;
    return Promise.resolve();
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function watch(socket: FakeSocket): { seen: boolean[]; stop: () => void } {
  const seen: boolean[] = [];
  const stop = watchGone(
    socket as unknown as Pick<TRPCWebSocketClient, "connectionState" | "close">,
    40,
    (gone) => seen.push(gone),
  );
  return { seen, stop };
}

describe("watchGone：断了多久才判死", () => {
  it("pending 里冒出来的 connecting 短于阈值：不判死，也不关 socket", async () => {
    const socket = new FakeSocket();
    const { seen } = watch(socket);

    socket.emit("connecting");
    await sleep(10);
    socket.emit("pending");
    await sleep(60);

    expect(seen).toEqual([]);
    expect(socket.closes).toBe(0);
  });

  it("一直连不上：到点判死一次、关一次 socket，挂着的调用才能当场收场", async () => {
    const socket = new FakeSocket();
    const { seen } = watch(socket);

    socket.emit("connecting");
    await sleep(80);

    expect(seen).toEqual([true]);
    expect(socket.closes).toBe(1);
  });

  it("判死后宿主回来：判死撤销，之后断线也是到点才关，不再见一条掐一条", async () => {
    const socket = new FakeSocket();
    const { seen } = watch(socket);

    socket.emit("connecting");
    await sleep(80);
    expect(seen).toEqual([true]);

    socket.emit("pending");
    expect(seen).toEqual([true, false]);
    expect(socket.closes).toBe(1);

    socket.emit("connecting");
    await sleep(80);
    expect(seen).toEqual([true, false, true]);
    expect(socket.closes).toBe(2);
  });

  it("自己关掉之后停在 idle：不算断了，不再计时也不关", async () => {
    const socket = new FakeSocket();
    const { seen } = watch(socket);

    socket.emit("connecting");
    await sleep(80);
    socket.emit("idle");
    await sleep(80);

    expect(seen).toEqual([true]);
    expect(socket.closes).toBe(1);
  });

  it("stop 之后：状态再怎么变都不理会", async () => {
    const socket = new FakeSocket();
    const { seen, stop } = watch(socket);

    stop();
    socket.emit("connecting");
    await sleep(80);

    expect(seen).toEqual([]);
    expect(socket.closes).toBe(0);
  });
});
