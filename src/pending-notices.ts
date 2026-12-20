import type { HostHandles } from "./server-client/index.js";

type NoticesCaller = Pick<HostHandles, "api">;

export async function clearSessionNotices(
  host: NoticesCaller,
  sessionId: string | undefined,
): Promise<void> {
  await host.api["notice.clear"].mutate(sessionId === undefined ? {} : { sessionId });
}
