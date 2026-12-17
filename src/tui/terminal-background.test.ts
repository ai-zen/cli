import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { parseTerminalBackground, queryTerminalBackground } from "./terminal-background.js";

class FakeStdin extends EventEmitter {
  isTTY: boolean;
  isRaw = false;
  constructor(isTTY = true) {
    super();
    this.isTTY = isTTY;
  }
  setRawMode(value: boolean): this {
    this.isRaw = value;
    return this;
  }
  resume(): this {
    return this;
  }
  pause(): this {
    return this;
  }
}

function fakeStdout(isTTY = true): { stream: NodeJS.WriteStream; written: string[] } {
  const written: string[] = [];
  const stream = {
    isTTY,
    write: (chunk: string): boolean => {
      written.push(chunk);
      return true;
    },
  } as unknown as NodeJS.WriteStream;
  return { stream, written };
}

describe("终端底色（OSC 11）", () => {
  it("四位十六进制（16 位色）归一成 8 位", () => {
    expect(parseTerminalBackground("\u001b]11;rgb:1e1e/1e1e/1e1e\u0007")).toBe("#1e1e1e");
    expect(parseTerminalBackground("\u001b]11;rgb:0d0d/1111/1616\u0007")).toBe("#0d1116");
  });

  it("两位十六进制也认；ST 收尾（\\x1b\\\\）也认", () => {
    expect(parseTerminalBackground("\u001b]11;rgb:1e/2d/3c\u001b\\")).toBe("#1e2d3c");
  });

  it("不是答复就不认（早到的按键、别家的序列）", () => {
    expect(parseTerminalBackground("a")).toBeUndefined();
    // OSC 10 问的是前景色，不是底色
    expect(parseTerminalBackground("\u001b]10;rgb:ffff/ffff/ffff\u0007")).toBeUndefined();
  });

  it("不是 TTY 时一句都不问", async () => {
    const { stream, written } = fakeStdout(false);
    const bg = await queryTerminalBackground({
      stdin: new FakeStdin(false) as unknown as NodeJS.ReadStream,
      stdout: stream,
      timeoutMs: 5,
    });
    expect(bg).toBeUndefined();
    expect(written).toHaveLength(0);
  });

  it("问到了就回那个颜色，并把 raw 状态还原", async () => {
    const stdin = new FakeStdin();
    const { stream, written } = fakeStdout();
    const pending = queryTerminalBackground({
      stdin: stdin as unknown as NodeJS.ReadStream,
      stdout: stream,
      timeoutMs: 50,
    });
    expect(written[0]).toBe("\u001b]11;?\u0007");
    expect(stdin.isRaw).toBe(true);
    stdin.emit("data", Buffer.from("\u001b]11;rgb:0d0d/1111/1616\u0007", "utf8"));
    expect(await pending).toBe("#0d1116");
    expect(stdin.isRaw).toBe(false);
  });

  it("答不上来就等到超时、回 undefined（不卡启动）", async () => {
    const bg = await queryTerminalBackground({
      stdin: new FakeStdin() as unknown as NodeJS.ReadStream,
      stdout: fakeStdout().stream,
      timeoutMs: 10,
    });
    expect(bg).toBeUndefined();
  });
});
