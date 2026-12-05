import { promises as fs } from "node:fs";
import { dirname, join } from "node:path";
import type { LogSink } from "@ai-zen/agents-logger";
import { cliEnv } from "./env.js";
import { readMemoryFile } from "./local-memory.js";
import { t } from "./i18n/index.js";
import {
  isLoopbackHost,
  parseAddress,
  webSocketUrl,
  type ConnectionSettings,
} from "./server-client/index.js";
import type { HostConnection, WorkspaceSnapshot } from "./session/types.js";

export type WorkspaceCaller = Pick<HostConnection, "api">;

export interface WorkspaceHost {
  local: boolean;
  key: string;
}

const LOCAL_HOST_KEY = "local";

export function workspaceHost(settings: ConnectionSettings): WorkspaceHost {
  if (settings.mode !== "remote") return { local: true, key: LOCAL_HOST_KEY };
  const target = parseAddress(settings.url?.trim() ?? "");
  return { local: isLoopbackHost(target.host), key: webSocketUrl(target) };
}

export async function listWorkspaces(connection: WorkspaceCaller): Promise<WorkspaceSnapshot[]> {
  const workspaces = await connection.api.workspace.list.query();
  return workspaces.map(workspaceOf);
}

function workspaceOf(row: { id: string; name: string; cwd: string }): WorkspaceSnapshot {
  return { id: row.id, name: row.name, folder: { cwd: row.cwd, exists: null } };
}

export async function workspaceById(
  connection: WorkspaceCaller,
  workspaceId: string,
): Promise<WorkspaceSnapshot | null> {
  try {
    return (
      (await listWorkspaces(connection)).find((workspace) => workspace.id === workspaceId) ?? null
    );
  } catch {
    return null;
  }
}

export async function useOrRegisterWorkspace(
  connection: WorkspaceCaller,
  cwd: string,
): Promise<WorkspaceSnapshot> {
  const existing = (await listWorkspaces(connection)).find(
    (workspace) => workspace.folder.cwd === cwd,
  );
  if (existing) return existing;
  const { workspace } = await connection.api.workspace.create.mutate({ cwd });
  return workspaceOf(workspace);
}

export interface EnterWorkspaceInput {
  connection: WorkspaceCaller;
  host: WorkspaceHost;
  cwd: string;
  logger: LogSink;
}

export async function enterWorkspace(
  input: EnterWorkspaceInput,
): Promise<WorkspaceSnapshot | null> {
  if (input.host.local) {
    const workspace = await useOrRegisterWorkspace(input.connection, input.cwd);
    await rememberWorkspace(input.host, workspace.id, input.logger);
    return workspace;
  }
  const remembered = await recallWorkspace(input.host, input.logger);
  if (remembered === null) return null;
  return await workspaceById(input.connection, remembered);
}

export function workspaceHint(workspace: WorkspaceSnapshot): string {
  const missing = workspace.folder.exists === false ? t("ws.folderMissing") : "";
  return `${workspace.folder.cwd}${missing}`;
}

function memoryPath(): string {
  return join(cliEnv().aiZenDir, "cli", "last-workspace.json");
}

export async function recallWorkspace(
  host: WorkspaceHost,
  logger: LogSink,
): Promise<string | null> {
  const read = await readMemoryFile(memoryPath(), logger);
  if (read.kind !== "value") return null;
  const value = read.entries[host.key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export async function rememberWorkspace(
  host: WorkspaceHost,
  workspaceId: string,
  logger: LogSink,
): Promise<void> {
  const path = memoryPath();
  const read = await readMemoryFile(path, logger);
  if (read.kind === "broken") return;
  const entries = read.kind === "value" ? read.entries : {};
  try {
    await fs.mkdir(dirname(path), { recursive: true });
    await fs.writeFile(path, JSON.stringify({ ...entries, [host.key]: workspaceId }, null, 2));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logger.warn(`记不住 ${path}：${reason}（下次进这台宿主时要重新选一次工作区）`);
  }
}
