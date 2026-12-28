import { describe, expect, it } from "vitest";

import { clearSessionNotices } from "./pending-notices.js";
import { fakeHost } from "./test-support/fake-connection.js";

describe("clearSessionNotices：手动清空只清这一段会话", () => {
  it("带 sessionId 调 notice.clear（不带 = 清整个库，会连其他会话一起清）", async () => {
    const host = fakeHost({});
    await expect(clearSessionNotices(host.handles, "conv-1")).resolves.toBeUndefined();
    expect(host.calls).toEqual([
      { procedure: "notice.clear", verb: "mutate", params: { session_id: "conv-1" } },
    ]);
  });

  it("不给 sessionId 就是清整个库（那一句确认在调用方做）", async () => {
    const host = fakeHost({});
    await clearSessionNotices(host.handles, undefined);
    expect(host.calls).toEqual([{ procedure: "notice.clear", verb: "mutate", params: {} }]);
  });

  it("失败原样抛给调用方（上屏那句话由屏幕层说）", async () => {
    const host = fakeHost({
      reply: (procedure) =>
        procedure === "notice.clear" ? new Error("宿主不认这个方法") : undefined,
    });
    await expect(clearSessionNotices(host.handles, "conv-1")).rejects.toThrow("宿主不认这个方法");
  });
});
