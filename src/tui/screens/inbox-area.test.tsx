import { afterEach, describe, expect, it } from "vitest";
import { Box } from "ink";
import { render } from "../../test-support/ink.js";
import { DEFAULT_LOCALE, setLocale, t } from "../../i18n/index.js";
import { InboxArea, inboxAreaWidth, INBOX_MAX_ROWS } from "../components.js";
import { displayWidth } from "../text.js";
import type { InboxItem } from "../../session.js";

afterEach(() => setLocale(DEFAULT_LOCALE));

const lines = (frame: string) => frame.split("\n").filter((line) => line.trim().length > 0);

function item(preview: string, overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    message_id: `m-${preview}`,
    source: { kind: "user" },
    created_at: 1,
    priority: "high",
    preview,
    ...overrides,
  };
}

describe("InboxArea：显示规则", () => {
  it("① 0 条 → 整块不渲染、不占行", () => {
    setLocale("zh");
    const { lastFrame, unmount } = render(
      <Box flexDirection="column" width={60}>
        <InboxArea items={[]} columns={60} />
      </Box>,
    );
    expect(lines(lastFrame() ?? "")).toHaveLength(0);
    unmount();
  });

  it("② 一条 → 显示 preview 与「排队中」前缀", () => {
    setLocale("zh");
    const { lastFrame, unmount } = render(
      <Box flexDirection="column" width={60}>
        <InboxArea items={[item("先跑一遍测例再说")]} columns={60} />
      </Box>,
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain(t("inbox.pending"));
    expect(frame).toContain("先跑一遍测例再说");
    expect(lines(frame)).toHaveLength(1);
    unmount();
  });

  it("②-b 优先级写在每条最前面：high / low 原样上屏", () => {
    setLocale("zh");
    const { lastFrame, unmount } = render(
      <Box flexDirection="column" width={60}>
        <InboxArea
          columns={60}
          items={[
            item("高优先级那句", { priority: "high" }),
            item("低优先级那句", { priority: "low" }),
          ]}
        />
      </Box>,
    );
    const rendered = lines(lastFrame() ?? "");
    expect(rendered[0]?.trimStart().startsWith("high")).toBe(true);
    expect(rendered[1]?.trimStart().startsWith("low")).toBe(true);
    unmount();
  });

  it("③ 四条 → 只渲染 3 行，第 3 行是「还有 2 条」（前两行照常显示前两条）", () => {
    setLocale("zh");
    const items = [item("第一句"), item("第二句"), item("第三句"), item("第四句")];
    const { lastFrame, unmount } = render(
      <Box flexDirection="column" width={60}>
        <InboxArea items={items} columns={60} />
      </Box>,
    );
    const rendered = lines(lastFrame() ?? "");
    expect(rendered).toHaveLength(INBOX_MAX_ROWS);
    expect(rendered[0]).toContain("第一句");
    expect(rendered[1]).toContain("第二句");
    expect(rendered[2]).toContain(t("inbox.more", { n: 2 }));
    expect(rendered[2]).not.toContain("第三句");
    expect(lastFrame() ?? "").not.toContain("第四句");
    unmount();
  });

  it("④ 超宽 preview 被截断、绝不折行", () => {
    setLocale("zh");
    const preview = `${"很长的排队摘要".repeat(20)}结尾标记`;
    const { lastFrame, unmount } = render(
      <Box flexDirection="column" width={30}>
        <InboxArea items={[item(preview)]} columns={30} />
      </Box>,
    );
    const rendered = lines(lastFrame() ?? "");
    expect(rendered).toHaveLength(1);
    expect(rendered[0]).not.toContain("结尾标记");
    expect(displayWidth(rendered[0]!)).toBeLessThanOrEqual(30);
    unmount();
  });

  it("非 user 来源用来源名（超 12 字符截断），不走「排队中」词条", () => {
    setLocale("zh");
    const { lastFrame, unmount } = render(
      <Box flexDirection="column" width={60}>
        <InboxArea
          columns={60}
          items={[
            item("会话里排的一句", {
              message_id: "m-session",
              source: { kind: "agent", label: "session" },
            }),
            item("长来源名的一句", {
              message_id: "m-long",
              source: { kind: "system", label: "webhook-relay-alpha" },
            }),
          ]}
        />
      </Box>,
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("session");
    expect(frame).not.toContain(t("inbox.pending"));
    expect(frame).toContain("webhook-rela…");
    expect(frame).not.toContain("webhook-relay-alpha");
    unmount();
  });
});

describe("InboxArea：照输入块那副样子（左边色条 + 右边底色块）", () => {
  it("外框与输入块、通知栏同宽，正文让出色条与块内边距（左起 3 列）", () => {
    setLocale("zh");
    expect(inboxAreaWidth(80)).toBe(76);
    const { lastFrame, unmount } = render(
      <Box flexDirection="column" width={80}>
        <InboxArea items={[item("先跑一遍测例再说")]} columns={80} />
      </Box>,
    );
    const first = (lastFrame() ?? "").split("\n")[0] ?? "";
    expect(first.startsWith("   high")).toBe(true);
    unmount();
  });
});
