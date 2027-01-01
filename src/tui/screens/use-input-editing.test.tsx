import { afterEach, describe, expect, it } from "vitest";
import { render, waitUntilRenderFlush } from "../../test-support/ink.js";
import { Text, useInput } from "ink";
import { DEFAULT_LOCALE, setLocale } from "../../i18n/index.js";
import { useInputEditing } from "./use-input-editing.js";
import type { HistoryEntry } from "../../chat-history.js";
import { until } from "../../test-support/clock.js";

afterEach(() => setLocale(DEFAULT_LOCALE));

function Probe({
  initialText,
  log,
  entries,
  restored,
}: {
  initialText?: string;
  log: string[];
  entries: HistoryEntry[];
  restored: string[];
}) {
  const e = useInputEditing({
    initialText,
    notify: (text, tone) => log.push(`${tone ?? "info"}:${text}`),
    historySource: () => entries,
    restoreAttachments: (images, asset_ids) => {
      for (const image of images) restored.push(image.base64);
      for (const asset_id of asset_ids) restored.push(`asset:${asset_id}`);
    },
  });
  useInput((char) => {
    switch (char) {
      case "i":
        return e.insertAtCursor("!");
      case "e":
        return e.insertAtCursor("❤️");
      case "b":
        return e.deleteBeforeCursor();
      case "d":
        return e.deleteAfterCursor();
      case "w":
        return e.deleteWordBeforeCursor();
      case "W":
        return e.deletePrevWhitespace();
      case "k":
        return e.deleteToEndOfLine();
      case "K":
        return e.deleteToStartOfLine();
      case "y":
        return e.yank();
      case "u":
        return e.undoEdit();
      case "s":
        return e.toggleStash();
      case "h":
        return e.moveCursorToLineStart();
      case "l":
        return e.moveCursorToLineEnd();
      case "<":
        return e.moveCursor(-1);
      case ">":
        return e.moveCursor(1);
      case ",":
        return e.moveCursorByWord(-1);
      case ".":
        return e.moveCursorByWord(1);
      case "p":
        return e.historyPrev();
      case "n":
        return e.historyNext();
      case "r":
        return e.setInputText("reset");
      case "R":
        return e.replaceRange(0, 5, "@xy");
      case "Z":
        return e.replaceRange(0, 999, "z");
      case "a":
        return e.setInputText("aaa");
      case "z":
        return e.setInputText("zzz");
      case "m": {
        entries.push({ text: e.input, asset_ids: [] });
        e.clearDraft();
        return;
      }
      case "c":
        return e.clearDraft();
    }
  });
  return <Text>{`[${e.input.replace(/\n/g, "⏎")}]@${e.cursor}`}</Text>;
}

async function probe(initialText?: string) {
  const log: string[] = [];
  const entries: HistoryEntry[] = [];
  const restored: string[] = [];
  const { stdin, lastFrame, unmount } = render(
    <Probe initialText={initialText} log={log} entries={entries} restored={restored} />,
  );
  const frame = () => (lastFrame() ?? "").trim();
  await until(() => frame().startsWith("["), "探针画出来");
  await waitUntilRenderFlush();
  const press = async (char: string) => {
    await waitUntilRenderFlush();
    stdin.write(char);
    await waitUntilRenderFlush();
  };
  const type = async (text: string) => {
    for (const ch of text) await press(ch);
  };
  return { log, entries, restored, press, type, frame, unmount };
}

