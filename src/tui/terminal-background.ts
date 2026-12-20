import { toHex } from "./theme.js";

const TERMINAL_BG_QUERY = "\u001b]11;?\u0007";

const BG_REPLY = /\u001b\]11;rgb:([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})/;

function channel(hex: string): number {
  const value = Number.parseInt(hex, 16);
  return hex.length > 2 ? Math.round(value / 257) : value;
}

export function parseTerminalBackground(text: string): string | undefined {
  const match = BG_REPLY.exec(text);
  if (!match) return undefined;
  return toHex([channel(match[1]!), channel(match[2]!), channel(match[3]!)]);
}

interface TerminalBackgroundProbe {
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
      } catch {}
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
    } catch {}
    stdin.on("data", onData);
    stdin.resume();
    stdout.write(TERMINAL_BG_QUERY);
  });
}
