/**
 * `last-session.json`、`last-workspace.json`、`connection.json` 三份记忆共用的读写：答案只有三档 ——
 * 这份文件不在、读不了、读成了一张「键 → 值」的表。
 *
 * 为什么单列一档 `broken`：那三份文件都是「上一次用到哪」的记忆，读不了的时候程序要能起来，
 * 但也不能把它当空的再写回去 —— 一写回去，用户那一份记录就没了，而且看不出是怎么没的。所以写的那
 * 一半（{@link patchMemoryFile}）见到 `broken` 就一句不写。
 *
 * 为什么写也在这里：读写各写一份的时候，`broken` 那一档的判据会只在一处生效 —— 而那一处写错的结果是
 * 静默地抹掉用户记着的那几格。
 *
 * 读不出来时的那一句话通过 `logger` 交给调用方：这一处原来进 cli 日志，日志转通知那条路已经
 * 作废（它建在已删除的日志包上），所以这里只交出成品句子，去处由调用方定。
 *
 * 从不做什么：读不创建文件、不修文件、不回写；写不新增语义（它只把「键 → 值」并进去）。
 */
import { promises as fs } from "node:fs";
import { dirname } from "node:path";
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
    const shape = parsed === null ? "null" : Array.isArray(parsed) ? "数组" : typeof parsed;
    return broken(path, `顶层不是「键 → 值」的表（读到的是 ${shape}）`, logger);
  }
  return { kind: "value", entries: parsed as Record<string, unknown> };
}

function broken(path: string, reason: unknown, logger: (line: string) => void): MemoryRead {
  logger(`读不了 ${path}：${failureLogText(reason)}（按没有记录继续，文件原样不动）`);
  return { kind: "broken" };
}

/**
 * 读一格：文件不在、坏了、那一格不在或者不是非空字符串，一律 `null`（都不是异常）。
 *
 * 读不了那一种已经在 {@link readMemoryFile} 那一处说过一句，这里不再重复说。
 */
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

/**
 * 合并写回：`patch` 里给了字符串就写进去，给了 `undefined` 就把那一格去掉，**别的键原样留着**。
 *
 * 读不出来（`broken`）就**不写**：合并的底子是空的，写下去等于拿 `{}` 覆盖掉那一份文件 —— 别的
 * 项目 / 别的宿主 / 别的客户端记着的那几格当场没了，而用户看不出是怎么没的。宁可这一次不记。
 *
 * `forgotten` 是失败那句话的尾巴：「记不住」这件事的后果各是各的（记不住项目 ⇒ 下次要重选一次；
 * 记不住令牌 ⇒ 下次再填一次），调用方给的那半句才是用户要听的那半句。
 */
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
    logger(`记不住 ${path}：${failureLogText(error)}（${forgotten}）`);
  }
}
