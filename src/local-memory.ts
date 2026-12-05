import { readFile } from "node:fs/promises";
import type { LogSink } from "@ai-zen/agents-logger";

export type MemoryRead =
  | { readonly kind: "absent" }
  | { readonly kind: "broken" }
  | { readonly kind: "value"; readonly entries: Record<string, unknown> };

export async function readMemoryFile(path: string, logger: LogSink): Promise<MemoryRead> {
  let raw: string;
  try {
    raw = await readFile(path, "utf-8");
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
    const shape = parsed === null ? "null" : Array.isArray(parsed) ? "数组" : typeof parsed;
    return broken(path, `顶层不是「键 → 值」的表（读到的是 ${shape}）`, logger);
  }
  return { kind: "value", entries: parsed as Record<string, unknown> };
}

function broken(path: string, reason: unknown, logger: LogSink): MemoryRead {
  const text = reason instanceof Error ? reason.message : String(reason);
  logger.warn(`读不了 ${path}：${text}（按没有记录继续，文件原样不动）`);
  return { kind: "broken" };
}
