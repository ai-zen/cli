/**
 * 表单的编辑状态机（纯函数）。
 *
 * 这一组钉住的是「按一下该变成什么」，按面板的两层分开：
 *
 * - 浏览层：↑ ↓ 在「各个字段 + 最后那个提交项」之间走，回车落到某一项上；
 * - 编辑层：落在字段上之后，箭头动的是候选，回车/Esc 退回浏览层（值留着）。
 *
 * 面板（`overlays.tsx`）只把这些状态搬到屏上，于是这些行为能在这里一条条验，不必从键盘打到屏幕上。
 */
import { describe, expect, it } from "vitest";

import type { FormSchemaView } from "../../session/types.js";
import {
  answerOf,
  applyFormKey,
  cursorOf,
  fieldNames,
  formLines,
  initialEditing,
  lineText,
  schemaRows,
  type FormEditing,
  type FormKey,
  type FormStep,
} from "./form-fields.js";

/** 一张什么形状都有的表：文本、必填文本、数字、整数（带范围）、布尔、单选、多选 */
const SCHEMA: FormSchemaView = {
  type: "object",
  properties: {
    title: { type: "string", title: "标题", default: "初稿" },
    body: { type: "string", title: "正文", maxLength: 5 },
    count: { type: "number", title: "数量", minimum: 1, maximum: 10 },
    whole: { type: "integer", title: "整数" },
    flag: { type: "boolean", title: "开关" },
    mode: { type: "string", title: "方式", enum: ["self", "no"], enumNames: ["自己", "不"] },
    tags: {
      type: "array",
      title: "标签",
      items: { type: "string", enum: ["a", "b"] },
      maxItems: 1,
    },
  },
  required: ["mode"],
};

/** 文本 TABLE：两种枚举各三个候选，用来验「同一个形状，只差一对括号」 */
const PICKS: FormSchemaView = {
  type: "object",
  properties: {
    mode: { type: "string", title: "单选", enum: ["a", "b", "c"], enumNames: ["甲", "乙", "丙"] },
    tags: { type: "array", title: "多选", items: { type: "string", enum: ["x", "y", "z"] } },
    note: { type: "string", title: "备注" },
  },
};

const TEXTS = { empty: "（空）", accept: "同意", decline: "拒绝", cancel: "取消" };

/** 按一串键，只取「状态」那一路（提交/取消由面板接） */
const press = (
  editing: FormEditing,
  keys: FormKey[],
  schema: FormSchemaView = SCHEMA,
): FormEditing =>
  keys.reduce<FormEditing>((current, key) => {
    const step = applyFormKey(current, schema, key);
    if (step.kind !== "state") throw new Error(`这一下不是状态变化：${step.kind}`);
    return step.editing;
  }, editing);

const stepOf = (editing: FormEditing, key: FormKey, schema: FormSchemaView = SCHEMA): FormStep =>
  applyFormKey(editing, schema, key);

const next = { kind: "next" } as const;
const prev = { kind: "prev" } as const;
const enter = { kind: "enter" } as const;
const escape = { kind: "escape" } as const;

/** 把焦点挪到某个字段上（浏览层一格一格走 —— 数下标太容易数错一格） */
const focusOn = (
  name: string,
  editing = initialEditing(SCHEMA),
  schema: FormSchemaView = SCHEMA,
): FormEditing => {
  let current = editing;
  for (let turn = 0; turn < fieldNames(schema).length; turn += 1) {
    if (fieldNames(schema)[current.focus] === name) return current;
    current = press(current, [next], schema);
  }
  throw new Error(`表里没有字段 ${name}`);
};

/** 进编辑层：焦点在某个字段上时按回车 */
const editing = (name: string, schema: FormSchemaView = SCHEMA, base?: FormEditing) =>
  press(focusOn(name, base ?? initialEditing(schema), schema), [enter], schema);

