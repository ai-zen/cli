/**
 * 命令表：斜杠菜单与 `/help` 读的那一份，也是「这一条命令叫什么、要不要等闲下来」的唯一声明。
 *
 * 为什么是一张静态表：斜杠菜单要在一条命令都没打出来的时候就知道有哪些命令（那时没有会话、也
 * 没有宿主可问），而 `/help` 与菜单必须是同一份 —— 两处各列一份，某天加一条命令就只剩一边有它。
 *
 * 保证两件：展示条目只有「名字 / 别名 / 说明」，外加「处理中不可用」那一格（只在需要时才出现）；
 * 别名只做归一（`/revert` 与 `/back` 是同一个处理器），展示时仍折回主名那一条。
 *
 * 从不做什么：不把命令名映射成契约方法。命令名归命令名，一条命令要调哪条过程是处理器自己的事 ——
 * 从前那一格 `method` 专为 `/help` 去宿主取句子，今天 `/help` 用本地词条，它跟着删了。
 */
import { t } from "../i18n/index.js";

export interface CommandMeta {
  name: string;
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

export const COMMAND_REGISTRY: readonly CommandMeta[] = REGISTRY_ENTRIES;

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

export function getCommandHints(): CommandHint[] {
  return COMMAND_REGISTRY.map((command) => {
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

export function matchCommandHints(keyword: string): CommandHint[] {
  const normalized = keyword.trim().toLowerCase();
  if (!normalized) return getCommandHints();

  return getCommandHints().filter((hint) =>
    [hint.name, ...hint.aliases].some((name) => name.startsWith(normalized)),
  );
}
