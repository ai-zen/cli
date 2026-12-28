import type { HostHandles } from "./server-client/index.js";

type NoticesCaller = Pick<HostHandles, "client">;

export async function clearSessionNotices(
  host: NoticesCaller,
  session_id: string | undefined,
): Promise<void> {
  await host.client.notice.clear.mutate(session_id === undefined ? {} : { session_id });
}
