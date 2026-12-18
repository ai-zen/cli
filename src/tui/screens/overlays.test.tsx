// 选择浮层的按键语义。
//
// 只测一件在生产里真的出过事的事：浮层弹出期间，`Chat` 的两个主输入处理器都
// 因为 `isActive` 带 `!pickerState` 而失活 —— 浮层自己若只认 Esc，那习惯按 Ctrl+C
// 的人在这段等待里就完全按不动（交接 / 迁移要先选执行者，正是最容易以为卡死的地方）。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { render, waitUntilRenderFlush } from "../../test-support/ink.js";
import { DEFAULT_LOCALE, setLocale } from "../../i18n/index.js";
import { DetailOverlay, FormOverlay, PickerOverlay } from "./overlays.js";
import { until } from "../../test-support/clock.js";

// 这一组用例把界面语言锁成 zh：必须还原。`vitest.config.ts` 的 `isolate: false` 让全部文件
// 共享一个模块图，最后一个锁了语言的文什就是下一个文件读到的语言（`src/app.test.ts` 断的是
// 英文默认档）。
afterEach(() => setLocale(DEFAULT_LOCALE));

function mount(initialValue?: string) {
  const picked: (string | null)[] = [];
  const { stdin, lastFrame, unmount } = render(
    <PickerOverlay
      title="选一个"
      items={[
        { label: "A", value: "a" },
        { label: "B", value: "b" },
      ]}
      columns={80}
      maxRows={10}
      {...(initialValue === undefined ? {} : { initialValue })}
      onPick={(value) => picked.push(value)}
    />,
  );
  return { picked, stdin, frame: () => lastFrame() ?? "", unmount };
}

/** 浮层画出来、并且「按键有人接」的状态 —— 敲任何键之前都要先到这个状态 */
async function mounted(initialValue?: string) {
  const p = mount(initialValue);
  await until(() => p.frame().includes("选一个"), "选择浮层画出来");
  await waitUntilRenderFlush();
  return p;
}

describe("PickerOverlay", () => {
  it("Esc 取消：结算 null", async () => {
    const p = await mounted();
    p.stdin.write("\u001b");
    // 单键 Esc 要等 ink 自己的序列判定（~20ms）才认成 Esc —— 等它认，不猜它多久
    await until(() => p.picked.length > 0, "Esc 被结算成取消");
    expect(p.picked).toEqual([null]);
    p.unmount();
  });

  it("Ctrl+C 与 Esc 同义：结算 null（否则选择阶段无法中断）", async () => {
    const p = await mounted();
    p.stdin.write("\u0003");
    await until(() => p.picked.length > 0, "Ctrl+C 被结算成取消");
    expect(p.picked).toEqual([null]);
    p.unmount();
  });

  it("回车选中高亮项（Ctrl+C 不误伤正常选择）", async () => {
    const p = await mounted();
    p.stdin.write("\r");
    await until(() => p.picked.length > 0, "回车被结算成选中");
    expect(p.picked).toEqual(["a"]);
    p.unmount();
  });

  /**
   * 默认项（`initialValue`）：`/sessions` 与 `/load` 拿它把光标先压在当前那一段上 —— 一级回车就
   * 落在它自己身上，不用先按好几下 ↓。这里钉的是「按 value 认，算成 `SelectList` 的 `initialIndex`」。
   */
  it("给了默认项（`initialValue`）：第一下回车就交回那一个 value", async () => {
    const p = await mounted("b");
    p.stdin.write("\r");
    await until(() => p.picked.length > 0, "回车被结算成选中");
    expect(p.picked).toEqual(["b"]);
    p.unmount();
  });

  /** 默认项不在列表里（跨项目没搜到、它被删了）：退回第 0 行，不报错也不空着手 */
  it("默认项不在列表里：退回第 0 行", async () => {
    const p = await mounted("no-such-value");
    p.stdin.write("\r");
    await until(() => p.picked.length > 0, "回车被结算成选中");
    expect(p.picked).toEqual(["a"]);
    p.unmount();
  });

  /**
   * 标题折行而不是裁切。
   *
   * 破坏性动作之前那一问（`/shutdown`、`/upgrade`、`/delete`）说的就是代价：裁掉后半截等于
   * 少说一个事实，而「同机其他客户端也会断开」正好落在后半截。这里用一条长到装不下的标题，
   * 钉住末尾那一段真的画出来了。
   */
  it("长标题折行：末尾那一段不被裁掉", async () => {
    const tail = "TAIL";
    const { lastFrame, unmount } = render(
      <PickerOverlay
        title={`${"前提。".repeat(30)} ${tail}`}
        items={[{ label: "A", value: "a" }]}
        columns={80}
        maxRows={10}
        onPick={() => {}}
      />,
    );

    await until(() => (lastFrame() ?? "").includes(tail), "长标题的末尾画出来了");
    unmount();
  });
});

