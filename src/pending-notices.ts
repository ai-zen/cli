/**
 * 打开界面那一次把库里存着的通知读出来逐条上屏、上过屏的逐条删掉；手动清空按一段会话清。
 *
 * 为什么单列一层：通知那个槽位是「挂着的」。挂在某一段名下的那几条确实会随 `_notice` 那一片上流，
 * 但**全局**的那几条（线上这一格不出现）从不上任何一条流 —— 它不属于任何一段，所以只有 `notice.list`
 * 读得到。于是「把错过的补看一遍」与「这一次上屏了哪几条」是两件事：前者要按读回来的次序上屏，
 * 后者决定删哪几条。
 *
 * 保证三件：
 *
 * 1. **先上屏、后清**：反过来的话清成功而上屏失败，那条通知就在没人看见的情况下消失了；
 * 2. **逐条清**（`notice.delete({ id })`）：上屏了哪几条就清哪几条 —— 按会话清一片的代价是同一段里
 *    还没上屏的那几条跟着一起没；
 * 3. **全局通知只上屏、不清**：它不属于这一段，按 id 清掉就等于替别的客户端做了「清一条」的决定。
 *    判据是 `sessionId != null` —— 不是 `!== null`：今天线上那一格是「不出现」（读到是 `undefined`），
 *    按 `!== null` 判会把全局的通知读成「属于某一段」，于是它上屏之后又被逐条删掉（`noticeRowSchema`
 *    那一格 `z.string().nullable().optional()` 说的是同一件事）。
 *
 * 从不：自己记「哪几条上过屏」（宿主那边清掉即消失，重播因此天然不会发生）、把读那一趟的失败折成
 * 一个空数组（「宿主没接 `notice.list`」不该静默成一个永远为空的函数）。
 */
import type { HostHandles } from "./server-client/index.js";
import type { NoticeView } from "./types/index.js";

/**
 * 这一层只认过程表那一张调用口（`host.api`）：它不读连接、不读地址、不认别的格。
 * 结构上是 `HostHandles` 的一个子集，所以整台宿主原样递进来也收。
 */
export type NoticesCaller = Pick<HostHandles, "api">;

export interface FlushPendingNoticesInput {
  host: NoticesCaller;
  /**
   * 只补看这一段名下的那几条（`NoticeRow.sessionId` 给的是它）。
   * 不给就是库里全部 —— **含全局的那几条**，那是它们唯一的读法。
   */
  sessionId?: string;
  /** 上屏一次。回 `false` 是「这一屏已经走了」：那一条留着，下一次补看还能上屏 */
  onNotice: (notice: NoticeView) => boolean | void;
}

export async function flushPendingNotices(input: FlushPendingNoticesInput): Promise<void> {
  const { notices } = await input.host.api["notice.list"].query(
    input.sessionId === undefined ? {} : { sessionId: input.sessionId },
  );
  if (notices.length === 0) return;

  const shown: string[] = [];
  for (const notice of notices) {
    if (input.onNotice(notice) === false) continue;
    // 这一格不出现（读到 `undefined`）或者为 `null` 都是「全局的」
    if (notice.sessionId != null) shown.push(notice.id);
  }
  await deleteOneByOne(input.host, shown);
}

/**
 * 逐条清。
 *
 * 清失败不抛：上屏已经发生，剩下的只是宿主那一份什么时候消失（它自己按 `durationMs` 到期）。抛出去
 * 的话调用方会以为「补看这一趟没成」，而那几条已经上了屏、再补看一次还会上屏第二遍。
 */
async function deleteOneByOne(host: NoticesCaller, ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    try {
      await host.api["notice.delete"].mutate({ id });
    } catch {
      // 同上：这一条留到它自己到期，下一次补看照旧上屏
    }
  }
}

/**
 * 手动清空（命令层那一手：`/clear` 一类）。不给 `sessionId` 就是清整个库 —— 那会连全局的与其他会话
 * 的一起清掉，所以那句确认在调用方做，这里不替谁做决定。
 *
 * 失败原样抛：这一次清成没成由调用方上屏说一句（与 `flushPendingNotices` 那一条不同 —— 那一趟的
 * 主事是上屏，这一趟的主事就是清）。
 */
export async function clearSessionNotices(
  host: NoticesCaller,
  sessionId: string | undefined,
): Promise<void> {
  await host.api["notice.clear"].mutate(sessionId === undefined ? {} : { sessionId });
}
