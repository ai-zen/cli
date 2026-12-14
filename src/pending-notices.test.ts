/**
 * 通知补看用例：`flushPendingNotices` 只做「查 / 上屏 / 清」这三步的顺序与粒度。
 *
 * 四件要钉住的事：
 *   1. 先上屏、后清：反过来的话清成功而上屏失败，那条通知就在没人看见的情况下消失；
 *   2. 逐条清（`notice.delete({ id })`）：上屏了哪几条就按那几条的 id 清 —— 按会话清一片，
 *      代价是同一段里还没上屏的几条跟着一起没；
 *   3. 只清真的上屏了的那几条：上屏那一侧回 `false`（屏已卸载 / 栏位不再收）的留着；
 *   4. **全局通知只上屏、不清** —— 而且今天那一格是「不出现」（读到 `undefined`），不是旧版的
 *      `null`：按 `!== null` 判会把全局的通知读成「属于某一段」，于是它上屏之后被逐条删掉。
 *      所以这一组里两种写法都造一遍（`undefined` 与 `null` 各一条）。
 *
 * 另加「手动全部清空」那一条（`clearSessionNotices`）：它走 `notice.clear` 的按会话口径，
 * 不带 `sessionId` 的那一档会抹掉其他会话还没上屏的通知。
 */
import { describe, expect, it } from "vitest";

import { clearSessionNotices, flushPendingNotices } from "./pending-notices.js";
import { fakeHost, noticeRow } from "./test-support/fake-connection.js";
import type { FakeNoticeRow } from "./test-support/fake-connection.js";

/**
 * 一台只认通知那三条过程的假宿主，库里那份通知表就是「宿主那边现在还剩哪几条」。
 *
 * 三条的口径照今天的宿主（`agents/packages/sdk/src/notice/Notices.ts`）：`notice.list` 给了
 * `sessionId` 就**只**读它自己的（全局那几条不在里面），不给就是全部；`notice.delete` 那条本来就不在
 * 时回 `{ changed: false }`（没改动，不抛错）；`notice.clear` 给了 `sessionId` 就只清那一段。
 */
function noticesHost(
  options: {
    notices?: FakeNoticeRow[];
    /** `notice.list` 额外给的那些（库里没有）：模拟「别人刚清掉」的那一刻 */
    listed?: FakeNoticeRow[];
    failList?: Error;
    deleteThrows?: Error;
  } = {},
) {
  let stored = [...(options.notices ?? [])];
  const host = fakeHost({
    reply: (procedure, params) => {
      const input = params as { sessionId?: string; id?: string } | undefined;
      switch (procedure) {
        case "notice.list": {
          if (options.failList !== undefined) return options.failList;
          const listed = [...stored, ...(options.listed ?? [])];
          const scope = input?.sessionId;
          return {
            notices: scope === undefined ? listed : listed.filter((row) => row.sessionId === scope),
          };
        }
        case "notice.delete": {
          if (options.deleteThrows !== undefined) return options.deleteThrows;
          const before = stored.length;
          stored = stored.filter((row) => row.id !== input?.id);
          return { changed: stored.length !== before };
        }
        case "notice.clear": {
          const scope = input?.sessionId;
          stored = scope === undefined ? [] : stored.filter((row) => row.sessionId !== scope);
          return {};
        }
        default:
          return undefined;
      }
    },
  });
  return { host, store: () => stored.map((row) => row.id) };
}

/** 记录上屏次序的那一口 */
function recorder() {
  const shown: string[] = [];
  return {
    shown,
    onNotice: (notice: FakeNoticeRow) => {
      shown.push(notice.id);
    },
  };
}

