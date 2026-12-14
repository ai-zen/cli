/**
 * 进哪个项目：本机这一台用当前目录（已经登记过就复用、没有就登记），并记住「上次进的是哪个」；
 * 另外这一层还管「这个项目上次打开的是哪一段会话」（`last-session.json`，行为账 1.21 与 10.10）。
 *
 * 为什么这两份记忆放在一起：它们是同一件事的两种写法（一份「键 → 值」的 json，落在
 * `<数据根>/cli/` 下面），读法也是同一份（`local-memory.ts` 的三档：不在 / 读不了 / 读成一张表）。
 * 拆成两个文件就得多写一份「读不了时不写回」，而那一份写错的症状是**把用户记着的那几格悄悄抹掉**。
 *
 * 保证三件：
 *
 * 1. `workspace.list` / `workspace.ensure` 的回执原样折成界面要的那几格（`id` / `name` / 目录），
 *    路径一个字符都不动 —— 远端宿主上的绝对路径在本机可能压根不存在；
 * 2. 记忆文件里**别的键原样留着**：合并写回，读不出来就不写回（见 {@link rememberValue}）；
 * 3. 一道过程都不发地回「没有」：记忆不在、键不在、那一格不是字符串，都是 `null` —— 不是异常。
 *
 * 从不：猜路径（`workspace.list` 那一行的 `cwd` 就是它的来源）、自己 stat 目录（`folder.exists` 恒为
 * `null`：问宿主那一边的盘要在客户端 stat 本机的盘，那两件事不是同一件）。
 *
 * ## 今天只有本机那一台
 *
 * 旧版这一层还管「远端宿主上按地址记住上次进的项目」（`workspaceHost` 判本机 / 远端，键是那一台的
 * 地址）。今天的客户端只连本机那一台（`server-client/connection.ts`：数据根 + 本机令牌；`--server`
 * 那一格只做了地址形状的校验，没有连它的路），所以：
 *
 * - 没有「本机还是远端」这一问，也没有按地址分开的那几个键；
 * - `last-workspace.json` 的形状**照旧**（`{ [宿主键]: workspaceId }`），本机那一格仍写旧版那个键
 *   `local` —— 老文件照样读得出来，`--server` 有落点那一天也不必改形状（键换成那一台的地址）。
 *
 * 这两条记在 `dev-docs/ledger/SESSION-SURFACE.md` 的「离这一面还差什么」那一节里。
 */
import { promises as fs } from "node:fs";
import { dirname, join } from "node:path";

import { cliEnv } from "./env.js";
import { failureLogText } from "./failure.js";
import { t } from "./i18n/index.js";
import { readMemoryFile } from "./local-memory.js";
import type { HostHandles } from "./server-client/index.js";

/**
 * 这一层只认过程表那一张调用口（`host.api`）：结构上是 `HostHandles` 的一个子集，整台宿主原样递进来
 * 也行。过程名从过程表派生（`api["workspace.list"]`），抄错一个字符串就在编译期红。
 */
export type WorkspaceCaller = Pick<HostHandles, "api">;

/** 一个项目，折成界面读的那几格 */
export interface WorkspaceSnapshot {
  id: string;
  name: string;
  folder: { cwd: string; exists: boolean | null };
}

/** 记住一格失败时的那句提醒说给谁听：`(line: string) => void` 就是旧版 `logger.warn` 的那一处用法 */
export type Warn = (line: string) => void;

/**
 * `last-workspace.json` 里本机那一格的键。
 *
 * 名字照旧版留下的那一格：`{ "local": "ws-…", "ws://…": "ws-…" }` 这样的老文件里，本机记着的就是
 * 它 —— 换一个名字就等于把用户记着的那个项目变成读不到（而读不到的症状是「多选一次工作区」，
 * 不报错，谁也查不出为什么突然要重选）。
 */
const LOCAL_HOST_KEY = "local";

export async function listWorkspaces(host: WorkspaceCaller): Promise<WorkspaceSnapshot[]> {
  const workspaces = await host.api["workspace.list"].query();
  return workspaces.map(workspaceOf);
}

function workspaceOf(row: { id: string; name: string; cwd: string }): WorkspaceSnapshot {
  return { id: row.id, name: row.name, folder: { cwd: row.cwd, exists: null } };
}

/**
 * 按目录认一个项目：登记过就复用它，没登记过就登记它（`workspace.ensure` —— 旧版叫 `workspace.create`）。
 *
 * `cwd` 原样递上去，不在这一层做任何路径运算：那一步在宿主那一侧（`resolve`），两处各归一一次，
 * 同一个目录就会变成两个项目。
 */