describe("表单：浏览层", () => {
  it("初值取表里的 default；枚举没标 default 就是没选", () => {
    const editing = initialEditing(SCHEMA);

    expect(editing.values.title).toBe("初稿");
    // 枚举不拿第一项当缺省：没选就是空串，屏上不高亮任何一项
    expect(editing.values.mode).toBe("");
    expect(editing.values.flag).toBe(false);
    expect(editing.values.tags).toEqual([]);
    expect(editing.focus).toBe(0);
    expect(editing.mode).toBe("browsing");
  });

  it("上下箭头在「字段 + 按钮那一行」之间环绕", () => {
    const names = fieldNames(SCHEMA);
    const toButtons = names.reduce<FormEditing>(
      (current) => press(current, [next]),
      initialEditing(SCHEMA),
    );
    expect(toButtons.focus).toBe(names.length);

    // 按钮是一行：再按一下就回到第一格
    expect(press(toButtons, [next]).focus).toBe(0);
    expect(press(initialEditing(SCHEMA), [prev]).focus).toBe(names.length);
  });

  it("回车按焦点说话：文本跳下一格、枚举展开、按钮行里执行选中的那一段", () => {
    const names = fieldNames(SCHEMA);

    // 文本：回车 = 下一格（没有「先进编辑」这一步）
    const afterText = press(initialEditing(SCHEMA), [enter]);
    expect(afterText.mode).toBe("browsing");
    expect(fieldNames(SCHEMA)[afterText.focus]).toBe("body");

    // 枚举：回车 = 展开候选
    expect(press(focusOn("mode"), [enter]).mode).toBe("editing");

    const onSubmit = names.reduce<FormEditing>(
      (current) => press(current, [next]),
      initialEditing(SCHEMA),
    );
    // 落在这行时行内选中的是「同意」（← → 换段）
    expect(stepOf(onSubmit, enter)).toEqual({ kind: "accept" });
    const atDecline = press(onSubmit, [{ kind: "step", delta: 1 }]);
    expect(atDecline.buttonCursor).toBe(1);
    expect(stepOf(atDecline, enter)).toEqual({ kind: "decline" });
    const atCancel = press(atDecline, [{ kind: "step", delta: 1 }]);
    expect(stepOf(atCancel, enter)).toEqual({ kind: "cancel" });
  });

  it("浏览层的文本格直接收字（那一格在焦点上就是活的），枚举上敲字什么都不发生", () => {
    const typed = press(initialEditing(SCHEMA), [{ kind: "text", input: "x" }]);
    expect(typed.values.title).toBe("初稿x");

    // 枚举没有「打字」这回事
    const atMode = press(focusOn("mode"), [{ kind: "text", input: "z" }]);
    expect(atMode.values.mode).toBe("");
  });

  it("Esc：收起时关掉整张表；枚举展开时只收起（值留着）", () => {
    expect(stepOf(initialEditing(SCHEMA), escape)).toEqual({ kind: "cancel" });

    const expanded = press(focusOn("mode"), [enter, next]);
    expect(expanded.values.mode).toBe("self");
    const collapsed = press(expanded, [escape]);
    expect(collapsed.mode).toBe("browsing");
    expect(collapsed.values.mode).toBe("self");
  });
});

