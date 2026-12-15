import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { pathsFor } from "@ai-zen/agents-sdk/host";

import { cliEnv } from "../env.js";

export const KEY_DEBUG_ENABLED = process.env.AIZ_DEBUG_KEYS === "1";

const KEY_DEBUG_FILE_ENV = "AIZ_KEYS_FILE";

export function keyDebugFile(): string {
  const override = process.env[KEY_DEBUG_FILE_ENV];
  if (override) return override;
  return join(pathsFor(cliEnv().aiZenDir).logs, "cli", "keys.log");
}

export interface KeyFlags {
  upArrow?: boolean;
  downArrow?: boolean;
  leftArrow?: boolean;
  rightArrow?: boolean;
  pageUp?: boolean;
  pageDown?: boolean;
  return?: boolean;
  escape?: boolean;
  tab?: boolean;
  backspace?: boolean;
  delete?: boolean;
  home?: boolean;
  end?: boolean;
  ctrl?: boolean;
  shift?: boolean;
  meta?: boolean;
}

export function terminalSummary(env: NodeJS.ProcessEnv = process.env): string {
  const keys = [
    "TERM",
    "TERM_PROGRAM",
    "TERM_PROGRAM_VERSION",
    "COLORTERM",
    "LANG",
    "COLUMNS",
    "LINES",
  ];
  const parts = keys.map((k) => `${k}=${env[k] ?? "-"}`);
  parts.push(`platform=${process.platform}`, `node=${process.version}`);
  return parts.join(" ");
}

const FLAG_NAMES: (keyof KeyFlags)[] = [
  "ctrl",
  "meta",
  "shift",
  "upArrow",
  "downArrow",
  "leftArrow",
  "rightArrow",
  "pageUp",
  "pageDown",
  "home",
  "end",
  "return",
  "escape",
  "tab",
  "backspace",
  "delete",
];

export function formatKeyEvent(input: string, key: KeyFlags, raw: boolean): string {
  const flags = FLAG_NAMES.filter((name) => key[name]).join(",");
  return `key input=${JSON.stringify(input ?? "")} flags=[${flags}] raw=${raw}`;
}

function stdinIsRaw(): boolean {
  const stdin = process.stdin as { isRaw?: boolean };
  return Boolean(stdin.isRaw);
}

let started = false;

function keyDebugLog(line: string): void {
  if (!KEY_DEBUG_ENABLED) return;
  try {
    const file = keyDebugFile();
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
  } catch {}
}

export function keyDebugStart(): void {
  if (!KEY_DEBUG_ENABLED || started) return;
  started = true;
  try {
    keyDebugLog(`=== start ${terminalSummary()} file=${keyDebugFile()} ===`);
  } catch {}
}

export function keyDebug(input: string, key: KeyFlags): void {
  if (!KEY_DEBUG_ENABLED) return;
  keyDebugLog(formatKeyEvent(input, key, stdinIsRaw()));
}
