import { homedir } from "node:os";
import { join } from "node:path";
import { promises as fs } from "node:fs";
import { t } from "./i18n/index.js";

const MARKER_START = "# === ai hook (开始) ===";
const MARKER_END = "# === ai hook (结束) ===";

function detectShell(): { rcFile: string; hookFn: string } | null {
  const shell = process.env.SHELL || "";
  const home = homedir();

  if (shell.includes("zsh")) {
    return { rcFile: join(home, ".zshrc"), hookFn: "command_not_found_handler" };
  }
  if (shell.includes("bash")) {
    return { rcFile: join(home, ".bashrc"), hookFn: "command_not_found_handle" };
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

function shellRcOrExit(): { rcFile: string; hookFn: string } {
  const shell = detectShell();
  if (shell === null) {
    console.error(t("hook.unsupportedShell"));
    process.exit(1);
  }
  return shell;
}

async function readRc(rcFile: string): Promise<string | null> {
  try {
    return await fs.readFile(rcFile, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return null;
  }
}

export async function installHook(): Promise<void> {
  const shell = shellRcOrExit();
  const current = (await readRc(shell.rcFile)) ?? "";

  const desired = hookCode(shell.hookFn);

  const scanned = scanHookBlocks(current);
  if (
    scanned.blocks.length === 1 &&
    normalizeBlock(scanned.blocks[0]!) === normalizeBlock(desired)
  ) {
    console.log(t("hook.alreadyInstalled"));
    return;
  }
  const refreshed = scanned.blocks.length > 0;

  const base = scanned.content.replace(/\n+$/, "");
  await fs.writeFile(shell.rcFile, base + "\n" + desired, "utf-8");

  console.log(
    refreshed
      ? t("hook.updated", { file: shell.rcFile })
      : t("hook.installed", { file: shell.rcFile }),
  );
  console.log(t("hook.restartHint", { file: shell.rcFile }));
  console.log(t("hook.forwardHint"));
}

export async function uninstallHook(): Promise<void> {
  const shell = shellRcOrExit();
  const content = await readRc(shell.rcFile);
  if (content === null) {
    console.log(t("hook.notInstalledNoFile"));
    return;
  }

  const scanned = scanHookBlocks(content);
  if (!scanned.removed) {
    console.log(t("hook.notInstalled"));
    return;
  }

  await fs.writeFile(shell.rcFile, scanned.content, "utf-8");
  console.log(t("hook.uninstalled", { file: shell.rcFile }));
}
