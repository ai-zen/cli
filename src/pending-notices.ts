import type { HostHandles } from "./server-client/index.js";

type NoticesCaller = Pick<HostHandles, "client">;

export async function clearSessionNotices(
  host: NoticesCaller,
  sessionId: string | undefined,
): Promise<void> {
  await host.client.notice.clear.mutate(sessionId === undefined ? {} : { sessionId });
}