/**
 * 表单浮层的按键语义（状态机那一侧在 `form-fields.test.ts` 里，纯函数那侧）。
 *
 * 这里只钉「面板这一层」的三件事：字能敲进去并提交成内容、Esc 交 cancel、校验没过不关面板
 * 且焦点跳到那一格。
 */
function mountForm(buttons?: ("accept" | "decline" | "cancel")[]) {
  const answers: { action: string; content?: Record<string, unknown> }[] = [];
  const { stdin, lastFrame, unmount } = render(
    <FormOverlay
      title="填一下"
      schema={{
        type: "object",
        properties: {
          name: { type: "string", title: "名字" },
          flag: { type: "boolean", title: "开关" },
          tags: { type: "array", title: "标签", items: { type: "string", enum: ["a", "b"] } },
        },
        required: ["name"],
      }}
      columns={80}
      onAnswer={(answer) => answers.push(answer)}
      {...(buttons === undefined ? {} : { buttons })}
    />,
  );
  return { answers, stdin, frame: () => lastFrame() ?? "", unmount };
}

async function mountedForm() {
  const p = mountForm();
  await until(() => p.frame().includes("填一下"), "表单浮层画出来");
  await waitUntilRenderFlush();
  return p;
}

/** 敲一个键，再等这一次按键画出来的那一帧（{@link waitUntilRenderFlush}） */
async function key(form: { stdin: { write: (data: string) => void } }, data: string) {
  form.stdin.write(data);
  await waitUntilRenderFlush();
}

