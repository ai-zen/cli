import { t } from "../i18n/index.js";

type CommandGroup = "session" | "control" | "config" | "other";

interface CommandMeta<Name extends string = string> {
  name: Name;
  aliases?: readonly string[];
  descriptionKey: string;
  usageKey?: string;
  helpKey?: string;
  group: CommandGroup;
  blocksInput?: boolean;
  needsIdle?: boolean;
  sessionless?: boolean;
}

const REGISTRY_ENTRIES = [
  { name: "new", descriptionKey: "cmd.new.desc", group: "session", sessionless: true },
  {
    name: "load",
    descriptionKey: "cmd.load.desc",
    usageKey: "cmd.load.syntax",
    helpKey: "cmd.load.help",
    group: "session",
  },
  {
    name: "sessions",
    aliases: ["ps"],
    descriptionKey: "cmd.sessions.desc",
    usageKey: "cmd.sessions.syntax",
    helpKey: "cmd.sessions.help",
    group: "session",
  },
  {
    name: "pin",
    descriptionKey: "cmd.pin.desc",
    usageKey: "cmd.pin.syntax",
    helpKey: "cmd.pin.help",
    group: "session",
  },
  { name: "revert", descriptionKey: "cmd.revert.desc", group: "session", needsIdle: true },
  {
    name: "rename",
    descriptionKey: "cmd.rename.desc",
    usageKey: "cmd.rename.syntax",
    helpKey: "cmd.rename.help",
    group: "session",
  },
  { name: "title", descriptionKey: "cmd.title.desc", group: "session", blocksInput: true },
  { name: "editor", descriptionKey: "cmd.editor.desc", group: "other", sessionless: true },
  { name: "clear", descriptionKey: "cmd.clear.desc", group: "control", sessionless: true },
  { name: "free", descriptionKey: "cmd.free.desc", group: "control" },
  {
    name: "low",
    descriptionKey: "cmd.low.desc",
    usageKey: "cmd.low.syntax",
    helpKey: "cmd.low.help",
    group: "control",
  },
  { name: "brief", descriptionKey: "cmd.brief.desc", group: "control", sessionless: true },
  { name: "config", descriptionKey: "cmd.config.desc", group: "config", sessionless: true },
  {
    name: "model",
    descriptionKey: "cmd.model.desc",
    usageKey: "cmd.model.syntax",
    helpKey: "cmd.model.help",
    group: "config",
    needsIdle: true,
  },
  {
    name: "think",
    descriptionKey: "cmd.think.desc",
    usageKey: "cmd.think.syntax",
    helpKey: "cmd.think.help",
    group: "config",
    needsIdle: true,
  },
  {
    name: "auto-handoff",
    descriptionKey: "cmd.autoHandoff.desc",
    usageKey: "cmd.autoHandoff.syntax",
    helpKey: "cmd.autoHandoff.help",
    group: "config",
  },
  {
    name: "agent",
    descriptionKey: "cmd.agent.desc",
    usageKey: "cmd.agent.syntax",
    helpKey: "cmd.agent.help",
    group: "config",
  },
  {
    name: "mcp",
    descriptionKey: "cmd.mcp.desc",
    usageKey: "cmd.mcp.syntax",
    helpKey: "cmd.mcp.help",
    group: "config",
  },
  { name: "key", descriptionKey: "cmd.key.desc", group: "config", sessionless: true },
  { name: "reload", descriptionKey: "cmd.reload.desc", group: "other" },
  { name: "upgrade", descriptionKey: "cmd.upgrade.desc", group: "other", sessionless: true },
  {
    name: "lang",
    descriptionKey: "cmd.lang.desc",
    usageKey: "cmd.lang.syntax",
    helpKey: "cmd.lang.help",
    group: "config",
    sessionless: true,
  },
  {
    name: "theme",
    descriptionKey: "cmd.theme.desc",
    usageKey: "cmd.theme.syntax",
    helpKey: "cmd.theme.help",
    group: "config",
    sessionless: true,
  },
  {
    name: "handoff",
    descriptionKey: "cmd.handoff.desc",
    usageKey: "cmd.handoff.syntax",
    helpKey: "cmd.handoff.help",
    group: "control",
    blocksInput: true,
    needsIdle: true,
  },
  { name: "version", descriptionKey: "cmd.version.desc", group: "other", sessionless: true },
  {
    name: "error",
    descriptionKey: "cmd.error.desc",
    usageKey: "cmd.error.syntax",
    helpKey: "cmd.error.help",
    group: "other",
    sessionless: true,
  },
  {
    name: "help",
    descriptionKey: "cmd.help.desc",
    usageKey: "cmd.help.syntax",
    helpKey: "cmd.help.help",
    group: "other",
    sessionless: true,
  },
  {
    name: "kill",
    descriptionKey: "cmd.kill.desc",
    usageKey: "cmd.kill.syntax",
    helpKey: "cmd.kill.help",
    group: "session",
  },
  {
    name: "delete-history",
    descriptionKey: "cmd.deleteHistory.desc",
    usageKey: "cmd.deleteHistory.syntax",
    helpKey: "cmd.deleteHistory.help",
    group: "session",
  },
  {
    name: "gc",
    descriptionKey: "cmd.gc.desc",
    helpKey: "cmd.gc.help",
    group: "session",
  },
  { name: "delete", descriptionKey: "cmd.delete.desc", group: "session" },
  { name: "shutdown", descriptionKey: "cmd.shutdown.desc", group: "other", sessionless: true },
  {
    name: "exit",
    aliases: ["quit"],
    descriptionKey: "cmd.exit.desc",
    group: "other",
    sessionless: true,
  },
] as const satisfies readonly CommandMeta[];

