import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import {
  detectTerminalTheme,
  installTerminalReplyFilter,
  queryTerminalBackground,
  TerminalReplyFilter,
  themeOfBackground,
  themeOfColorFgBg,
} from "./terminal-background.js";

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

class FakeReadableStdin extends FakeStdin {
  private readonly pending: (string | Buffer)[] = [];

  push(chunk: string | Buffer): void {
    this.pending.push(chunk);
  }

  read(): string | Buffer | null {
    return this.pending.shift() ?? null;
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

const parseTerminalBackground = (text: string): string | undefined => {
  const filter = new TerminalReplyFilter();
  filter.feed(text);
  return filter.takeBackground();
};

describe("终端底色（OSC 11）", () => {
  it("四位十六进制（16 位色）归一成 8 位", () => {
    expect(parseTerminalBackground("\u001b]11;rgb:1e1e/1e1e/1e1e\u0007")).toBe("#1e1e1e");
    expect(parseTerminalBackground("\u001b]11;rgb:0d0d/1111/1616\u0007")).toBe("#0d1116");
  });

  it("两位十六进制也认；ST 收尾（\\x1b\\\\）也认", () => {
    expect(parseTerminalBackground("\u001b]11;rgb:1e/2d/3c\u001b\\")).toBe("#1e2d3c");
  });

  it("不是完整答复就不认（缺收尾、早到的按键、别家的序列）", () => {
    expect(parseTerminalBackground("a")).toBeUndefined();
    expect(parseTerminalBackground("\u001b]11;rgb:1e/2d/3c")).toBeUndefined();
    expect(parseTerminalBackground("\u001b]10;rgb:ffff/ffff/ffff\u0007")).toBeUndefined();
    expect(parseTerminalBackground("\u001b]11;#ffffff\u0007")).toBeUndefined();
  });

  it("按亮度分成深色 / 浅色背景", () => {
    expect(themeOfBackground("#1e1e1e")).toBe("dark");
    expect(themeOfBackground("#0d1116")).toBe("dark");
    expect(themeOfBackground("#ffffff")).toBe("light");
    expect(themeOfBackground("#f5f0e1")).toBe("light");
  });

  it("COLORFGBG 取最后一格当背景色号（含 256 色）；非法值不认", () => {
    expect(themeOfColorFgBg("15;0")).toBe("dark");
    expect(themeOfColorFgBg("0;15")).toBe("light");
    expect(themeOfColorFgBg("0;7")).toBe("light");
    expect(themeOfColorFgBg("0;8")).toBe("dark");
    expect(themeOfColorFgBg("0;231")).toBe("light");
    expect(themeOfColorFgBg("0;232")).toBe("dark");
    expect(themeOfColorFgBg("0;999")).toBeUndefined();
    expect(themeOfColorFgBg("0;default")).toBeUndefined();
    expect(themeOfColorFgBg(undefined)).toBeUndefined();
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

  it("答复被拆成多块也能拼回来", async () => {
    const stdin = new FakeStdin();
    const pending = queryTerminalBackground({
      stdin: stdin as unknown as NodeJS.ReadStream,
      stdout: fakeStdout().stream,
      timeoutMs: 50,
    });
    stdin.emit("data", Buffer.from("\u001b]11;rgb:0d0d/", "utf8"));
    expect(stdin.isRaw).toBe(true);
    stdin.emit("data", Buffer.from("1111/1616\u0007", "utf8"));
    expect(await pending).toBe("#0d1116");
  });

  it("答不上来就等到超时、回 undefined（不卡启动）", async () => {
    const bg = await queryTerminalBackground({
      stdin: new FakeStdin() as unknown as NodeJS.ReadStream,
      stdout: fakeStdout().stream,
      timeoutMs: 10,
    });
    expect(bg).toBeUndefined();
  });

  it("查询期间早按的键立刻收场，并留在过滤器里还给输入层", async () => {
    const stdin = new FakeStdin();
    const filter = new TerminalReplyFilter();
    const pending = queryTerminalBackground({
      stdin: stdin as unknown as NodeJS.ReadStream,
      stdout: fakeStdout().stream,
      filter,
      timeoutMs: 50,
    });
    stdin.emit("data", Buffer.from("a", "utf8"));
    expect(await pending).toBeUndefined();
    expect(filter.read()).toBe("a");
  });
});

describe("终端应答过滤（不许漏进输入草稿）", () => {
  it("整段进来：删掉 OSC 11 答复，前后文字照留", () => {
    const filter = new TerminalReplyFilter();
    filter.feed("前文\u001b]11;rgb:1e1e/1e1e/1e1e\u0007后文");
    expect(filter.read()).toBe("前文后文");
    expect(filter.takeBackground()).toBe("#1e1e1e");
    expect(filter.hasPending()).toBe(false);
  });

  it("答复拆成任意两段：第二段到齐才放行，既不漏也无剩余", () => {
    const filter = new TerminalReplyFilter();
    filter.feed("前\u001b]11;rgb:1e1e/");
    expect(filter.read()).toBe("前");
    expect(filter.hasPending()).toBe(true);
    filter.feed("1e1e/1e1e\u0007后");
    expect(filter.read()).toBe("后");
    expect(filter.takeBackground()).toBe("#1e1e1e");
    expect(filter.hasPending()).toBe(false);
  });

  it("ST 收尾、非法格式的 OSC 11 答复也删掉，不解析成颜色", () => {
    const filter = new TerminalReplyFilter();
    filter.feed("a\u001b]11;#ffffff\u0007b");
    expect(filter.read()).toBe("ab");
    expect(filter.takeBackground()).toBeUndefined();
  });

  it("普通 Esc 与普通 CSI 序列不当成答复扣着", () => {
    const filter = new TerminalReplyFilter();
    filter.feed("\u001b");
    expect(filter.read()).toBe("\u001b");
    expect(filter.hasPending()).toBe(false);
    filter.feed("\u001b[");
    expect(filter.read()).toBe("\u001b[");
  });

  it("安装到 stdin.read 上：答复永远读不到，用户文本照常读出（含超时后才到的答复）", async () => {
    const stdin = new FakeReadableStdin();
    const filter = new TerminalReplyFilter();
    const restore = installTerminalReplyFilter(stdin as unknown as NodeJS.ReadStream, filter);
    const pending = queryTerminalBackground({
      stdin: stdin as unknown as NodeJS.ReadStream,
      stdout: fakeStdout().stream,
      filter,
      timeoutMs: 5,
    });
    expect(await pending).toBeUndefined();
    stdin.push("\u001b]11;rgb:ffff/ffff/ffff\u0007");
    expect(stdin.read()).toBeNull();
    stdin.push("hello");
    expect(stdin.read()).toBe("hello");
    restore();
    stdin.push("plain");
    expect(stdin.read()).toBe("plain");
  });

  it("超时那一瞬间只收到半截答复：剩下的到齐后整段丢掉，紧跟的文字照常放行", async () => {
    const stdin = new FakeReadableStdin();
    const filter = new TerminalReplyFilter();
    const restore = installTerminalReplyFilter(stdin as unknown as NodeJS.ReadStream, filter);
    const pending = queryTerminalBackground({
      stdin: stdin as unknown as NodeJS.ReadStream,
      stdout: fakeStdout().stream,
      filter,
      timeoutMs: 5,
    });
    stdin.emit("data", Buffer.from("\u001b]11;rgb:0d0d/", "utf8"));
    expect(await pending).toBeUndefined();
    stdin.push("1111/1616\u0007hello");
    expect(stdin.read()).toBe("hello");
    restore();
  });
});

describe("detectTerminalTheme（背景识别优先级）", () => {
  it("OSC 11 答复压过 COLORFGBG 环境变量", async () => {
    const stdin = new FakeStdin();
    const pending = detectTerminalTheme({
      env: { COLORFGBG: "0;15" },
      stdin: stdin as unknown as NodeJS.ReadStream,
      stdout: fakeStdout().stream,
      timeoutMs: 50,
    });
    stdin.emit("data", Buffer.from("\u001b]11;rgb:1e1e/1e1e/1e1e\u0007", "utf8"));
    expect(await pending).toEqual({ mode: "dark", background: "#1e1e1e" });
  });

  it("TTY 上等不到答复时用 COLORFGBG 兜底", async () => {
    const detected = await detectTerminalTheme({
      env: { COLORFGBG: "0;15" },
      stdin: new FakeStdin() as unknown as NodeJS.ReadStream,
      stdout: fakeStdout().stream,
      timeoutMs: 5,
    });
    expect(detected).toEqual({ mode: "light" });
  });

  it("非 TTY：不看 OSC 也不看环境变量，直接默认深色", async () => {
    const detected = await detectTerminalTheme({
      env: { COLORFGBG: "0;15" },
      stdin: new FakeStdin(false) as unknown as NodeJS.ReadStream,
      stdout: fakeStdout(false).stream,
    });
    expect(detected).toEqual({ mode: "dark" });
  });

  it("什么都没有时退回深色", async () => {
    const detected = await detectTerminalTheme({
      env: {},
      stdin: new FakeStdin() as unknown as NodeJS.ReadStream,
      stdout: fakeStdout().stream,
      timeoutMs: 5,
    });
    expect(detected).toEqual({ mode: "dark" });
  });
});