describe("表单：编辑层", () => {
  it("文本收字、退格删字；`maxLength` 满了就不再长（不必先进编辑）", () => {
    const atBody = focusOn("body");
    expect(atBody.mode).toBe("browsing");

    const typed = press(atBody, [
      { kind: "text", input: "a" },
      { kind: "text", input: "b" },
      { kind: "backspace" },
      { kind: "text", input: "x" },
    ]);
    expect(typed.values.body).toBe("ax");

    const long = press(
      atBody,
      Array.from({ length: 8 }, () => ({ kind: "text", input: "z" }) as FormKey),
    );
    expect(String(long.values.body)).toHaveLength(5);
  });

  it("数字那两格只收数字、负号与小数点（字母敲不进去）", () => {
    const typed = press(focusOn("count"), [
      { kind: "text", input: "1" },
      { kind: "text", input: "a" },
      { kind: "text", input: "." },
      { kind: "text", input: "5" },
    ]);
    expect(typed.values.count).toBe("1.5");
  });

  it("单选枚举：回车进来之后 ↑ ↓（或 ← →）换候选，第一下落在靠边那一项", () => {
    const atMode = editing("mode");

    // 还没选：↓ 落到第一项、↑ 落到最后一项（不跳过任何一项）
    expect(press(atMode, [next]).values.mode).toBe("self");
    expect(press(atMode, [prev]).values.mode).toBe("no");
    // 左右箭头是同一个动作
    expect(press(atMode, [{ kind: "step", delta: 1 }]).values.mode).toBe("self");
    // 选过之后正常环绕
    const picked = press(atMode, [next]);
    expect(press(picked, [next]).values.mode).toBe("no");
    expect(press(picked, [prev]).values.mode).toBe("no");
  });

  it("多选：↑ ↓ 移项光标、空格勾上或取消（项光标按字段各自记）", () => {
    const atTags = editing("tags");
    const second = press(atTags, [next]);
    expect(cursorOf(second, "tags", SCHEMA.properties.tags!)).toBe(1);

    const picked = press(second, [{ kind: "space" }]);
    expect(picked.values.tags).toEqual(["b"]);
    expect(press(picked, [{ kind: "space" }]).values.tags).toEqual([]);
  });

  it("布尔：浏览层回车与空格都能直接切换（它没有可编辑的第二层）", () => {
    const atFlag = focusOn("flag");
    const on = press(atFlag, [enter]);
    // 还在浏览层：布尔没有第二个状态可进
    expect(on.mode).toBe("browsing");
    expect(on.values.flag).toBe(true);
    expect(press(on, [enter]).values.flag).toBe(false);

    // 空格同义：一个开关要「先进去再按空格」是没道理的
    expect(press(atFlag, [{ kind: "space" }]).values.flag).toBe(true);
    expect(press(atFlag, [{ kind: "space" }, { kind: "space" }]).values.flag).toBe(false);
  });

  it("浏览层的空格只对布尔有意义：别的字段一格都不动", () => {
    const atTitle = initialEditing(SCHEMA);
    const after = press(atTitle, [{ kind: "space" }]);
    expect(after.values.title).toBe("初稿");
    expect(after.mode).toBe("browsing");
  });

  it("只有一格的表也在浏览层打开：那一格是活的，直接收字", () => {
    const single: FormSchemaView = {
      type: "object",
      properties: { name: { type: "string", title: "名字" } },
    };
    // 一张表只有一种形状：打开在浏览层、焦点在第一格，文本格本来就是活的（不必先按回车）
    expect(initialEditing(single).mode).toBe("browsing");
    expect(press(initialEditing(single), [{ kind: "text", input: "甲" }], single).values.name).toBe(
      "甲",
    );

    // 布尔也一样：浏览层回车与空格都是切换
    const onlyBool: FormSchemaView = {
      type: "object",
      properties: { flag: { type: "boolean", title: "开关" } },
    };
    expect(initialEditing(onlyBool).mode).toBe("browsing");
    expect(press(initialEditing(onlyBool), [enter], onlyBool).values.flag).toBe(true);
  });

  it("枚举展开后回车收起（不提交）：值留着", () => {
    const done = press(editing("mode"), [next, enter]);
    expect(done.mode).toBe("browsing");
    expect(done.values.mode).toBe("self");
    expect(fieldNames(SCHEMA)[done.focus]).toBe("mode");
  });

  it("改一下输入就清掉上一次的错误（那句属于上一版草稿）", () => {
    const failed: FormEditing = { ...initialEditing(SCHEMA), error: "正文：太长" };
    expect(press(failed, [{ kind: "text", input: "a" }]).error).toBeUndefined();
  });
});

describe("表单：提交", () => {
  it("按表的声明收成内容：数字转成数字、空数字不交、布尔与多选原样", () => {
    const editing: FormEditing = {
      ...initialEditing(SCHEMA),
      values: {
        ...initialEditing(SCHEMA).values,
        mode: "self",
        count: "3",
        whole: "",
        flag: true,
        tags: ["a"],
      },
    };

    const result = answerOf(SCHEMA, editing.values);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.content).toEqual({
      title: "初稿",
      body: "",
      count: 3,
      flag: true,
      mode: "self",
      tags: ["a"],
    });
  });

  it("必填没填、数字不像数字、整数带小数、超范围、太长、多选超项数：各回一格并指出是哪一格", () => {
    const submit = (values: Record<string, string | boolean | readonly string[]>) =>
      answerOf(SCHEMA, { ...initialEditing(SCHEMA).values, mode: "self", ...values });

    expect(submit({ mode: "" })).toMatchObject({
      ok: false,
      focus: fieldNames(SCHEMA).indexOf("mode"),
    });
    expect(submit({ count: "abc" })).toMatchObject({ ok: false, focus: 2 });
    expect(submit({ whole: "1.5" })).toMatchObject({ ok: false, focus: 3 });
    expect(submit({ count: "11" })).toMatchObject({ ok: false, focus: 2 });
    expect(submit({ body: "一二三四五六" })).toMatchObject({ ok: false, focus: 1 });
    expect(submit({ tags: ["a", "b"] })).toMatchObject({ ok: false, focus: 6 });
  });

  it("`format` 那四种只挡明显不是的东西", () => {
    const schema: FormSchemaView = {
      type: "object",
      properties: {
        mail: { type: "string", format: "email" },
        link: { type: "string", format: "uri" },
        day: { type: "string", format: "date" },
        at: { type: "string", format: "date-time" },
      },
    };
    const ok = answerOf(schema, {
      mail: "a@b.co",
      link: "https://x.dev",
      day: "2026-11-25",
      at: "2026-11-25T08:00:00Z",
    });
    expect(ok.ok).toBe(true);

    expect(answerOf(schema, { mail: "ab.co", link: "x", day: "11/25", at: "早上" }).ok).toBe(false);
  });

  it("非必填的空文本照样交上去（空串是一个值，不是「没填」）", () => {
    const schema: FormSchemaView = { type: "object", properties: { note: { type: "string" } } };
    expect(answerOf(schema, { note: "" })).toEqual({ ok: true, content: { note: "" } });
  });
});

