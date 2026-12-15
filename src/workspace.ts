/**
 * 进哪个项目：本机那一台用当前目录（已经登记过就复用、没有就登记），远端那一台按它自己记住的那一个
 * （从没记过就问 —— 由界面摆出选择那一屏）；另外这一层还管「这个项目上次打开的是哪一段会话」
 * （`last-session.json`，行为账 1.21 与 10.10）。
 *
 * 为什么这两份记忆放在一起：它们是同一件事的两种写法（一份「键 → 值」的 json，落在
 * `<数据根>/cli/` 下面），读法也是同一份（`local-memory.ts` 的三档：不在 / 读不了 / 读成一张表）。
 * 拆成两个文件就得多写一份「读不了时不写回」，而那一份写错的症状是**把用户记着的那几格悄悄抹掉**。
 *
 * 保证三件：
 *
 * 1. `workspace.list` / `workspace.ensure` 的回执原样折成界面要的那几格（`id` / `name` / 目录），
 *    路径一个字符都不动 —— 远端宿主上的绝对路径在本机可能压根不存在；
 * 2. 记忆文件里**别的键原样留着**：合并写回，读不出来就不写回（`local-memory.ts` 的 `patchMemoryFile`）；
 * 3. 一道过程都不发地回「没有」：记忆不在、键不在、那一格不是字符串，都是 `null` —— 不是异常。
 *
 * 从不：猜路径（`workspace.list` 那一行的 `cwd` 就是它的来源）、自己 stat 目录（`folder.exists` 恒为
 * `null`：问宿主那一边的盘要在客户端 stat 本机的盘，那两件事不是同一件）、替远端那一台挑一个项目
 * （本机的当前目录在它那台机器上可能压根不存在，替他挑了等于在一个别人的目录里说话）。
 *
 * ## 两份记忆按「哪一台宿主」分开（{@link WorkspaceHost}）
 *
 * `last-workspace.json` 的形状是 `{ [宿主键]: workspaceId }`：本机那一格是 `local`（旧版就留下的名字，
 * 换了它老文件就读不出来），远端那一格是**那一台的地址**（归一化过的 `ws://…`）。同一台机器连着两台
 * 远端宿主时，各自的「上次进的是哪个项目」互不相干。
 *
 * 回环地址上的那一台也算本机（`local` 那一格）：`--server 127.0.0.1:8790` 指的是这台机器上的一条连接，
 * 拿本进程的当前目录去登记它是说得通的 —— 而真正远端的那一台不行。判据只有 `isLoopbackHost` 一处。
 */
import { join } from "node:path";

import { pathsFor } from "@ai-zen/agents-sdk/host";

import { cliEnv } from "./env.js";
import { t } from "./i18n/index.js";
import { patchMemoryFile, readMemoryValue } from "./local-memory.js";
import { isLoopbackHost } from "./server-address.js";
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

/**
 * 「上次进的是哪个项目」按哪一台记：本机（含回环地址上的那一台）算 `local`，别的地址按它自己那一串。
 *
 * `local` 那一格要的不只是键：本机那一台进项目靠的是当前目录（`workspace.ensure`），远端那一台只能
 * 从记着的那一个里挑 —— 这一格因此既是键、也是「这一台能不能拿本进程的目录去登记」的判据。
 */
export interface WorkspaceHost {
  readonly local: boolean;
  readonly key: string;
}

export function workspaceHost(host: {
  readonly mode: "local" | "remote";
  readonly url: string;
}): WorkspaceHost {
  if (host.mode !== "remote") return { local: true, key: LOCAL_HOST_KEY };
  // 归一化过的地址就是那一台的键（`server-address.ts` 一处保证同一台只有一种写法）；
  // 回环地址算本机，见文件头
  return isLoopbackHost(host.url)
    ? { local: true, key: LOCAL_HOST_KEY }
    : { local: false, key: host.url };
}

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
  /** 这一趟连的是哪一台（决定「上次进的是哪个项目」记在哪一格，以及要不要拿本机目录去登记） */
  workspaceHost: WorkspaceHost;
  /** 进哪个目录（启动那一趟是 `process.cwd()`）；远端那一台不用它 */
  cwd: string;
  warn: Warn;
}

