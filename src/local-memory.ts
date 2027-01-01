import { promises as fs } from "node:fs";
import { dirname } from "node:path";
import { failureLogText } from "./failure.js";
import { t } from "./i18n/index.js";

export type MemoryRead =
  | { readonly kind: "absent" }
  | { readonly kind: "broken" }
  | { readonly kind: "value"; readonly entries: Record<string, unknown> };

export async function readMemoryFile(
  path: string,
  logger: (line: string) => void,
): Promise<MemoryRead> {
  let raw: string;
  try {
    raw = await fs.readFile(path, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" };
    return broken(path, error, logger);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return broken(path, error, logger);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    const shape =
      parsed === null ? "null" : Array.isArray(parsed) ? t("memory.shapeArray") : typeof parsed;
    return broken(path, t("memory.notObject", { shape }), logger);
  }
  return { kind: "value", entries: parsed as Record<string, unknown> };
}

function broken(path: string, reason: unknown, logger: (line: string) => void): MemoryRead {
  logger(t("memory.readFailed", { path, error: failureLogText(reason) }));
  return { kind: "broken" };
}

export async function readMemoryValue(
  path: string,
  key: string,
  logger: (line: string) => void,
): Promise<string | null> {
  const read = await readMemoryFile(path, logger);
  if (read.kind !== "value") return null;
  const value = read.entries[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

// 读不出来（broken）就不写：底子是空的，写下去等于拿 {} 覆盖那份文件，别人记着的键当场没了
export async function patchMemoryFile(
  path: string,
  patch: Record<string, string | undefined>,
  logger: (line: string) => void,
  forgotten: string,
): Promise<void> {
  const read = await readMemoryFile(path, logger);
  if (read.kind === "broken") return;
  const merged: Record<string, unknown> = { ...(read.kind === "value" ? read.entries : {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete merged[key];
    else merged[key] = value;
  }
  try {
    await fs.mkdir(dirname(path), { recursive: true });
    await fs.writeFile(path, JSON.stringify(merged, null, 2));
  } catch (error) {
    logger(t("memory.writeFailed", { path, error: failureLogText(error), forgotten }));
  }
}