describe("表单：摊成一行行", () => {
  it("浏览层一格一行：值写显示名；动作在空行之后，各自带方括号", () => {
    const lines = formLines(PICKS, initialEditing(PICKS), TEXTS).map(lineText);

    expect(lines).toEqual([
      // 行首那一格说的是「能不能展开」：`+` 能、`-` 不能（焦点靠颜色，不占字符）
      "+ 单选：（空）",
      "+ 多选：（空）",
      "- 备注：（空）",
      // 按钮之前那一行是空的：它们是对整张表做的事，与上面那几格不是同一类
      "",
      // 三个按钮在同一行上
      " 同意  拒绝  取消 ",
    ]);
  });

  it("必填字段标签后面跟一个星号（渲染时它是红色的）", () => {
    const required: FormSchemaView = {
      type: "object",
      properties: {
        name: { type: "string", title: "名字" },
        note: { type: "string", title: "备注" },
      },
      required: ["name"],
    };
    const [first, second] = formLines(required, initialEditing(required), TEXTS);

    // 有焦点的那一格是活的：只画光标，不写「（空）」
    expect(lineText(first!)).toBe("- 名字 *：▏");
    expect(first!.star).toBe(true);
    expect(lineText(second!)).toBe("- 备注：（空）");
    expect(second!.star).toBeUndefined();
  });

  it("编辑中的文本格不写「（空）」：那儿只有一个光标", () => {
    const schema: FormSchemaView = {
      type: "object",
      properties: { name: { type: "string", title: "名字" } },
    };
    // 只有一个字段也一样：打开在浏览层、光标已经在那格里
    const lines = formLines(schema, initialEditing(schema), TEXTS).map(lineText);
    expect(lines[0]).toBe("- 名字：▏");
  });

  it("进编辑之后枚举才展开：单选 `(o)`、多选 `[x]`，同一个形状只差一对括号", () => {
    // 枚举不拿第一项当缺省：进编辑之后先选一项，才有 `(o)`
    const atMode = press(editing("mode", PICKS), [next], PICKS);
    const lines = formLines(PICKS, atMode, TEXTS).map(lineText);

    expect(lines[0]).toBe("+ 单选");
    expect(lines[1]).toBe("     (o) 甲");
    expect(lines[2]).toBe("     ( ) 乙");
    expect(lines[3]).toBe("     ( ) 丙");

    const backToBrowsing = press(atMode, [escape], PICKS);
    const multi = formLines(
      PICKS,
      press(focusOn("tags", backToBrowsing, PICKS), [enter], PICKS),
      TEXTS,
    ).map(lineText);
    expect(multi).toContain("   > [ ] x");
    expect(multi).toContain("     [ ] y");
  });

  it("按钮在同一行：行内选中的那段带方括号，颜色按段各自说", () => {
    const atButtons = fieldNames(PICKS).reduce<FormEditing>(
      (current) => press(current, [next], PICKS),
      initialEditing(PICKS),
    );
    const row = formLines(PICKS, atButtons, TEXTS).at(-1)!;
    // 焦点在这行上、行内选中的是「同意」
    expect(row.focused).toBe(true);
    // 整行不给颜色：三段的颜色由各自说（取消那一段没有颜色，整行若有色它会继承过去）
    expect(row.tone).toBeUndefined();
    expect(lineText(row)).toBe("[同意] 拒绝  取消 ");
    expect(row.segments?.map((segment) => segment.tone)).toEqual(["accept", "decline", "cancel"]);

    // ← → 换行内那一段，方括号跟着走
    const atDecline = press(atButtons, [{ kind: "step", delta: 1 }], PICKS);
    expect(lineText(formLines(PICKS, atDecline, TEXTS).at(-1)!)).toBe(" 同意 [拒绝] 取消 ");

    const atCancel = press(atDecline, [{ kind: "step", delta: 1 }], PICKS);
    expect(lineText(formLines(PICKS, atCancel, TEXTS).at(-1)!)).toBe(" 同意  拒绝 [取消]");
  });

  it("行数：字段数 + 空行 + 按钮那一行", () => {
    expect(schemaRows(PICKS)).toBe(fieldNames(PICKS).length + 2);
    expect(formLines(PICKS, initialEditing(PICKS), TEXTS)).toHaveLength(schemaRows(PICKS));
  });

  it("放不下就滚动：窗口跟着焦点走，被截掉的那一头各说一句", () => {
    // 编辑 tags（三个候选）：字段 3 + 候选 3 + 空行 1 + 按钮行 1 = 8 行，窗只给 4 行
    const lines = formLines(PICKS, editing("tags", PICKS), TEXTS, 4);

    expect(lines).toHaveLength(4);
    expect(lines.some((line) => lineText(line).includes("多选"))).toBe(true);
    expect(lineText(lines.at(-1)!)).toContain("下面还有");

    // 焦点在最末（取消）：换另一头
    const atSubmit = fieldNames(PICKS).reduce<FormEditing>(
      (current) => press(current, [next], PICKS),
      initialEditing(PICKS),
    );
    const tail = formLines(PICKS, press(press(atSubmit, [next], PICKS), [next], PICKS), TEXTS, 2);
    expect(lineText(tail[0]!)).toContain("上面还有");
  });

  it("校验失败那句排在最后（不参与滚动窗口的居中）", () => {
    const lines = formLines(PICKS, { ...initialEditing(PICKS), error: "单选：必填" }, TEXTS);
    expect(lines.at(-1)).toEqual({ text: "单选：必填", tone: "error" });
  });
});

