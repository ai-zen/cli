/**
 * 问一次终端自己的底色（OSC 11）。界面里那两层「块」的底色由它推出来 —— 跟终端同色系才不会像一张
 * 贴上去的纸（opencode 那套 `generateGrayScale` 的前提就是这个底色）。
 *
 * 只有真终端答得上来（xterm / kitty / iTerm2 / WezTerm / Windows Terminal 都答）。答不上来就等超时，
 * 退到 `theme.ts` 里那两个中性灰，不阻塞启动；不是 TTY 的（管道、CI）一句都不问。
 */
import { toHex } from "./theme.js";

export const TERMINAL_BG_QUERY = "\u001b]11;?\u0007";

const BG_REPLY = /\u001b\]11;rgb:([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})/;

/** 四位十六进制是 16 位色（`ffff`）、两位是 8 位色（`ff`）：两样都归一成 0–255 的通道值 */
function channel(hex: string): number {
  const value = Number.parseInt(hex, 16);
  return hex.length > 2 ? Math.round(value / 257) : value;
}

export function parseTerminalBackground(text: string): string | undefined {
  const match = BG_REPLY.exec(text);
  if (!match) return undefined;
  return toHex([channel(match[1]!), channel(match[2]!), channel(match[3]!)]);
}

export interface TerminalBackgroundProbe {
  stdin?: NodeJS.ReadStream;
  stdout?: NodeJS.WriteStream;
  timeoutMs?: number;
}

export function queryTerminalBackground(
  options: TerminalBackgroundProbe = {},
): Promise<string | undefined> {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const timeoutMs = options.timeoutMs ?? 60;
  if (stdin.isTTY !== true || stdout.isTTY !== true) return Promise.resolve(undefined);

  return new Promise((resolve) => {
    let buffer = "";
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const wasRaw = stdin.isRaw === true;

    const finish = (value: string | undefined): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      stdin.removeListener("data", onData);
      try {
        stdin.setRawMode?.(wasRaw);
      } catch {
        // 终端不认 setRawMode：那就更别指望它答 OSC 11 —— 照常收场
      }
      stdin.pause();
      resolve(value);
    };

    const onData = (chunk: Buffer | string): void => {
      buffer += chunk.toString();
      const found = parseTerminalBackground(buffer);
      if (found !== undefined) return finish(found);
      // 回的若不是查询答复（早按下的键）：立刻收场，别把它吃掉
      if (!buffer.startsWith("\u001b]11;")) finish(undefined);
    };

    timer = setTimeout(() => finish(undefined), timeoutMs);
    try {
      stdin.setRawMode?.(true);
    } catch {
      // 同上：设不成 raw 就当问不到
    }
    stdin.on("data", onData);
    stdin.resume();
    stdout.write(TERMINAL_BG_QUERY);
  });
}