/**
 * 启动时进一个项目。
 *
 * 本机那一台：用当前目录（登记过就复用、没有就登记），并把它记成「上次进的那个」。
 * 远端那一台：只认记着的那一个 —— 从没记过（`null`）、或者那个项目已经不在（`workspaceById` 也是
 * `null`）就把这一问交回上层，由它摆出选择那一屏。**不拿本进程的当前目录顶上**：那是这台机器上的
 * 路径，在远端那台机器上多半压根不存在，替他挑了等于在一个别人的目录里说话。
 *
 * 本机这一路不回 `null`：拿目录换不出项目就是一次真失败（`workspace.ensure` 的那一句原话上抛）。
 */
export async function enterWorkspace(
  input: EnterWorkspaceInput,
): Promise<WorkspaceSnapshot | null> {
  if (input.workspaceHost.local) {
    const workspace = await useOrRegisterWorkspace(input.host, input.cwd);
    await rememberWorkspace(input.workspaceHost, workspace.id, input.warn);
    return workspace;
  }
  const remembered = await recallWorkspace(input.workspaceHost, input.warn);
  if (remembered === null) return null;
  return await workspaceById(input.host, remembered);
}

/**
 * 按 id 认一个项目：在 `workspace.list` 里找到就是它，找不到（那一段已经不在了、或者它本来就不在
 * 这一台上）回 `null`。
 *
 * 拿列表找而不是另开一条「按 id 查」的过程：远端那一台的项目清单本来就不大，而多一条过程就多一条
 * 线上形状要维护。失败**不吞掉成 `null`** —— 连不上那一台与「这个项目不在」是两件事，压成一句会让
 * 界面把一次断线说成「选一个项目吧」，用户选完才发现还是连不上。
 */
export async function workspaceById(
  host: WorkspaceCaller,
  workspaceId: string,
): Promise<WorkspaceSnapshot | null> {
  return (await listWorkspaces(host)).find((workspace) => workspace.id === workspaceId) ?? null;
}

/** 一个项目摆给人看的那一行：目录，加上「这个目录在不在」这一格（`exists` 是 `null` 时不补话） */
export function workspaceHint(workspace: WorkspaceSnapshot): string {
  const missing = workspace.folder.exists === false ? t("ws.folderMissing") : "";
  return `${workspace.folder.cwd}${missing}`;
}

// ─────────────────────────────── 两份记忆 ───────────────────────────────

/** 上次进的那个项目（按宿主分开记，见 {@link WorkspaceHost}） */
export async function recallWorkspace(host: WorkspaceHost, warn: Warn): Promise<string | null> {
  return await readMemoryValue(workspaceMemoryPath(), host.key, warn);
}

export async function rememberWorkspace(
  host: WorkspaceHost,
  workspaceId: string,
  warn: Warn,
): Promise<void> {
  await patchMemoryFile(
    workspaceMemoryPath(),
    { [host.key]: workspaceId },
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
  return await readMemoryValue(sessionMemoryPath(), workspaceId, warn);
}

export async function rememberSession(
  workspaceId: string,
  sessionId: string,
  warn: Warn,
): Promise<void> {
  await patchMemoryFile(
    sessionMemoryPath(),
    { [workspaceId]: sessionId },
    warn,
    "下次在这个项目里不续接那一段",
  );
}

function workspaceMemoryPath(): string {
  return join(pathsFor(cliEnv().aiZenDir).cliDir, "last-workspace.json");
}

function sessionMemoryPath(): string {
  return join(pathsFor(cliEnv().aiZenDir).cliDir, "last-session.json");
}
