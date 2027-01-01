import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { render, waitUntilRenderFlush } from "../../test-support/ink.js";
import { DEFAULT_LOCALE, setLocale } from "../../i18n/index.js";
import { DetailOverlay, FormOverlay, PickerOverlay } from "./overlays.js";
import { resetTheme, theme } from "../../theme.js";
import { until } from "../../test-support/clock.js";

beforeEach(() => resetTheme());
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

  it("给了默认项（`initialValue`）：第一下回车就交回那一个 value", async () => {
    const p = await mounted("b");
    p.stdin.write("\r");
    await until(() => p.picked.length > 0, "回车被结算成选中");
    expect(p.picked).toEqual(["b"]);
    p.unmount();
  });

  it("默认项不在列表里：退回第 0 行", async () => {
    const p = await mounted("no-such-value");
    p.stdin.write("\r");
    await until(() => p.picked.length > 0, "回车被结算成选中");
    expect(p.picked).toEqual(["a"]);
    p.unmount();
  });

  it("带 tone 的选项：行首画出彩色状态指示器，标题与说明照常显示", async () => {
    const { lastFrame, unmount } = render(
      <PickerOverlay
        title="选一个"
        items={[
          { label: "第一项", value: "a", hint: "说明甲", tone: theme.running },
          { label: "第二项", value: "b", hint: "说明乙", tone: theme.ok },
        ]}
        columns={80}
        maxRows={10}
        onPick={() => {}}
      />,
    );
    await until(() => (lastFrame() ?? "").includes("说明甲"), "带状态指示器的列表画出来了");
    const frame = lastFrame() ?? "";
    expect(frame).toContain("▌ 第一项");
    expect(frame).toContain("▌ 第二项");
    expect(frame).toContain("说明乙");
    unmount();
  });

  it("放得下的长标签与长提示：列宽按全部选项算，整行原样画出、不提前截断（弹窗也用满终端宽度）", async () => {
    const label = "L".repeat(30);
    const hint = "H".repeat(40);
    const { lastFrame, unmount } = render(
      <PickerOverlay
        title="选一个"
        items={[
          { label, value: "a" },
          { label: "短项", value: "b", hint },
        ]}
        columns={80}
        maxRows={10}
        onPick={() => {}}
      />,
    );
    await until(() => (lastFrame() ?? "").includes("选一个"), "选择器画出来了");
    const frame = lastFrame() ?? "";
    expect(frame).toContain(label);
    expect(frame).toContain(hint);
    unmount();
  });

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

async function key(form: { stdin: { write: (data: string) => void } }, data: string) {
  form.stdin.write(data);
  await waitUntilRenderFlush();
}

describe("FormOverlay", () => {
  beforeEach(() => setLocale("zh"));

  it("文本直接就能敲；枚举要回车展开；最后落到同意上回车交卷", async () => {
    const form = await mountedForm();

    await key(form, "a");
    await key(form, "b");
    await until(() => form.frame().includes("ab"), "字上了屏");
    expect(form.frame()).toContain("▏");

    await key(form, "\u001b[B");
    await key(form, "\u001b[B");
    await key(form, "\r");
    await until(() => form.frame().includes("[ ] a"), "候选展开了");

    await key(form, "\u001b[B");
    await key(form, " ");
    await until(() => form.frame().includes("[x] b"), "多选勾上了 b");
    await key(form, "\r");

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
    expect(rows[buttonAt]).toContain("拒绝");
    expect(rows[buttonAt]).toContain("取消");
    expect(rows[buttonAt]).not.toContain("[同意]");

    const above = (rows[buttonAt - 1] ?? "").replace(/^[│\s]+|[│\s]+$/g, "");
    expect(above).toBe("");
    form.unmount();
  });

  it("按钮行上用 ← → 选到「拒绝」，回车交 decline", async () => {
    const form = await mountedForm();
    await until(() => form.frame().includes("拒绝"), "按钮行画出来");

    for (let step = 0; step < 3; step += 1) await key(form, "\u001b[B");
    await key(form, "\u001b[C");
    await key(form, "\r");

    await until(() => form.answers.length === 1, "交了一次");
    expect(form.answers[0]).toEqual({ action: "decline" });
    form.unmount();
  });

  it("布尔回车/空格都能直接切（不用展开）", async () => {
    const form = await mountedForm();

    await key(form, "\u001b[B");
    await key(form, "\r");
    await until(() => form.frame().includes("[x]"), "布尔被勾上");
    await key(form, " ");
    await until(() => form.frame().includes("[ ]"), "空格又切回去");

    form.unmount();
  });
});

describe("FormOverlay：提示行", () => {
  beforeEach(() => setLocale("zh"));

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

    const onText = form.frame();
    expect(onText).toContain("Enter");
    expect(onText).not.toContain("Space");
    expect(onText).not.toContain("选项");

    await key(form, "\u001b[B");
    await until(() => form.frame().includes("Space"), "布尔上的提示里有空格");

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

    expect(form.frame()).not.toContain("Space");

    await key(form, "\u001b[B");
    await until(() => form.frame().includes("Space"), "布尔上的提示里有空格");
    form.unmount();
  });

  it("落在按钮行上：回车说的是行内选中那一段，← → 换段时跟着换", async () => {
    const form = mountThree();
    await until(() => form.frame().includes("提示"), "面板画出来");
    await waitUntilRenderFlush();

    for (let step = 0; step < 3; step += 1) await key(form, "\u001b[B");
    await until(() => form.frame().includes("Enter 同意"), "提示说的是选中的那一段");
    expect(form.frame()).toContain("← →");

    await key(form, "\u001b[C");
    await until(() => form.frame().includes("Enter 拒绝"), "提示跟着选中的段换");
    form.unmount();
  });
});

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
