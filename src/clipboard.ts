import { execFile } from "node:child_process";

export interface ClipboardImage {
  base64: string;
  mime: string;
}

type ClipboardImageResult =
  | { kind: "image"; image: ClipboardImage }
  | { kind: "too-large"; bytes: number }
  | { kind: "none" };

export const MAX_CLIPBOARD_IMAGE_BYTES = 4 * 1024 * 1024;

export const MAX_CLIPBOARD_TEXT_BYTES = 256 * 1024;
const CMD_TIMEOUT_MS = 3000;
const MAX_STDOUT_BYTES = 64 * 1024 * 1024;

export interface ClipboardDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  run?: (cmd: string, args: string[]) => Promise<Buffer | null>;
}

function defaultRun(cmd: string, args: string[]): Promise<Buffer | null> {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { timeout: CMD_TIMEOUT_MS, maxBuffer: MAX_STDOUT_BYTES, encoding: "buffer" },
      (error, stdout) => resolve(error ? null : (stdout as Buffer)),
    );
  });
}

interface ClipboardEnv {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly run: (cmd: string, args: string[]) => Promise<Buffer | null>;
}

function clipboardEnvOf(deps: ClipboardDeps): ClipboardEnv {
  return {
    platform: deps.platform ?? process.platform,
    env: deps.env ?? process.env,
    run: deps.run ?? defaultRun,
  };
}

function isWayland(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.WAYLAND_DISPLAY) || env.XDG_SESSION_TYPE === "wayland";
}

export function parseAppleScriptPng(stdout: string): Buffer | null {
  const matched = /«data PNGf([0-9A-Fa-f]+)»/.exec(stdout);
  if (!matched) return null;
  const hex = matched[1]!;
  if (hex.length === 0 || hex.length % 2 !== 0) return null;
  return Buffer.from(hex, "hex");
}

interface ImageCommand {
  cmd: string;
  args: string[];
  mime: string;
  parse: (stdout: Buffer) => Buffer | null;
}

function imageCommands(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): ImageCommand[] {
  if (platform === "darwin") {
    return [
      {
        cmd: "osascript",
        args: ["-e", "get the clipboard as «class PNGf»"],
        mime: "image/png",
        parse: (stdout) => parseAppleScriptPng(stdout.toString("utf8")),
      },
    ];
  }
  if (platform === "linux") {
    const wayland = isWayland(env);
    const wl: ImageCommand[] = [
      {
        cmd: "wl-paste",
        args: ["--type", "image/png"],
        mime: "image/png",
        parse: (stdout) => stdout,
      },
      {
        cmd: "wl-paste",
        args: ["--type", "image/jpeg"],
        mime: "image/jpeg",
        parse: (stdout) => stdout,
      },
    ];
    const x11: ImageCommand[] = [
      {
        cmd: "xclip",
        args: ["-selection", "clipboard", "-t", "image/png", "-o"],
        mime: "image/png",
        parse: (stdout) => stdout,
      },
      {
        cmd: "xclip",
        args: ["-selection", "clipboard", "-t", "image/jpeg", "-o"],
        mime: "image/jpeg",
        parse: (stdout) => stdout,
      },
    ];
    return wayland ? [...wl, ...x11] : [...x11, ...wl];
  }
  if (platform === "win32") {
    return [
      {
        cmd: "powershell",
        args: [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "$img = Get-Clipboard -Format Image; " +
            "if ($img) { $ms = New-Object System.IO.MemoryStream; " +
            "$img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); " +
            "[Console]::Out.Write([Convert]::ToBase64String($ms.ToArray())) }",
        ],
        mime: "image/png",
        parse: (stdout) => {
          const base64 = stdout.toString("utf8").replace(/\s/g, "");
          return base64 ? Buffer.from(base64, "base64") : null;
        },
      },
    ];
  }
  return [];
}

interface TextCommand {
  cmd: string;
  args: string[];
}

function textCommands(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): TextCommand[] {
  if (platform === "darwin") return [{ cmd: "pbpaste", args: [] }];
  if (platform === "linux") {
    const wayland = isWayland(env);
    const wl: TextCommand[] = [{ cmd: "wl-paste", args: ["--no-newline"] }];
    const x11: TextCommand[] = [{ cmd: "xclip", args: ["-selection", "clipboard", "-o"] }];
    return wayland ? [...wl, ...x11] : [...x11, ...wl];
  }
  if (platform === "win32") {
    return [
      {
        cmd: "powershell",
        args: ["-NoProfile", "-NonInteractive", "-Command", "Get-Clipboard -Raw"],
      },
    ];
  }
  return [];
}

export async function readClipboardImage(
  deps: ClipboardDeps = {},
  maxBytes: number = MAX_CLIPBOARD_IMAGE_BYTES,
): Promise<ClipboardImageResult> {
  const { platform, env, run } = clipboardEnvOf(deps);

  for (const candidate of imageCommands(platform, env)) {
    const stdout = await run(candidate.cmd, candidate.args);
    if (!stdout || stdout.length === 0) continue;
    const bytes = candidate.parse(stdout);
    if (!bytes || bytes.length === 0) continue;
    if (bytes.length > maxBytes) return { kind: "too-large", bytes: bytes.length };
    return { kind: "image", image: { base64: bytes.toString("base64"), mime: candidate.mime } };
  }
  return { kind: "none" };
}

export type ClipboardTextResult =
  { kind: "text"; text: string } | { kind: "too-large"; bytes: number } | { kind: "unavailable" };

export async function readClipboardText(deps: ClipboardDeps = {}): Promise<ClipboardTextResult> {
  const { platform, env, run } = clipboardEnvOf(deps);

  for (const candidate of textCommands(platform, env)) {
    const stdout = await run(candidate.cmd, candidate.args);
    if (stdout == null) continue;
    const text = stdout.toString("utf8").replace(/\r\n?/g, "\n");
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > MAX_CLIPBOARD_TEXT_BYTES) return { kind: "too-large", bytes };
    return { kind: "text", text };
  }
  return { kind: "unavailable" };
}
