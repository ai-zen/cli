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

function readHookBlocks(content: string): string[] {
  const lines = content.split("\n");
  const blocks: string[] = [];
  let start = -1;
  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (start < 0) {
      if (trimmed === MARKER_START) start = index;
      continue;
    }
    if (trimmed === MARKER_END) {
      blocks.push(lines.slice(start, index + 1).join("\n"));
      start = -1;
    }
  }
  return blocks;
}

function stripHookBlocks(content: string): { content: string; removed: boolean } {
  const lines = content.split("\n");
  const kept: string[] = [];
  let skipping = false;
  let matchedAny = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!skipping && trimmed === MARKER_START) {
      skipping = true;
      matchedAny = true;
      continue;
    }
    if (skipping && trimmed === MARKER_END) {
      skipping = false;
      continue;
    }
    if (!skipping) kept.push(line);
  }

  return { content: kept.join("\n"), removed: matchedAny };
}

export async function installHook(): Promise<void> {
  const shell = detectShell();
  if (!shell) {
    console.error(t("hook.unsupportedShell"));
    process.exit(1);
  }

  let current = "";
  try {
    current = await fs.readFile(shell.rcFile, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const desired = hookCode(shell.hookFn);

  const installedBlocks = readHookBlocks(current);
  if (
    installedBlocks.length === 1 &&
    normalizeBlock(installedBlocks[0]!) === normalizeBlock(desired)
  ) {
    console.log(t("hook.alreadyInstalled"));
    return;
  }
  const refreshed = installedBlocks.length > 0;

  const { content: cleaned } = stripHookBlocks(current);
  const base = cleaned.replace(/\n+$/, "");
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
  const shell = detectShell();
  if (!shell) {
    console.error(t("hook.unsupportedShell"));
    process.exit(1);
  }

  let content: string;
  try {
    content = await fs.readFile(shell.rcFile, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    console.log(t("hook.notInstalledNoFile"));
    return;
  }

  const { content: cleaned, removed } = stripHookBlocks(content);
  if (!removed) {
    console.log(t("hook.notInstalled"));
    return;
  }

  await fs.writeFile(shell.rcFile, cleaned, "utf-8");
  console.log(t("hook.uninstalled", { file: shell.rcFile }));
}