describe("flushPendingNotices：查 / 上屏 / 清", () => {
  it("查到的都上屏，然后**按 id 逐条**清（先上屏、后清）", async () => {
    const { host, store } = noticesHost({
      notices: [noticeRow("n-1", "conv-1"), noticeRow("n-2", "conv-1")],
    });
    const { shown, onNotice } = recorder();

    await flushPendingNotices({ host: host.handles, sessionId: "conv-1", onNotice });

    expect(shown).toEqual(["n-1", "n-2"]);
    expect(host.calls).toEqual([
      { procedure: "notice.list", verb: "query", params: { sessionId: "conv-1" } },
      { procedure: "notice.delete", verb: "mutate", params: { id: "n-1" } },
      { procedure: "notice.delete", verb: "mutate", params: { id: "n-2" } },
    ]);
    // 不发任何一次按会话清：那一片里可能有还没上屏的（这一处改的就是这个）
    expect(host.procedures()).not.toContain("notice.clear");
    expect(store()).toEqual([]);
  });

  it("三条里只上屏一条：只清那一条，另外两条还在（谁也没看见的不能被清掉）", async () => {
    const { host, store } = noticesHost({
      notices: [noticeRow("n-1", "conv-1"), noticeRow("n-2", "conv-1"), noticeRow("n-3", "conv-1")],
    });
    // 屏在念第一条的时候就卸载了：后两条没上屏（`onNotice` 回 false）
    const onNotice = (() => {
      let first = true;
      return () => {
        if (!first) return false;
        first = false;
        return true;
      };
    })();

    await flushPendingNotices({ host: host.handles, sessionId: "conv-1", onNotice });

    expect(host.calls.filter((call) => call.procedure === "notice.delete")).toEqual([
      { procedure: "notice.delete", verb: "mutate", params: { id: "n-1" } },
    ]);
    // 另外两条还在宿主那边：下一次补看还能上屏
    expect(store()).toEqual(["n-2", "n-3"]);
  });

  it("清一条已经不存在的（回执 changed: false）不算失败（别人先清掉了）", async () => {
    const { host, store } = noticesHost({
      // 库里没有这一条，`notice.delete` 会回 `{ changed: false }`
      listed: [noticeRow("gone", "conv-1")],
    });

    await expect(
      flushPendingNotices({ host: host.handles, sessionId: "conv-1", onNotice: () => true }),
    ).resolves.toBeUndefined();
    expect(store()).toEqual([]);
  });

  it("一条都没有时不上屏，也不发清理（空往返没有意义）", async () => {
    const { host } = noticesHost({});
    const { shown, onNotice } = recorder();

    await flushPendingNotices({ host: host.handles, sessionId: "conv-1", onNotice });

    expect(shown).toEqual([]);
    expect(host.procedures()).toEqual(["notice.list"]);
  });

  it("没给 sessionId：不带它查一遍（宿主给全部），全局那几条照旧留库里", async () => {
    const { host, store } = noticesHost({
      // 今天线上那一档（这一格不出现）与旧版那一档（`null`）各一条，两条都是全局的
      notices: [
        noticeRow("n-global-new"),
        noticeRow("n-global-old", null),
        noticeRow("s-1", "conv-1"),
      ],
    });
    const { shown, onNotice } = recorder();

    await flushPendingNotices({ host: host.handles, onNotice });

    expect(shown).toEqual(["n-global-new", "n-global-old", "s-1"]);
    expect(host.calls[0]).toEqual({ procedure: "notice.list", verb: "query", params: {} });
    // 会话那一条按 id 清掉；两条全局的照旧留着（属于某一段的才清 —— 全局的谁也不属于）
    expect(host.calls.slice(1)).toEqual([
      { procedure: "notice.delete", verb: "mutate", params: { id: "s-1" } },
    ]);
    expect(store()).toEqual(["n-global-new", "n-global-old"]);
  });

  it("清过的槽位在宿主那边就没了：再补看不重播（本地不记「哪几条上过屏」）", async () => {
    const { host } = noticesHost({ notices: [noticeRow("s-1", "conv-1")] });
    const { shown, onNotice } = recorder();

    await flushPendingNotices({ host: host.handles, sessionId: "conv-1", onNotice });
    await flushPendingNotices({ host: host.handles, sessionId: "conv-1", onNotice });

    expect(shown).toEqual(["s-1"]);
  });
});

describe("flushPendingNotices：失败不吞", () => {
  it("查询失败原样抛给调用方（「宿主没接 notice.*」不该静默成一个永远为空的函数）", async () => {
    const { host } = noticesHost({ failList: new Error("unknown method") });
    const { onNotice } = recorder();

    await expect(flushPendingNotices({ host: host.handles, onNotice })).rejects.toThrow(
      "unknown method",
    );
  });

  it("清理失败不抛（上屏已经发生，剩下的只是宿主那一份什么时候消失）", async () => {
    const { host } = noticesHost({
      notices: [noticeRow("n-1", "conv-1")],
      deleteThrows: new Error("clear 失败"),
    });
    const { shown, onNotice } = recorder();

    await expect(
      flushPendingNotices({ host: host.handles, sessionId: "conv-1", onNotice }),
    ).resolves.toBeUndefined();
    expect(shown).toEqual(["n-1"]);
  });
});

describe("clearSessionNotices：手动清空只清这一段会话", () => {
  it("带 sessionId 调 notice.clear（不带 = 清整个库，会连其他会话一起清）", async () => {
    const { host } = noticesHost({});

    await expect(clearSessionNotices(host.handles, "conv-1")).resolves.toBeUndefined();

    // 旧那一条叫 `notice.deleteAll`，今天叫 `notice.clear`（入参同形）
    expect(host.calls).toEqual([
      { procedure: "notice.clear", verb: "mutate", params: { sessionId: "conv-1" } },
    ]);
  });

  it("不给 sessionId 就是清整个库（那一句确认在调用方做）", async () => {
    const { host } = noticesHost({});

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
