import { homedir } from "node:os";
import { join } from "node:path";
import { promises as fs } from "node:fs";
import { t } from "./i18n/index.js";

const MARKER_START = "# === ai hook (开始) ===";
const MARKER_END = "# === ai hook (结束) ===";

export interface HookDeps {
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly readFile?: (path: string) => Promise<string>;
  readonly writeFile?: (path: string, content: string) => Promise<void>;
  readonly log?: (line: string) => void;
  readonly error?: (line: string) => void;
  readonly exit?: (code: number) => never;
}

interface HookIo {
  readonly env: NodeJS.ProcessEnv;
  readonly home: string;
  readonly readFile: (path: string) => Promise<string>;
  readonly writeFile: (path: string, content: string) => Promise<void>;
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
  readonly exit: (code: number) => never;
}

function ioOf(deps: HookDeps): HookIo {
  return {
    env: deps.env ?? process.env,
    home: deps.home ?? homedir(),
    readFile: deps.readFile ?? ((path) => fs.readFile(path, "utf-8")),
    writeFile: deps.writeFile ?? ((path, content) => fs.writeFile(path, content, "utf-8")),
    log: deps.log ?? ((line) => console.log(line)),
    error: deps.error ?? ((line) => console.error(line)),
    exit: deps.exit ?? ((code): never => process.exit(code)),
  };
}

function detectShell(io: HookIo): { rcFile: string; hookFn: string } | null {
  const shell = io.env.SHELL || "";

  if (shell.includes("zsh")) {
    return { rcFile: join(io.home, ".zshrc"), hookFn: "command_not_found_handler" };
  }
  if (shell.includes("bash")) {
    return { rcFile: join(io.home, ".bashrc"), hookFn: "command_not_found_handle" };
  }
  return null;
}

function hookCode(hookFn: string): string {
  return ["", MARKER_START, `${hookFn}() {`, '  ai --tui --new -- "$@"', "}", MARKER_END, ""].join(
    "\n",
  );
}

function normalizeBlock(block: string): string {
  return block
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}

function scanHookBlocks(content: string): {
  blocks: string[];
  content: string;
  removed: boolean;
} {
  const lines = content.split("\n");
  const kept: string[] = [];
  const blocks: string[] = [];
  let start = -1;
  let matchedAny = false;

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (start < 0) {
      if (trimmed === MARKER_START) {
        start = index;
        matchedAny = true;
        continue;
      }
      kept.push(line);
      continue;
    }
    if (trimmed === MARKER_END) {
      blocks.push(lines.slice(start, index + 1).join("\n"));
      start = -1;
    }
  }

  return { blocks, content: kept.join("\n"), removed: matchedAny };
}

function shellRcOrExit(io: HookIo): { rcFile: string; hookFn: string } {
  const shell = detectShell(io);
  if (shell === null) {
    io.error(t("hook.unsupportedShell"));
    return io.exit(1);
  }
  return shell;
}

async function readRc(io: HookIo, rcFile: string): Promise<string | null> {
  try {
    return await io.readFile(rcFile);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return null;
  }
}

export async function installHook(deps: HookDeps = {}): Promise<void> {
  const io = ioOf(deps);
  const shell = shellRcOrExit(io);
  const current = (await readRc(io, shell.rcFile)) ?? "";

  const desired = hookCode(shell.hookFn);

  const scanned = scanHookBlocks(current);
  if (
    scanned.blocks.length === 1 &&
    normalizeBlock(scanned.blocks[0]!) === normalizeBlock(desired)
  ) {
    io.log(t("hook.alreadyInstalled"));
    return;
  }
  const refreshed = scanned.blocks.length > 0;

  const base = scanned.content.replace(/\n+$/, "");
  await io.writeFile(shell.rcFile, base + "\n" + desired);

  io.log(
    refreshed
      ? t("hook.updated", { file: shell.rcFile })
      : t("hook.installed", { file: shell.rcFile }),
  );
  io.log(t("hook.restartHint", { file: shell.rcFile }));
  io.log(t("hook.forwardHint"));
}

export async function uninstallHook(deps: HookDeps = {}): Promise<void> {
  const io = ioOf(deps);
  const shell = shellRcOrExit(io);
  const content = await readRc(io, shell.rcFile);
  if (content === null) {
    io.log(t("hook.notInstalledNoFile"));
    return;
  }

  const scanned = scanHookBlocks(content);
  if (!scanned.removed) {
    io.log(t("hook.notInstalled"));
    return;
  }

  await io.writeFile(shell.rcFile, scanned.content);
  io.log(t("hook.uninstalled", { file: shell.rcFile }));
}
