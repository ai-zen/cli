import { parseHex, toHex, type ThemeDetection, type ThemeName } from "./theme.js";

const TERMINAL_BG_QUERY = "\u001b]11;?\u0007";
const OSC11_REPLY = /\u001b\]11;([^\u0007\u001b]*)(?:\u0007|\u001b\\)/;
const OSC11_HEADER = "\u001b]11;";
const RGB_BODY = /^rgb:([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})$/;
const MAX_PENDING = 128;
const DEFAULT_TIMEOUT_MS = 80;

function channel(hex: string): number {
  const value = Number.parseInt(hex, 16);
  return hex.length > 2 ? Math.round(value / 257) : value;
}

function rgbOfBody(body: string): string | undefined {
  const match = RGB_BODY.exec(body);
  if (!match) return undefined;
  return toHex([channel(match[1]!), channel(match[2]!), channel(match[3]!)]);
}

export function parseTerminalBackground(text: string): string | undefined {
  const match = OSC11_REPLY.exec(text);
  return match ? rgbOfBody(match[1]!) : undefined;
}

export function themeOfBackground(hex: string): ThemeName {
  const [r, g, b] = parseHex(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b <= 128 ? "dark" : "light";
}

const ANSI_16: readonly [number, number, number][] = [
  [0, 0, 0],
  [128, 0, 0],
  [0, 128, 0],
  [128, 128, 0],
  [0, 0, 128],
  [128, 0, 128],
  [0, 128, 128],
  [192, 192, 192],
  [128, 128, 128],
  [255, 0, 0],
  [0, 255, 0],
  [255, 255, 0],
  [0, 0, 255],
  [255, 0, 255],
  [0, 255, 255],
  [255, 255, 255],
];

function xtermRgb(index: number): [number, number, number] {
  if (index < 16) return ANSI_16[index]!;
  if (index < 232) {
    const levels = [0, 95, 135, 175, 215, 255];
    const n = index - 16;
    return [levels[Math.floor(n / 36)]!, levels[Math.floor(n / 6) % 6]!, levels[n % 6]!];
  }
  const gray = 8 + (index - 232) * 10;
  return [gray, gray, gray];
}

export function themeOfColorFgBg(value: string | undefined): ThemeName | undefined {
  if (value === undefined) return undefined;
  const raw = value.split(";").at(-1)?.trim();
  if (raw === undefined || !/^\d+$/.test(raw)) return undefined;
  const index = Number(raw);
  if (index > 255) return undefined;
  return themeOfBackground(toHex(xtermRgb(index)));
}

function isPartialReply(input: string): boolean {
  if (input.startsWith(OSC11_HEADER)) {
    const body = input.slice(OSC11_HEADER.length);
    if (body.includes("\u0007") || body.includes("\u001b\\")) return false;
    if (body.includes("\u001b")) return body.endsWith("\u001b");
    return input.length <= OSC11_HEADER.length + MAX_PENDING;
  }
  return input.length >= 2 && input.length < OSC11_HEADER.length && OSC11_HEADER.startsWith(input);
}

export class TerminalReplyFilter {
  private pending = "";
  private output = "";
  private background: string | undefined;

  feed(chunk: string): void {
    let input = this.pending + chunk;
    this.pending = "";
    let output = "";
    while (input.length > 0) {
      const esc = input.indexOf("\u001b");
      if (esc < 0) {
        output += input;
        break;
      }
      if (esc > 0) {
        output += input.slice(0, esc);
        input = input.slice(esc);
      }
      if (input.length === 1) {
        output += input;
        break;
      }
      const match = OSC11_REPLY.exec(input);
      if (match !== null && match.index === 0) {
        const background = rgbOfBody(match[1]!);
        if (background !== undefined) this.background = background;
        input = input.slice(match[0].length);
        continue;
      }
      if (isPartialReply(input)) {
        this.pending = input;
        break;
      }
      output += input[0]!;
      input = input.slice(1);
    }
    this.output += output;
  }

  read(): string | undefined {
    if (this.output === "") return undefined;
    const out = this.output;
    this.output = "";
    return out;
  }

  takeBackground(): string | undefined {
    const background = this.background;
    this.background = undefined;
    return background;
  }

  hasPending(): boolean {
    return this.pending !== "";
  }
}

type ReadMethod = NodeJS.ReadStream["read"];

export function installTerminalReplyFilter(
  stdin: NodeJS.ReadStream,
  filter: TerminalReplyFilter,
): () => void {
  const original = stdin.read.bind(stdin) as ReadMethod;
  const patched = ((size?: number): string | Buffer | null => {
    const queued = filter.read();
    if (queued !== undefined) return queued;
    for (;;) {
      const chunk = original(size);
      if (chunk === null) return null;
      filter.feed(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
      const ready = filter.read();
      if (ready !== undefined) return ready;
    }
  }) as ReadMethod;
  (stdin as { read: ReadMethod }).read = patched;
  return () => {
    if ((stdin as { read: ReadMethod }).read === patched) {
      (stdin as { read: ReadMethod }).read = original;
    }
  };
}

interface TerminalBackgroundProbe {
  stdin?: NodeJS.ReadStream;
  stdout?: NodeJS.WriteStream;
  timeoutMs?: number;
  filter?: TerminalReplyFilter;
}

export function queryTerminalBackground(
  options: TerminalBackgroundProbe = {},
): Promise<string | undefined> {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (stdin.isTTY !== true || stdout.isTTY !== true) return Promise.resolve(undefined);
  const filter = options.filter ?? new TerminalReplyFilter();

  return new Promise((resolve) => {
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
      filter.feed(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
      const found = filter.takeBackground();
      if (found !== undefined) return finish(found);
      if (!filter.hasPending()) finish(undefined);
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

interface TerminalThemeOptions extends TerminalBackgroundProbe {
  env?: NodeJS.ProcessEnv;
}

export async function detectTerminalTheme(
  options: TerminalThemeOptions = {},
): Promise<ThemeDetection> {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  if (stdin.isTTY !== true || stdout.isTTY !== true) return { mode: "dark" };
  const background = await queryTerminalBackground(options);
  if (background !== undefined) {
    return { mode: themeOfBackground(background), background };
  }
  const env = options.env ?? process.env;
  const fromEnv = themeOfColorFgBg(env.COLORFGBG);
  return fromEnv === undefined ? { mode: "dark" } : { mode: fromEnv };
}
