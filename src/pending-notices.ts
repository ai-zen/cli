import type { NoticeView } from "./session/types.js";
import type { HostConnection } from "./session/types.js";

export interface FlushPendingNoticesInput {
  connection: HostConnection;
  sessionId?: string;
  onNotice: (notice: NoticeView) => boolean | void;
}

export async function flushPendingNotices(input: FlushPendingNoticesInput): Promise<void> {
  const notices = await input.connection.api.notice.list.query(
    input.sessionId === undefined ? {} : { sessionId: input.sessionId },
  );
  if (notices.length === 0) return;

  const shown: string[] = [];
  for (const notice of notices) {
    if (input.onNotice(notice) === false) continue;
    if (notice.sessionId !== null) shown.push(notice.id);
  }
  await deleteOneByOne(input.connection, shown);
}

async function deleteOneByOne(connection: HostConnection, ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    try {
      await connection.api.notice.delete.mutate({ id });
    } catch {}
  }
}

export async function clearSessionNotices(
  connection: HostConnection,
  sessionId: string | undefined,
): Promise<void> {
  await connection.api.notice.deleteAll.mutate(sessionId === undefined ? {} : { sessionId });
}