export type CommandName = (typeof REGISTRY_ENTRIES)[number]["name"];

export const COMMAND_GROUPS: readonly CommandGroup[] = ["session", "control", "config", "other"];

const GROUP_LABEL_KEY: Record<CommandGroup, string> = {
  session: "cmd.group.session",
  control: "cmd.group.control",
  config: "cmd.group.config",
  other: "cmd.group.other",
};

const MODULE_OF: Partial<Record<CommandName, string>> = {
  mcp: "mcp",
  handoff: "handoff",
};

function visibleCommands(modules: readonly string[] | undefined): readonly CommandMeta[] {
  if (modules === undefined) return COMMAND_REGISTRY;
  return COMMAND_REGISTRY.filter((command) => {
    const module = MODULE_OF[command.name];
    return module === undefined || modules.includes(module);
  });
}

export const COMMAND_REGISTRY: readonly CommandMeta<CommandName>[] = REGISTRY_ENTRIES;

export function canonicalCommandName(name: string): CommandName | undefined {
  const normalized = name.trim().toLowerCase();
  const found = COMMAND_REGISTRY.find(
    (command) => command.name === normalized || command.aliases?.includes(normalized),
  );
  return found?.name;
}

export function findCommand(name: string): CommandMeta<CommandName> | undefined {
  const canonical = canonicalCommandName(name);
  return COMMAND_REGISTRY.find((command) => command.name === canonical);
}

export function commandBlocksInput(name: string): boolean {
  return findCommand(name)?.blocksInput ?? false;
}

export function commandNeedsIdle(name: string): boolean {
  return findCommand(name)?.needsIdle ?? false;
}

function splitCommandInput(text: string): string[] {
  return text.trim().replace(/^\//, "").split(/\s+/);
}

export function parseCommandArgs(text: string): string[] {
  return splitCommandInput(text).slice(1);
}

export function parseCommandInput(text: string): { name: string; args: string[] } | null {
  if (!text.trim().startsWith("/")) return null;
  const [name, ...args] = splitCommandInput(text);
  return { name: name.toLowerCase(), args };
}

export interface CommandHint {
  name: string;
  aliases: readonly string[];
  needsIdle?: boolean;
  label: string;
  description: string;
}

function hintOf(command: CommandMeta): CommandHint {
  const aliases = command.aliases ?? [];
  return {
    name: command.name,
    aliases,
    ...(command.needsIdle === true ? { needsIdle: true } : {}),
    label: [command.name, ...aliases].map((name) => `/${name}`).join(" "),
    description: t(command.descriptionKey),
  };
}

export function getCommandHints(modules?: readonly string[]): CommandHint[] {
  return visibleCommands(modules).map(hintOf);
}

interface CommandHelp extends CommandHint {
  readonly group: CommandGroup;
  readonly groupLabel: string;
  readonly usage?: string;
  readonly help?: string;
  readonly blocksInput?: boolean;
}

export function getCommandHelp(modules?: readonly string[]): CommandHelp[] {
  return visibleCommands(modules).map((command) => ({
    ...hintOf(command),
    group: command.group,
    groupLabel: t(GROUP_LABEL_KEY[command.group]),
    ...(command.usageKey === undefined ? {} : { usage: t(command.usageKey) }),
    ...(command.helpKey === undefined ? {} : { help: t(command.helpKey) }),
    ...(command.blocksInput === true ? { blocksInput: true } : {}),
  }));
}

export function matchCommandHints(keyword: string, modules?: readonly string[]): CommandHint[] {
  const normalized = keyword.trim().toLowerCase();
  const visible = getCommandHints(modules);
  if (!normalized) return visible;

  return visible.filter((hint) =>
    [hint.name, ...hint.aliases].some((name) => name.startsWith(normalized)),
  );
}
