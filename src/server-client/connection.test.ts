import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathsFor } from "@ai-zen/agents-sdk";
import type { TRPCWebSocketClient } from "@ai-zen/agents-sdk/server-client";
import { describe, expect, it } from "vitest";

import { handshakeOf, watchGone, watchLocalHostFile } from "./connection.js";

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

describe("握手：宿主的自述拿不到也不拦连接", () => {
  const connectedWith = (query: () => Promise<unknown>, closes: number[] = []) =>
    ({
      client: { host: { initialize: { query } } },
      gone: false,
      close: async () => void closes.push(1),
      watchLoss: () => () => {},
    }) as unknown as Parameters<typeof handshakeOf>[0];

  it("握手答上来了：模块、过程、版本、是否本机拉起的那一台都照拿", async () => {
    const handshake = await handshakeOf(
      connectedWith(async () => ({
        modules: ["mcp"],
        procedures: ["host.initialize"],
        versions: { host: "1.2.3", sdk: "1", core: "1" },
        launcher: true,
      })),
    );

    expect(handshake).toEqual({
      modules: ["mcp"],
      procedures: ["host.initialize"],
      version: "1.2.3",
      launcher: true,
    });
  });

  it("握手失败（宿主旧了、字段不对、版本不在兼容范围）：那条连接不关，自述留空并记下原话", async () => {
    const closes: number[] = [];
    const handshake = await handshakeOf(
      connectedWith(async () => {
        throw new Error("Expected literal 1, received 2");
      }, closes),
    );

    expect(handshake.modules).toEqual([]);
    expect(handshake.procedures).toEqual([]);
    expect(handshake.version).toBe("unknown");
    expect(handshake.launcher).toBeUndefined();
    expect(handshake.error).toContain("Expected literal 1");
    expect(closes).toEqual([]);
  });
});

function writeHostFileAt(file: string, pid: number, url: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify({
      pid,
      url,
      version: "0.0.0-test",
      dataRoot: dirname(file),
      started_at: new Date().toISOString(),
    }),
    "utf8",
  );
}

const sleepUntil = async (check: () => boolean, timeoutMs = 1_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await sleep(10);
  }
};

describe("watchLocalHostFile：本地宿主换了地址或 pid 就报一声", () => {
  it("文件没变：不报", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aiz-host-watch-"));
    try {
      const paths = pathsFor(dir);
      writeHostFileAt(paths.hostFile, process.pid, "ws://127.0.0.1:1111");
      const seen: string[] = [];
      const stop = watchLocalHostFile(
        paths,
        "ws://127.0.0.1:1111",
        (reason) => {
          seen.push(reason);
        },
        { pollMs: 10 },
      );
      await sleep(60);
      stop();
      expect(seen).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("地址变了（换了端口重启）：报 changed，且只报一次", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aiz-host-watch-"));
    try {
      const paths = pathsFor(dir);
      writeHostFileAt(paths.hostFile, process.pid, "ws://127.0.0.1:1111");
      const seen: string[] = [];
      const stop = watchLocalHostFile(
        paths,
        "ws://127.0.0.1:1111",
        (reason) => {
          seen.push(reason);
        },
        { pollMs: 10 },
      );
      writeHostFileAt(paths.hostFile, process.pid, "ws://127.0.0.1:2222");
      await sleepUntil(() => seen.length > 0);
      await sleep(50);
      stop();
      expect(seen).toEqual(["changed"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("地址没变但 pid 换了（同端口重启）：也报 changed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aiz-host-watch-"));
    try {
      const paths = pathsFor(dir);
      writeHostFileAt(paths.hostFile, process.pid, "ws://127.0.0.1:1111");
      const seen: string[] = [];
      const stop = watchLocalHostFile(
        paths,
        "ws://127.0.0.1:1111",
        (reason) => {
          seen.push(reason);
        },
        { pollMs: 10 },
      );
      writeHostFileAt(paths.hostFile, process.pid + 1, "ws://127.0.0.1:1111");
      await sleepUntil(() => seen.length > 0);
      stop();
      expect(seen).toEqual(["changed"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("宿主进程没了（pid 不在了）：报 gone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aiz-host-watch-"));
    try {
      const paths = pathsFor(dir);
      writeHostFileAt(paths.hostFile, process.pid, "ws://127.0.0.1:1111");
      const seen: string[] = [];
      const stop = watchLocalHostFile(
        paths,
        "ws://127.0.0.1:1111",
        (reason) => {
          seen.push(reason);
        },
        { pollMs: 10, isAlive: () => false },
      );
      await sleepUntil(() => seen.length > 0);
      stop();
      expect(seen).toEqual(["gone"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
