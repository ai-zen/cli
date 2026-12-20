import { t } from "../i18n/index.js";

interface CommandMeta<Name extends string = string> {
  name: Name;
  aliases?: readonly string[];
  descriptionKey: string;
  blocksInput?: boolean;
  needsIdle?: boolean;
}

const REGISTRY_ENTRIES = [
  { name: "new", descriptionKey: "cmd.new.desc" },
  { name: "load", descriptionKey: "cmd.load.desc" },
  { name: "sessions", aliases: ["ps"], descriptionKey: "cmd.sessions.desc" },
  { name: "ws", descriptionKey: "cmd.ws.desc" },
  { name: "pin", descriptionKey: "cmd.pin.desc" },
  { name: "back", aliases: ["revert"], descriptionKey: "cmd.back.desc", needsIdle: true },
  { name: "rename", aliases: ["save"], descriptionKey: "cmd.rename.desc" },
  { name: "title", descriptionKey: "cmd.title.desc", blocksInput: true },
  { name: "form", descriptionKey: "cmd.form.desc" },
  { name: "editor", descriptionKey: "cmd.editor.desc" },
  { name: "clear", descriptionKey: "cmd.clear.desc" },
  { name: "free", descriptionKey: "cmd.free.desc" },
  { name: "low", descriptionKey: "cmd.low.desc" },
  { name: "brief", descriptionKey: "cmd.brief.desc" },
  { name: "config", descriptionKey: "cmd.config.desc" },
  { name: "model", descriptionKey: "cmd.model.desc", needsIdle: true },
  { name: "think", aliases: ["effort"], descriptionKey: "cmd.think.desc", needsIdle: true },
  { name: "agent", descriptionKey: "cmd.agent.desc" },
  { name: "mcp", descriptionKey: "cmd.mcp.desc" },
  { name: "key", descriptionKey: "cmd.key.desc" },
  { name: "reload", descriptionKey: "cmd.reload.desc" },
  { name: "upgrade", descriptionKey: "cmd.upgrade.desc" },
  { name: "lang", descriptionKey: "cmd.lang.desc" },
  { name: "handoff", descriptionKey: "cmd.handoff.desc", blocksInput: true, needsIdle: true },
  { name: "migrate", descriptionKey: "cmd.migrate.desc", blocksInput: true, needsIdle: true },
  { name: "version", descriptionKey: "cmd.version.desc" },
  { name: "error", descriptionKey: "cmd.error.desc" },
  { name: "help", descriptionKey: "cmd.help.desc" },
  { name: "kill", descriptionKey: "cmd.kill.desc" },
  { name: "delete", descriptionKey: "cmd.delete.desc" },
  { name: "shutdown", descriptionKey: "cmd.shutdown.desc" },
  { name: "exit", aliases: ["quit"], descriptionKey: "cmd.exit.desc" },
] as const satisfies readonly CommandMeta[];

export type CommandName = (typeof REGISTRY_ENTRIES)[number]["name"];

const MODULE_OF: Partial<Record<CommandName, string>> = {
  mcp: "mcp",
  handoff: "handoff",
  migrate: "handoff",
  upgrade: "upgrades",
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
  const index = COMMAND_REGISTRY.findIndex(
    (command) => command.name === normalized || command.aliases?.includes(normalized),
  );
  return index < 0 ? undefined : REGISTRY_ENTRIES[index]!.name;
}

export function findCommand(name: string): CommandMeta | undefined {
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

export function getCommandHints(modules?: readonly string[]): CommandHint[] {
  return visibleCommands(modules).map((command) => {
    const aliases = command.aliases ?? [];
    return {
      name: command.name,
      aliases,
      ...(command.needsIdle === true ? { needsIdle: true } : {}),
      label: [command.name, ...aliases].map((name) => `/${name}`).join(" "),
      description: t(command.descriptionKey),
    };
  });
}

export function matchCommandHints(keyword: string, modules?: readonly string[]): CommandHint[] {
  const normalized = keyword.trim().toLowerCase();
  const visible = getCommandHints(modules);
  if (!normalized) return visible;

  return visible.filter((hint) =>
    [hint.name, ...hint.aliases].some((name) => name.startsWith(normalized)),
  );
}