describe("FormOverlay", () => {
  // 动作与空值那几句是文案（走 `t`）：这里按中文断言
  beforeEach(() => setLocale("zh"));

  it("文本直接就能敲；枚举要回车展开；最后落到同意上回车交卷", async () => {
    const form = await mountedForm();

    // 焦点在「名字」上，直接敲 —— 不必先按回车进什么编辑态
    await key(form, "a");
    await key(form, "b");
    await until(() => form.frame().includes("ab"), "字上了屏");
    expect(form.frame()).toContain("▏");

    // ↓ 到开关、再 ↓ 到标签（枚举）：回车把候选展开
    await key(form, "\u001b[B");
    await key(form, "\u001b[B");
    await key(form, "\r");
    await until(() => form.frame().includes("[ ] a"), "候选展开了");

    // ↓ 移项光标到 b，空格勾上，回车收起
    await key(form, "\u001b[B");
    await key(form, " ");
    await until(() => form.frame().includes("[x] b"), "多选勾上了 b");
    await key(form, "\r");

    // 落到「同意」，回车交卷；焦点不再占字符（靠颜色与加粗说），这里只断言按钮画出来了
    await key(form, "\u001b[B");
    await until(() => form.frame().includes("[同意]"), "焦点落到同意上");
    await key(form, "\r");
    await until(() => form.answers.length === 1, "提交了一次");
    expect(form.answers[0]).toEqual({
      action: "accept",
      content: { name: "ab", flag: false, tags: ["b"] },
    });
    form.unmount();
  });

  it("必填没填就交卷：不关面板，焦点跳到那一格并在下面说清为什么", async () => {
    const form = await mountedForm();

    for (let step = 0; step < 3; step += 1) await key(form, "\u001b[B");
    await key(form, "\r");

    await until(() => form.frame().includes("必填"), "错误那一行画出来");
    expect(form.answers).toEqual([]);
    form.unmount();
  });

  it("Esc 交 cancel（不是替用户填一份）", async () => {
    const form = await mountedForm();

    await key(form, "\u001b");
    await until(() => form.answers.length === 1, "交了一次");
    expect(form.answers[0]).toEqual({ action: "cancel" });
    form.unmount();
  });

  it("出表单方给空按钮表：一行按钮都不画，Esc 直接交 cancel", async () => {
    const form = mountForm([]);
    await until(() => form.frame().includes("填一下"), "表单浮层画出来");
    await waitUntilRenderFlush();

    // 空按钮表：连「同意」那一行也不该有（提示行里的「同意」是键说明，不算按钮行）
    expect(form.frame()).not.toContain("[同意]");

    await key(form, "\u001b");
    await until(() => form.answers.length === 1, "交了一次");
    expect(form.answers[0]).toEqual({ action: "cancel" });
    form.unmount();
  });

  it("三个按钮在同一行，前面留一个空行", async () => {
    const form = await mountedForm();
    await until(() => form.frame().includes("同意"), "三个按钮画出来");

    const rows = form.frame().split("\n");
    const buttonAt = rows.findIndex((row) => row.includes("同意"));
    // 同一行：同意、拒绝、取消都在这一行上
    expect(rows[buttonAt]).toContain("拒绝");
    expect(rows[buttonAt]).toContain("取消");
    // 都没聚焦：整行不带方括号
    expect(rows[buttonAt]).not.toContain("[同意]");

    // 上一行去掉边框与两侧空白之后应当是空的
    // （Ink 里空的 `<Text>` 高度是 0，那一行得写一个空格才画得出来）
    const above = (rows[buttonAt - 1] ?? "").replace(/^[│\s]+|[│\s]+$/g, "");
    expect(above).toBe("");
    form.unmount();
  });

  it("按钮行上用 ← → 选到「拒绝」，回车交 decline", async () => {
    const form = await mountedForm();
    await until(() => form.frame().includes("拒绝"), "按钮行画出来");

    // ↓ 越过三个字段落在按钮行上，→ 选到「拒绝」
    for (let step = 0; step < 3; step += 1) await key(form, "\u001b[B");
    await key(form, "\u001b[C");
    await key(form, "\r");

    await until(() => form.answers.length === 1, "交了一次");
    expect(form.answers[0]).toEqual({ action: "decline" });
    form.unmount();
  });

  it("布尔回车/空格都能直接切（不用展开）", async () => {
    const form = await mountedForm();

    await key(form, "\u001b[B"); // ↓ 到开关
    await key(form, "\r");
    await until(() => form.frame().includes("[x]"), "布尔被勾上");
    await key(form, " ");
    await until(() => form.frame().includes("[ ]"), "空格又切回去");

    form.unmount();
  });
});

/**
 * 提示行：只印此刻真的能按的键。
 *
 * 这一条是被真机上的噪声逼出来的：编辑文本时提示里还挂着「空格勾选」，而那时按空格什么都不做。
 */