describe("useInputEditing", () => {
  it("初始草稿来自 initialText，光标在末尾", async () => {
    setLocale("zh");
    const p = await probe("hello");
    expect(p.frame()).toBe("[hello]@5");
    p.unmount();
  });

  it("在光标处插入，光标随之前移", async () => {
    const p = await probe("hello");
    await p.type("<<i");
    expect(p.frame()).toBe("[hel!lo]@4");
    p.unmount();
  });

  it("退格与删除按字素簇处理（emoji 不会被切半）", async () => {
    const p = await probe("a❤️b");
    await p.press("<");
    await p.press("b");
    expect(p.frame()).toBe("[ab]@1");
    await p.press("d");
    expect(p.frame()).toBe("[a]@1");
    p.unmount();
  });

  it("边界上退格 / 删除都不动（不产生空编辑）", async () => {
    const p = await probe("ab");
    await p.press("d");
    expect(p.frame()).toBe("[ab]@2");
    await p.press("h");
    await p.press("b");
    expect(p.frame()).toBe("[ab]@0");
    p.unmount();
  });

  it("删词把文本放进 kill ring，Ctrl+Y 可取回", async () => {
    const p = await probe("foo bar");
    await p.press("w");
    expect(p.frame()).toBe("[foo ]@4");
    await p.press("y");
    expect(p.frame()).toBe("[foo bar]@7");
    p.unmount();
  });

  it("Ctrl+Y 在 kill ring 里只取最近一段（更早的没有键位去取）", async () => {
    const p = await probe("one two three");
    await p.press("w");
    await p.press("K");
    expect(p.frame()).toBe("[]@0");
    await p.press("y");
    expect(p.frame()).toBe("[one two ]@8");
    await p.press("y");
    expect(p.frame()).toBe("[one two one two ]@16");
    p.unmount();
  });

  it("撤销回到上一次编辑之前", async () => {
    const p = await probe("foo bar");
    await p.press("w");
    expect(p.frame()).toBe("[foo ]@4");
    await p.press("u");
    expect(p.frame()).toBe("[foo bar]@7");
    p.unmount();
  });

  it("暂存草稿后取回，并各推一条通知", async () => {
    setLocale("zh");
    const p = await probe("draft");
    await p.press("s");
    expect(p.frame()).toBe("[]@0");
    expect(p.log).toEqual(["info:输入已暂存（按 Ctrl+S 恢复）"]);
    await p.press("s");
    expect(p.frame()).toBe("[draft]@5");
    expect(p.log[1]).toBe("info:已恢复暂存的输入");
    p.unmount();
  });

  it("行首 / 行尾只在当前行内跳（多行草稿）", async () => {
    const p = await probe("ab\ncd");
    await p.press("h");
    expect(p.frame()).toBe("[ab⏎cd]@3");
    await p.press("l");
    expect(p.frame()).toBe("[ab⏎cd]@5");
    p.unmount();
  });

  it("按词移动光标", async () => {
    const p = await probe("foo bar");
    await p.press(",");
    expect(p.frame()).toBe("[foo bar]@4");
    await p.press(",");
    expect(p.frame()).toBe("[foo bar]@0");
    await p.press(".");
    expect(p.frame()).toBe("[foo bar]@3");
    p.unmount();
  });

  it("历史：上翻逐条回溯，下翻到底回到空草稿", async () => {
    const p = await probe("");
    await p.press("a");
    await p.press("m");
    await p.press("z");
    await p.press("m");
    await p.press("p");
    expect(p.frame()).toBe("[zzz]@3");
    await p.press("p");
    expect(p.frame()).toBe("[aaa]@3");
    await p.press("n");
    expect(p.frame()).toBe("[zzz]@3");
    await p.press("n");
    expect(p.frame()).toBe("[]@0");
    p.unmount();
  });

  it("没有历史时上翻是空转（不会把光标弄乱）", async () => {
    const p = await probe("abc");
    await p.press("p");
    expect(p.frame()).toBe("[abc]@3");
    p.unmount();
  });

  it("翻到走素材上传的那条：放回的是素材 id（不塞空壳字节）", async () => {
    const p = await probe("");
    p.entries.push({ text: "看图", asset_ids: ["a-1", "a-2"] });

    await p.press("p");

    expect(p.frame()).toBe("[看图]@2");
    expect(p.restored).toEqual(["asset:a-1", "asset:a-2"]);
    p.unmount();
  });

  it("clearDraft 退出历史浏览：之后上翻从最新一条重新开始", async () => {
    const p = await probe("");
    await p.press("a");
    await p.press("m");
    await p.press("z");
    await p.press("m");
    await p.press("p");
    await p.press("p");
    expect(p.frame()).toBe("[aaa]@3");
    await p.press("c");
    expect(p.frame()).toBe("[]@0");
    await p.press("p");
    expect(p.frame()).toBe("[zzz]@3");
    p.unmount();
  });
});

describe("replaceRange（`@` 补全的落字方式）", () => {
  it("替换 [start, end) 区间，光标落到插入文本末尾", async () => {
    setLocale("zh");
    const p = await probe("hello world");
    await p.press("R");
    expect(p.frame()).toBe("[@xy world]@3");
    p.unmount();
  });

  it("替换进撤销栈：Ctrl+_ 能退回补全前（含光标位置）", async () => {
    const p = await probe("hello world");
    await p.press("R");
    expect(p.frame()).toBe("[@xy world]@3");
    await p.press("u");
    expect(p.frame()).toBe("[hello world]@11");
    p.unmount();
  });

  it("右端越界被钳制（不产生空洞或异常）", async () => {
    const p = await probe("hello");
    await p.press("Z");
    expect(p.frame()).toBe("[z]@1");
    p.unmount();
  });
});
