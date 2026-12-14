/**
 * `last-session.json` 与界面偏好两份文件共用的读法，答案是三档：这份文件不在、读不了、
 * 读成了一张「键 → 值」的表。
 *
 * 为什么单列一档 `broken`：那两份文件都是「上一次用到哪」的记忆，读不了的时候程序要能起来，
 * 但也不能把它当空的再写回去 —— 一写回去，用户那一份记录就没了，而且看不出是怎么没的。
 *
 * 读不出来时的那一句话通过 `logger` 交给调用方：这一处原来进 cli 日志，日志转通知那条路已经
 * 作废（它建在已删除的日志包上），所以这里只交出成品句子，去处由调用方定。
 *
 * 从不做什么：不创建文件、不修文件、不回写。
 */
import { readFile } from "node:fs/promises";
import { failureLogText } from "./failure.js";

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

function broken(path: string, reason: unknown, logger: (line: string) => void): MemoryRead {
  logger(`读不了 ${path}：${failureLogText(reason)}（按没有记录继续，文件原样不动）`);
  return { kind: "broken" };
}