describe("FormOverlay：提示行", () => {
  beforeEach(() => setLocale("zh"));

  /** 一张有文本、布尔、多选的表（三项，走浏览层那套） */
  function mountThree() {
    const { stdin, lastFrame, unmount } = render(
      <FormOverlay
        title="提示"
        schema={{
          type: "object",
          properties: {
            name: { type: "string", title: "名字" },
            flag: { type: "boolean", title: "开关" },
            tags: { type: "array", title: "标签", items: { type: "string", enum: ["a", "b"] } },
          },
        }}
        columns={80}
        onAnswer={() => {}}
      />,
    );
    return { stdin, frame: () => lastFrame() ?? "", unmount };
  }

  it("编辑文本时不印「空格勾选」；编辑多选时才印", async () => {
    const form = mountThree();
    await until(() => form.frame().includes("提示"), "面板画出来");
    await waitUntilRenderFlush();

    // 焦点在文本上：没有空格提示，也没有「换选项」
    const onText = form.frame();
    expect(onText).toContain("Enter");
    expect(onText).not.toContain("Space");
    expect(onText).not.toContain("选项");

    // ↓ 到开关：布尔才有空格
    await key(form, "\u001b[B");
    await until(() => form.frame().includes("Space"), "布尔上的提示里有空格");

    // ↓ 到标签、回车展开：多选既有空格也有换选项
    await key(form, "\u001b[B");
    await key(form, "\r");
    await until(() => form.frame().includes("选项"), "展开后才有换选项");
    expect(form.frame()).toContain("Space");
    form.unmount();
  });

  it("浏览层停在布尔上才印「空格勾选」", async () => {
    const form = mountThree();
    await until(() => form.frame().includes("提示"), "面板画出来");
    await waitUntilRenderFlush();

    // 第一格是文本：没有空格提示
    expect(form.frame()).not.toContain("Space");

    await key(form, "\u001b[B"); // ↓ 到开关
    await until(() => form.frame().includes("Space"), "布尔上的提示里有空格");
    form.unmount();
  });

  it("落在按钮行上：回车说的是行内选中那一段，← → 换段时跟着换", async () => {
    const form = mountThree();
    await until(() => form.frame().includes("提示"), "面板画出来");
    await waitUntilRenderFlush();

    // ↓ 越过三个字段落在按钮行上：行内默认选中的是「同意」
    for (let step = 0; step < 3; step += 1) await key(form, "\u001b[B");
    await until(() => form.frame().includes("Enter 同意"), "提示说的是选中的那一段");
    // 站稳在按钮行上才提「行内换段」这一句
    expect(form.frame()).toContain("← →");

    await key(form, "\u001b[C"); // → 选到「拒绝」
    await until(() => form.frame().includes("Enter 拒绝"), "提示跟着选中的段换");
    form.unmount();
  });
});

/**
 * 详情浮层（`/error` 看原文的那一块）：窗口按行滚动，Esc 关掉。
 *
 * 钉的是两件在屏上真会出问题的事：内容比窗口长时必须能往下看到末尾（否则「看全」是假话），
 * 以及关得掉（一个关不掉的浮层等于把输入吃掉）。
 */
describe("DetailOverlay", () => {
  beforeEach(() => setLocale("zh"));

  function mountDetail(lines: string[]) {
    let closed = 0;
    const { stdin, lastFrame, unmount } = render(
      <DetailOverlay
        title="失败详情 1/1"
        lines={lines}
        columns={80}
        maxRows={4}
        onClose={() => {
          closed += 1;
        }}
      />,
    );
    return { stdin, frame: () => lastFrame() ?? "", closed: () => closed, unmount };
  }

  it("内容比窗口长：PageDown 之后看得到最后一行", async () => {
    const detail = mountDetail(["第 1 行", "第 2 行", "第 3 行", "第 4 行", "第 5 行", "最后一行"]);

    await until(() => detail.frame().includes("第 1 行"), "详情浮层画出来");
    expect(detail.frame()).not.toContain("最后一行");

    await waitUntilRenderFlush();
    detail.stdin.write("\u001b[6~");
    await until(() => detail.frame().includes("最后一行"), "往下翻到了末尾");
    detail.unmount();
  });

  it("Esc 关掉", async () => {
    const detail = mountDetail(["第 1 行"]);

    await until(() => detail.frame().includes("第 1 行"), "详情浮层画出来");
    await waitUntilRenderFlush();
    detail.stdin.write("\u001b");
    await until(() => detail.closed() > 0, "Esc 关掉了浮层");
    detail.unmount();
  });
});
