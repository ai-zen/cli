import { readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { failureLines } from "../failure.js";
import { recentFailures } from "../failure-ledger.js";
import { t } from "../i18n/index.js";
import { openInSystemEditor, systemEditorCommand } from "../system-editor.js";
import { displayWidth } from "../text.js";
import type { CommandHandler } from "./context.js";
import {
  COMMAND_GROUPS,
  canonicalCommandName,
  getCommandHelp,
  type CommandName,
} from "./registry.js";

const cmdEditor: CommandHandler = async ({ suspendTerminal, setInputText }) => {
  const file = join(tmpdir(), `aizen-input-${Date.now()}.md`);
  try {
    await writeFile(file, "", "utf-8");
    await suspendTerminal(() => openInSystemEditor(systemEditorCommand(), file));
    const text = (await readFile(file, "utf-8")).trim();
    if (text) setInputText(text);
  } finally {
    await unlink(file).catch(() => {});
  }
};

const cmdClear: CommandHandler = async ({ clearTranscript }) => {
  clearTranscript();
};

const cmdConfig: CommandHandler = async ({ openWizard }) => {
  await openWizard({ kind: "menu" });
};

const cmdError: CommandHandler = async ({ push, args, showDetail }) => {
  const failures = recentFailures();
  if (failures.length === 0) {
    push(t("cmd.error.none"));
    return;
  }
  const wanted = args[0];
  const index = wanted === undefined ? 1 : Number(wanted);
  if (!Number.isInteger(index) || index < 1 || index > failures.length) {
    push(t("cmd.error.range", { n: failures.length }), "error");
    return;
  }
  const failure = failures[index - 1]!;
  await showDetail(t("cmd.error.title", { index, total: failures.length }), failureLines(failure));
};

function commandLine(label: string, usage: string | undefined): string {
  return usage === undefined ? label : `${label} ${usage}`;
}

function helpDetail(entry: ReturnType<typeof getCommandHelp>[number]): string[] {
  const lines = [
    t("cmd.help.usage", { usage: commandLine(entry.label, entry.usage) }),
    `  ${entry.description}`,
  ];
  if (entry.aliases.length > 0) {
    lines.push(
      t("cmd.help.aliases", { list: entry.aliases.map((name) => `/${name}`).join(" / ") }),
    );
  }
  if (entry.help !== undefined) {
    for (const line of entry.help.split("\n")) lines.push(`  ${line}`);
  }
  if (entry.needsIdle === true) lines.push(`  ${t("cmd.help.needsIdle")}`);
  if (entry.blocksInput === true) lines.push(`  ${t("cmd.help.blocksInput")}`);
  return lines;
}

const cmdHelp: CommandHandler = async ({ push, modules, args, showDetail }) => {
  const help = getCommandHelp(modules);
  const wanted = args[0];
  if (wanted !== undefined) {
    const canonical = canonicalCommandName(wanted.replace(/^\//, ""));
    const one =
      canonical === undefined ? undefined : help.find((entry) => entry.name === canonical);
    if (one === undefined) {
      push(t("cmd.unknown", { cmd: wanted }), "error");
      return;
    }
    await showDetail(`/${one.name}`, helpDetail(one));
    return;
  }

  const rows = help.map((entry) => commandLine(entry.label, entry.usage));
  const width = rows.reduce((max, row) => Math.max(max, displayWidth(row)), 0);
  const lines: string[] = [];
  for (const group of COMMAND_GROUPS) {
    const entries = help.filter((entry) => entry.group === group);
    if (entries.length === 0) continue;
    if (lines.length > 0) lines.push("");
    lines.push(entries[0]!.groupLabel);
    for (const entry of entries) {
      const row = commandLine(entry.label, entry.usage);
      const pad = " ".repeat(width - displayWidth(row) + 2);
      lines.push(`  ${row}${pad}${entry.description}`);
    }
  }
  lines.push("", t("cmd.help.footer"));
  await showDetail(t("cmd.help.title"), lines);
};

const cmdExit: CommandHandler = async ({ doExit }) => {
  await doExit();
};

export const uiCommands = {
  editor: cmdEditor,
  clear: cmdClear,
  config: cmdConfig,
  help: cmdHelp,
  error: cmdError,
  exit: cmdExit,
} satisfies Partial<Record<CommandName, CommandHandler>>;