describe("表单：只有一格的枚举（打开即展开、回车交卷）", () => {
  /** 一张只有三个候选的单选表（交接那张就是这个形状） */
  const ONE_CHOICE: FormSchemaView = {
    type: "object",
    properties: {
      mode: {
        type: "string",
        title: "方式",
        enum: ["self", "summary", "no"],
        enumNames: ["自己", "独立", "不"],
      },
    },
    required: ["mode"],
  };

  it("打开就是展开的候选；按钮表为空时一行按钮都不画", () => {
    const start = initialEditing(ONE_CHOICE);
    expect(start.mode).toBe("editing");

    // 宿主给 `buttons: []`（交接那张表单就是这么出的）：只剩候选，一个都不预选
    const lines = formLines(ONE_CHOICE, start, TEXTS, undefined, []).map(lineText);
    expect(lines).toEqual(["+ 方式 *", "     ( ) 自己", "     ( ) 独立", "     ( ) 不"]);
    expect(schemaRows(ONE_CHOICE, [])).toBe(lines.length);
  });

  it("回车直接交卷：候选已经在眼前，不必再收起一次", () => {
    const start = initialEditing(ONE_CHOICE);
    // 还没选也能按回车：交上去之后由校验说「必填」，不替用户预选第一项
    expect(stepOf(start, enter, ONE_CHOICE)).toEqual({ kind: "accept" });

    // ↓ 换候选之后的回车，交的是选中的那一档
    const second = press(start, [next], ONE_CHOICE);
    expect(second.values.mode).toBe("self");
    expect(stepOf(second, enter, ONE_CHOICE)).toEqual({ kind: "accept" });
  });

  it("Esc 一下就说取消（不再先收起候选）", () => {
    expect(stepOf(initialEditing(ONE_CHOICE), escape, ONE_CHOICE)).toEqual({ kind: "cancel" });
  });

  it("↑ ↓ 只换候选，不动焦点线", () => {
    const start = initialEditing(ONE_CHOICE);
    const second = press(start, [next], ONE_CHOICE);
    expect(second.focus).toBe(0);
    expect(second.values.mode).toBe("self");
    expect(press(start, [prev], ONE_CHOICE).values.mode).toBe("no");
  });

  it("单项是布尔时：浏览器层回车与空格都是切换", () => {
    const only: FormSchemaView = {
      type: "object",
      properties: { flag: { type: "boolean", title: "开关" } },
    };
    const start = initialEditing(only);
    expect(press(start, [enter], only).values.flag).toBe(true);
    expect(press(start, [{ kind: "space" }], only).values.flag).toBe(true);
  });
});
