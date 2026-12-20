import { describe, expect, it } from "vitest";
import { render, waitUntilRenderFlush } from "../../test-support/ink.js";
import { Text, useInput } from "ink";
import { useChatViewport } from "./use-chat-viewport.js";
import { WHEEL_STEP } from "../mouse.js";

function Probe({ totalLines, visibleRows }: { totalLines: number; visibleRows: number }) {
  const vp = useChatViewport();
  const maxTop = Math.max(0, totalLines - visibleRows);
  const effectiveTop = vp.viewTop ?? maxTop;
  vp.layoutRef.current = {
    lines: [],
    totalLines,
    viewTop: effectiveTop,
    maxTop,
    scrolled: vp.viewTop != null,
    visibleRows,
  };
  useInput((char, key) => {
    if (key.pageUp) return vp.scrollByPage(-1);
    if (key.pageDown) return vp.scrollByPage(1);
    if (key.escape) return vp.scrollToBottom();
    if (key.upArrow) return vp.scrollByLine(-1);
    if (key.downArrow) return vp.scrollByLine(1);
    if (char === "[<64;10;5M") return vp.scrollByWheel(-1);
  });
  return <Text>top={vp.viewTop === null ? "null" : String(vp.viewTop)}</Text>;
}

async function probe(totalLines: number, visibleRows: number) {
  const { stdin, lastFrame, unmount } = render(
    <Probe totalLines={totalLines} visibleRows={visibleRows} />,
  );
  await waitUntilRenderFlush();
  const top = () => (lastFrame() ?? "").trim();
  const press = async (seq: string) => {
    stdin.write(seq);
    if (seq === "\u001b") await new Promise((resolve) => setTimeout(resolve, 25));
    await waitUntilRenderFlush();
  };
  return { top, press, unmount };
}

describe("useChatViewport", () => {
  it("初始贴底（viewTop 为 null）", async () => {
    const p = await probe(100, 10);
    expect(p.top()).toBe("top=null");
    p.unmount();
  });

  it("PgUp 从贴底往上翻一页（视口高 - 1 行，留一行上下文）", async () => {
    const p = await probe(100, 10);
    await p.press("\u001b[5~");
    expect(p.top()).toBe("top=81");
    p.unmount();
  });

  it("连续 PgUp 到顶后停在第 0 行（越界方向被吃掉）", async () => {
    const p = await probe(100, 10);
    for (let i = 0; i < 20 && p.top() !== "top=0"; i++) await p.press("\u001b[5~");
    expect(p.top()).toBe("top=0");
    await p.press("\u001b[5~");
    expect(p.top()).toBe("top=0");
    p.unmount();
  });

  it("往下翻回贴底后自动恢复跟随最新内容（null，而不是 0）", async () => {
    const p = await probe(100, 10);
    await p.press("\u001b[5~");
    for (let i = 0; i < 20 && p.top() !== "top=null"; i++) await p.press("\u001b[6~");
    expect(p.top()).toBe("top=null");
    p.unmount();
  });

  it("滚轮一格滚 WHEEL_STEP 行", async () => {
    const p = await probe(100, 10);
    await p.press("[<64;10;5M");
    expect(p.top()).toBe(`top=${90 - WHEEL_STEP}`);
    p.unmount();
  });

  it("按行滚动一次一行；Esc 回到底部", async () => {
    const p = await probe(100, 10);
    await p.press("\u001b[A");
    expect(p.top()).toBe("top=89");
    await p.press("\u001b[A");
    expect(p.top()).toBe("top=88");
    await p.press("\u001b[B");
    expect(p.top()).toBe("top=89");
    await p.press("\u001b");
    expect(p.top()).toBe("top=null");
    p.unmount();
  });

  it("内容不足一屏时怎么滚都贴底（clampViewTop 返回 null）", async () => {
    const p = await probe(3, 10);
    await p.press("\u001b[5~");
    expect(p.top()).toBe("top=null");
    p.unmount();
  });
});