export async function useOrRegisterWorkspace(
  host: WorkspaceCaller,
  cwd: string,
): Promise<WorkspaceSnapshot> {
  const existing = (await listWorkspaces(host)).find((workspace) => workspace.folder.cwd === cwd);
  if (existing !== undefined) return existing;
  const { workspace } = await host.api["workspace.ensure"].mutate({ cwd });
  return workspaceOf(workspace);
}

export interface EnterWorkspaceInput {
  host: WorkspaceCaller;
  /** 进哪个目录（启动那一趟是 `process.cwd()`） */
  cwd: string;
  warn: Warn;
}

/**
 * 启动时进一个项目：本机这一台用当前目录，并把它记成「上次进的那个」。
 *
 * 不回 `null`（旧版那个返回值是「远端 + 从没记过 ⇒ 进选择环节」那一支的）—— 今天没有远端那一支，
 * 进这一步一定有一个结果；拿目录换不出项目就是一次真失败（`workspace.ensure` 的那一句原话上抛）。
 */
export async function enterWorkspace(input: EnterWorkspaceInput): Promise<WorkspaceSnapshot> {
  const workspace = await useOrRegisterWorkspace(input.host, input.cwd);
  await rememberWorkspace(workspace.id, input.warn);
  return workspace;
}

/** 一个项目摆给人看的那一行：目录，加上「这个目录在不在」这一格（`exists` 是 `null` 时不补话） */
export function workspaceHint(workspace: WorkspaceSnapshot): string {
  const missing = workspace.folder.exists === false ? t("ws.folderMissing") : "";
  return `${workspace.folder.cwd}${missing}`;
}

// ─────────────────────────────── 两份记忆 ───────────────────────────────

/** 上次进的那个项目（按宿主分开记） */
export async function recallWorkspace(warn: Warn): Promise<string | null> {
  return await recallValue(workspaceMemoryPath(), LOCAL_HOST_KEY, warn);
}

export async function rememberWorkspace(workspaceId: string, warn: Warn): Promise<void> {
  await rememberValue(
    workspaceMemoryPath(),
    LOCAL_HOST_KEY,
    workspaceId,
    warn,
    "下次进这台宿主时要重新选一次工作区",
  );
}

/**
 * 这个项目上次打开的是哪一段会话。
 *
 * 按项目 id 分开记（不是按宿主）：同一个项目里的两段会话是两件事，「上次在 /a 聊到哪儿」与
 * 「上次在 /b 聊到哪儿」各记各的。
 */
export async function recallSession(workspaceId: string, warn: Warn): Promise<string | null> {
  return await recallValue(sessionMemoryPath(), workspaceId, warn);
}

export async function rememberSession(
  workspaceId: string,
  sessionId: string,
  warn: Warn,
): Promise<void> {
  await rememberValue(
    sessionMemoryPath(),
    workspaceId,
    sessionId,
    warn,
    "下次在这个项目里不续接那一段",
  );
}

function workspaceMemoryPath(): string {
  return join(cliEnv().aiZenDir, "cli", "last-workspace.json");
}

function sessionMemoryPath(): string {
  return join(cliEnv().aiZenDir, "cli", "last-session.json");
}

/**
 * 读一格。
 *
 * 三档都不是异常：文件不在（第一次用）、文件读不了（内容坏了 / 权限 / 顶层不是一张表）、那一格不在
 * 或者不是非空字符串 —— 一样按「没记过」处置。读不了那一种还会往 `warn` 上说一句（`local-memory.ts`
 * 那一档 `broken` 已经说过一次，那是在读的那一处），这一层不再重复说。
 */
async function recallValue(path: string, key: string, warn: Warn): Promise<string | null> {
  const read = await readMemoryFile(path, warn);
  if (read.kind !== "value") return null;
  const value = read.entries[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * 写一格（合并写回）。
 *
 * 读不出来（`broken`）就**不写**：合并的底子是空的，写下去等于拿 `{}` 覆盖掉那一份文件 —— 别的
 * 项目 / 别的宿主记着的那几格当场没了，而用户看不出是怎么没的。宁可这一次不记。
 *
 * `forgotten` 是失败那句话的尾巴：「记不住」这件事的后果各是各的（记不住项目 ⇒ 下次要重选一次；
 * 记不住会话 ⇒ 下次不续接那一段），调用方给的那半句才是用户要听的那半句。
 */
async function rememberValue(
  path: string,
  key: string,
  value: string,
  warn: Warn,
  forgotten: string,
): Promise<void> {
  const read = await readMemoryFile(path, warn);
  if (read.kind === "broken") return;
  const entries = read.kind === "value" ? read.entries : {};
  try {
    await fs.mkdir(dirname(path), { recursive: true });
    await fs.writeFile(path, JSON.stringify({ ...entries, [key]: value }, null, 2));
  } catch (error) {
    warn(`记不住 ${path}：${failureLogText(error)}（${forgotten}）`);
  }
}
