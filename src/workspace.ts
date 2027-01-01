import { homedir } from "node:os";
import { join } from "node:path";

import { pathsFor } from "@ai-zen/agents-sdk";

import { cliEnv, type CliEnv } from "./env.js";
import { t } from "./i18n/index.js";
import { patchMemoryFile, readMemoryValue } from "./local-memory.js";
import { isLoopbackHost } from "./server-address.js";
import type { HostHandles } from "./server-client/index.js";

export type WorkspaceCaller = Pick<HostHandles, "client">;

export interface WorkspaceSnapshot {
  id: string;
  name: string;
  folder: { cwd: string; exists: boolean | null };
}

export type Warn = (line: string) => void;

// 键名沿用旧版的 "local"：换名会让老文件里记着的项目读不到
const LOCAL_HOST_KEY = "local";

export interface WorkspaceHost {
  readonly local: boolean;
  readonly key: string;
}

export function workspaceHost(host: {
  readonly mode: "local" | "remote";
  readonly url: string;
}): WorkspaceHost {
  if (host.mode !== "remote") return { local: true, key: LOCAL_HOST_KEY };
  return isLoopbackHost(host.url)
    ? { local: true, key: LOCAL_HOST_KEY }
    : { local: false, key: host.url };
}

export async function listWorkspaces(host: WorkspaceCaller): Promise<WorkspaceSnapshot[]> {
  const { workspaces } = await host.client.workspace.list.query();
  return workspaces.map(workspaceOf);
}

function workspaceOf(row: { id: string; name: string; cwd: string }): WorkspaceSnapshot {
  return { id: row.id, name: row.name, folder: { cwd: row.cwd, exists: null } };
}

export async function useOrRegisterWorkspace(
  host: WorkspaceCaller,
  cwd: string,
): Promise<WorkspaceSnapshot> {
  const existing = (await listWorkspaces(host)).find((workspace) => workspace.folder.cwd === cwd);
  if (existing !== undefined) return existing;
  const { workspace } = await host.client.workspace.ensure.mutate({ cwd });
  return workspaceOf(workspace);
}

interface EnterWorkspaceInput {
  host: WorkspaceCaller;
  workspaceHost: WorkspaceHost;
  cwd: string;
  warn: Warn;
  env?: CliEnv;
}

// 绝不拿本进程的当前目录给远端顶上：那是这台机器上的路径
export async function enterWorkspace(
  input: EnterWorkspaceInput,
): Promise<WorkspaceSnapshot | null> {
  if (input.workspaceHost.local) {
    const workspace = await useOrRegisterWorkspace(input.host, input.cwd);
    await rememberWorkspace(input.workspaceHost, workspace.id, input.warn, input.env);
    return workspace;
  }
  const remembered = await recallWorkspace(input.workspaceHost, input.warn, input.env);
  if (remembered === null) return null;
  return await workspaceById(input.host, remembered);
}

// 失败不吞成 null：连不上与「这个项目不在」是两件事
export async function workspaceById(
  host: WorkspaceCaller,
  workspace_id: string,
): Promise<WorkspaceSnapshot | null> {
  return (await listWorkspaces(host)).find((workspace) => workspace.id === workspace_id) ?? null;
}

export function workspaceHint(workspace: WorkspaceSnapshot): string {
  const missing = workspace.folder.exists === false ? t("ws.folderMissing") : "";
  return `${workspace.folder.cwd}${missing}`;
}

export function tildePath(cwd: string, home: string = homedir()): string {
  const base = home.replace(/[\\/]+$/, "");
  if (base === "") return cwd;
  if (cwd === base) return "~";
  for (const sep of ["/", "\\"]) {
    if (cwd.startsWith(`${base}${sep}`)) return `~${cwd.slice(base.length)}`;
  }
  return cwd;
}

export async function recallWorkspace(
  host: WorkspaceHost,
  warn: Warn,
  env: CliEnv = cliEnv(),
): Promise<string | null> {
  return await readMemoryValue(workspaceMemoryPath(env), host.key, warn);
}

export async function rememberWorkspace(
  host: WorkspaceHost,
  workspace_id: string,
  warn: Warn,
  env: CliEnv = cliEnv(),
): Promise<void> {
  await patchMemoryFile(
    workspaceMemoryPath(env),
    { [host.key]: workspace_id },
    warn,
    t("ws.forgetWorkspace"),
  );
}

export async function recallSession(
  workspace_id: string,
  warn: Warn,
  env: CliEnv = cliEnv(),
): Promise<string | null> {
  return await readMemoryValue(sessionMemoryPath(env), workspace_id, warn);
}

export async function rememberSession(
  workspace_id: string,
  session_id: string,
  warn: Warn,
  env: CliEnv = cliEnv(),
): Promise<void> {
  await patchMemoryFile(
    sessionMemoryPath(env),
    { [workspace_id]: session_id },
    warn,
    t("ws.forgetSession"),
  );
}

function workspaceMemoryPath(env: CliEnv): string {
  return join(pathsFor(env.aiZenDir).generationDir, "cli", "last-workspace.json");
}

function sessionMemoryPath(env: CliEnv): string {
  return join(pathsFor(env.aiZenDir).generationDir, "cli", "last-session.json");
}
