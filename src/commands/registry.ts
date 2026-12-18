/**
 * 命令表：斜杠菜单与 `/help` 读的那一份，也是「这一条命令叫什么、要不要等闲下来」的唯一声明。
 *
 * 为什么是一张静态表：斜杠菜单要在一条命令都没打出来的时候就知道有哪些命令（那时没有会话、也
 * 没有宿主可问），而 `/help` 与菜单必须是同一份 —— 两处各列一份，某天加一条命令就只剩一边有它。
 *
 * 保证两件：展示条目只有「名字 / 别名 / 说明」，外加「处理中不可用」那一格（只在需要时才出现）；
 * 别名只做归一（`/revert` 与 `/back` 是同一个处理器），展示时仍折回主名那一条。
 *
 * 第三件是**入口露不露**：归了模块的那几条（{@link MODULE_OF}）在宿主没装那一颗时不出现 ——
 * `modules` 就是 `host.initialize` 那份快照（`HostHandles.modules`）。不装就没有，不能只在调用那一刻
 * 报一句 `procedure-missing`：那是报错，不是「没有」。
 *
 * 从不做什么：不按快照筛名字解析（`canonicalCommandName` / `findCommand` 一个都不筛）。用户手敲
 * `/handoff` 时它仍然是一条命令，宿主没装那一颗就由宿主答 `procedure-missing` —— 筛的是「露不露
 * 入口」，不是「这一条算不算命令」。
 */
import { t } from "../i18n/index.js";

/**
 * 一条命令的元数据。
 *
 * `Name` 那一格是命令名：表里那几条交的是字面量（`CommandName`），于是「这个名字对不对」在查模块
 * 归属与时能编译期对上（拿 `string` 去查一张以命令名为键的表，编译器拦不住一个抄错的名字）。
 */
export interface CommandMeta<Name extends string = string> {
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
  // 收发那一族：`/low` 把正文按低优先级投出（等手上这一轮跑完再取），摆在 `/free`（清收信箱）后面
  // —— 两条说的是同一个排队区。不挂 `needsIdle`：排队区就是忙时用的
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

/**
 * 一张命令归哪颗模块（宿主那一侧的模块名，就是 `host.initialize` 的 `modules` 里那几个字符串）。
 *
 * 值取自宿主那一侧插件自己的 `id`（`agents/packages/sdk/src/plugins/<那一颗>/index.ts`）：
 * `"mcp"` / `"handoff"` / `"upgrades"`。不另造一套叫法 —— 两套名字一对，筛的时候总有一边对不上。
 *
 * **不在这一张表里的命令不归任何模块**（客户端自己那些：`/help` `/new` `/exit` …），所以宿主上一颗
 * 模块都没装时它们照样在（空菜单不是一种界面）。几条容易被当成模块的其实不是：`/config` 那一屏的
 * 内容由向导自己按模块现算，它这个入口本身是客户端的；`/reload` 是 `workspace.reload`（核心表）。
 * `guard` 那一颗没有对应的命令（阈值在配置向导里改，不走斜杠命令）。
 */
const MODULE_OF: Partial<Record<CommandName, string>> = {
  mcp: "mcp",
  handoff: "handoff",
  migrate: "handoff",
  upgrade: "upgrades",
};

/**
 * 这一台宿主上露出来的那几条命令。
 *
 * `modules` 不给就是全露（旧调用方、或还没拿到快照）—— 不把它当成空数组：那一瞬间界面上会是一张
 * 空菜单，而真相是「还没问」。给了就按那一份筛：归了模块、而那一颗不在快照里的，不露。
 */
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

/** 斜杠菜单与 `/help` 读的那一份；`modules` 是 `host.initialize` 的快照（不给 = 全露，见 {@link visibleCommands}） */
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
