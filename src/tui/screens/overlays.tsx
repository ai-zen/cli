// 覆盖层：选择器（/load、/back、/model、/agent…）与表单（宿主问过来的那张表）
import { useState } from "react";
import { Box, Text, useInput } from "ink";
import { theme } from "../theme.js";
import { SelectList, KeyHints, SelectItem } from "../components.js";
import { t } from "../../i18n/index.js";
import type { FormAnswerView, FormSchemaView } from "../../session/types.js";
import {
  answerOf,
  buttonsOf,
  type FormAction,
  applyFormKey,
  fieldNames,
  formLines,
  initialEditing,
  type FormEditing,
  type FormKey,
  type FormLine,
} from "./form-fields.js";

export function PickerOverlay({
  title,
  items,
  columns,
  maxRows,
  onPick,
}: {
  title: string;
  items: SelectItem<string>[];
  columns: number;
  /**
   * 一次最多画几条候选（窗高）。由屏幕按 `pickerCapacity` 算好递进来 —— 覆盖层不知道终端
   * 行数、也不该去算（那份算式在 `layout.ts`，与「覆盖层占几行」同源）。
   *
   * 候选比窗高时列表滚动（`SelectList` 的视窗），而不是被截断或把整帧顶高。
   */
  maxRows: number;
  onPick: (value: string | null) => void;
}) {
  useInput((input, key) => {
    // Ctrl+C 与 Esc 同义：选择器阶段也属于「命令执行中」（交接 / 迁移要在这里先选执行者），
    // 只认 Esc 时，习惯 Ctrl+C 的人在这段等待里按键无响应，会以为界面已经停止响应。
    // 注：两个主输入处理器的 `isActive` 都带 `!pickerState`，此刻它们都失活，没人兼管。
    if (key.escape || (key.ctrl && input === "c")) onPick(null);
  });
  return (
    <Box
      flexDirection="column"
      marginTop={1}
      borderStyle="round"
      borderColor={theme.border}
      paddingX={2}
    >
      {/*
        标题折行而不裁切：有一类选择器是「破坏性动作之前的那一问」（`/shutdown`、`/upgrade`、
        `/delete`），它要说的是代价 —— 裁掉后半截等于少说一个事实，用户在 80 列的终端上会把
        「其他客户端也会断开」这种话正好切掉。条目仍然单行（`fitItem` 那条规矩不变：列表高度
        是按行数算的），折行的只有这一句问题本身。
      */}
      <Text color={theme.warn} wrap="wrap">
        ? {title}
      </Text>
      <Box marginTop={1}>
        <SelectList items={items} columns={columns} maxRows={maxRows} onSelect={(v) => onPick(v)} />
      </Box>
      <Box marginTop={1}>
        <KeyHints
          hints={[
            ["↑ ↓", t("ui.select")],
            ["Enter", t("ui.confirm")],
            ["Esc", t("ui.cancel")],
          ]}
        />
      </Box>
    </Box>
  );
}

/**
 * 表单覆盖层 —— 宿主问过来一张表（交接三选一、破坏性动作前确认，将来还有外部服务器发来的
 * MCP elicitation），用户在面板上逐格填。
 *
 * 面板不认识「表单」，只认识表
 *
 * 画什么全由 `requestedSchema` 决定：字符串/数字是一格草稿，布尔是一个勾，单选枚举是一行可左右
 * 切换的候选，多选枚举是一行可空格勾选的候选。交接那张三选一表单不过是「一个单选枚举字段」。
 *
 * 按键的两种事
 *
 * ↑ ↓ / Tab 换字段，← → 换选项（多选是移动项光标），空格切布尔与多选，回车提交，Esc 取消。
 * 编辑的规矩全在 `form-fields.ts` 里（纯函数，单测在那边），这一层只管把 ink 的按键翻译过去、
 * 把状态画出来。
 *
 * 校验不过不关面板：焦点跳到那一格、下面多一行说清为什么 —— 用户正在填的东西不该被丢掉。
 */
export function FormOverlay({
  title,
  schema,
  maxRows,
  buttons,
  onAnswer,
}: {
  title: string;
  schema: FormSchemaView;
  /**
   * 一次最多画几行内容（窗高）。由屏幕按布局算好递进来 —— 覆盖层不知道终端行数，也不该去算。
   *
   * 候选多的那几种字段会顶穿屏幕，所以给窗就只画窗口里那一段，窗口跟着焦点走。
   */
  maxRows?: number;
  /**
   * 面板上画哪几个按钮（出表单方给的）；不给就是三个都画。
   */
  buttons?: readonly FormAction[];
  /** 用户作答：`accept` 带内容、`decline` 明确拒绝、`cancel` 关掉没作答 */
  onAnswer: (answer: FormAnswerView) => void;
}) {
  const [editing, setEditing] = useState<FormEditing>(() => initialEditing(schema));

  /**
   * 按一下：四种去处（新的编辑状态 / 同意 / 拒绝 / 关掉）。
   *
   * 「交卷」与「关掉」由状态机说，但做的事在这一层：校验要读 `answerOf`，失败了还要把焦点
   * 跳回那一格 —— 那是面板的事，不是状态机的。
   */
  const step = (key: FormKey) => {
    setEditing((current) => {
      const result = applyFormKey(current, schema, key, buttons);
      if (result.kind === "state") return result.editing;
      if (result.kind === "decline") {
        onAnswer({ action: "decline" });
        return current;
      }
      if (result.kind === "accept") {
        const answer = answerOf(schema, current.values);
        if (answer.ok) onAnswer({ action: "accept", content: answer.content });
        // 校验没过：留在浏览层、焦点跳到那一格，下面多一行说清为什么
        else return { ...current, mode: "browsing", focus: answer.focus, error: answer.reason };
        return current;
      }
      // 关掉整块面板：交 cancel
      onAnswer({ action: "cancel" });
      return current;
    });
  };

  useInput((input, key) => {
    // Ctrl+C 与 Esc 同义（与选择器那一条同源：这段时间两个主输入处理器都失活）
    if (key.ctrl && input === "c") return step({ kind: "escape" });
    if (key.escape) return step({ kind: "escape" });
    if (key.return) return step({ kind: "enter" });

    const translated = translateKey(input, key);
    if (translated === undefined) return;
    step(translated);
  });

  const lines = formLines(
    schema,
    editing,
    {
      empty: t("ui.form.empty"),
      accept: t("ui.form.accept"),
      decline: t("ui.form.decline"),
      cancel: t("ui.form.cancel"),
    },
    maxRows,
    buttons,
  );

  return (
    <Box
      flexDirection="column"
      marginTop={1}
      borderStyle="round"
      borderColor={theme.border}
      paddingX={2}
    >
      <Text color={theme.warn} wrap="wrap">
        ? {title}
      </Text>
      <Box flexDirection="column" marginTop={1}>
        {lines.map((line, index) => (
          <Text
            // 行是摊平算出来的，没有稳定 id：位置就是它的身份（内容一变整块重算）
            key={index}
            color={line.segments === undefined ? lineColor(line) : undefined}
            // 焦点不再占一个字符：靠颜色与加粗说（`❯` 那一格去掉了）。
            // 多段那一行（按钮）的加粗归选中那一段，整行不加粗
            bold={line.segments === undefined ? line.focused === true : undefined}
            wrap="wrap"
          >
            {/* 空行要写一个空格：Ink 里空的 `<Text>` 高度是 0，那一行会缺失 */}
            {line.segments === undefined ? (line.text === "" ? " " : line.text) : null}
            {/* 按钮那一行由多段拼成，每段自带颜色（同意蓝、拒绝红、取消默认）——
                取消那一段不给颜色，而父级也不给，否则会从父级继承成强调色 */}
            {line.segments?.map((segment, at) => (
              <Text key={at} color={toneColor(segment.tone)} bold={segment.focused === true}>
                {segment.text}
              </Text>
            ))}
            {/* 必填那个星号单独上色：它说的是「不填交不上去」，不是排版装饰 */}
            {line.star === true ? <Text color={theme.error}> *</Text> : null}
            {line.rest ?? ""}
          </Text>
        ))}
      </Box>
      <Box marginTop={1}>
        {/* 两层的按键不是同一套，提示也跟着换 —— 一条固定提示总有一半是错的 */}
        <KeyHints hints={hintsOf(schema, editing, buttons)} />
      </Box>
    </Box>
  );
}

/**
 * 提示那一行：只印此刻真能按的键。
 *
 * 一条固定的提示总有一半是错的：文本里没有「空格勾选」，也没「换选项」；收起着的枚举上回车是
 * 「展开」而不是「完成」。所以先看焦点落在哪一格、那一格是什么类型、有没有展开。
 */
function hintsOf(
  schema: FormSchemaView,
  editing: FormEditing,
  buttons?: readonly FormAction[],
): [string, string][] {
  const names = fieldNames(schema);
  const focused =
    editing.focus < names.length ? schema.properties[names[editing.focus]!] : undefined;

  const choices =
    focused !== undefined &&
    (focused.type === "array" || (focused.type === "string" && focused.enum !== undefined));
  const expanded = editing.mode === "editing";
  const toggles = focused?.type === "boolean" || (choices && expanded && focused?.type === "array");

  const out: [string, string][] = [];
  // 只有展开的枚举才换选项
  if (expanded && choices) out.push(["↑ ↓", t("ui.form.choose")]);

  if (toggles) out.push(["Space", t("ui.form.toggle")]);

  if (expanded) {
    // 一格枚举：候选已经展开、回车直接交卷；其余情况回车只是收起候选
    const single = names.length === 1;
    out.push(
      ["Enter", single ? t("ui.form.accept") : t("ui.form.commit")],
      ["Esc", t("ui.form.back")],
    );
    return out;
  }

  // 收起状态：↑ ↓ 换格，回车按焦点说话。落在按钮行上时，说的是行内选中那一段 ——
  // 一行三个按钮，光标停在「拒绝」上而提示写「回车 同意」是更坏的一种错
  const shown = buttonsOf(buttons);
  const onRow = shown.length > 0 && editing.focus === names.length;
  const cursor = Math.min(Math.max(editing.buttonCursor, 0), Math.max(shown.length - 1, 0));
  const chosen = onRow ? shown[cursor] : undefined;
  const onAccept = chosen === "accept";
  const onDecline = chosen === "decline";
  const onCancel = chosen === "cancel";
  const enter: [string, string] = [
    "Enter",
    onAccept
      ? t("ui.form.accept")
      : onDecline
        ? t("ui.form.decline")
        : onCancel
          ? t("ui.form.cancel")
          : choices
            ? t("ui.form.expand")
            : focused?.type === "boolean"
              ? t("ui.form.toggle")
              : t("ui.form.next"),
  ];
  // 行内换段是 ← →：只有真站在按钮行上才提这一句
  if (onRow) out.push(["← →", t("ui.form.choose")]);
  return [["↑ ↓", t("ui.form.switch")], ...out, enter, ["Esc", t("ui.form.cancel")]];
}

/**
 * 一行的颜色。
 *
 * 动作那三段的颜色是固定的：同意蓝、拒绝红、取消用默认色（它说的只是「关掉」，不应该抢眼）；
 * 它们还说「会发生什么」，所以与焦点无关 —— 焦点只靠方括号与加粗。
 */
function lineColor(line: FormLine): string | undefined {
  if (line.tone === "accept" || line.tone === "decline" || line.tone === "cancel") {
    return toneColor(line.tone);
  }
  if (line.tone === "error") return theme.error;
  return line.focused === true ? theme.accent : undefined;
}

/** 三态各自的颜色：同意蓝、拒绝红、取消不染色 */
function toneColor(tone: "accept" | "decline" | "cancel"): string | undefined {
  if (tone === "accept") return theme.accent;
  if (tone === "decline") return theme.error;
  return undefined;
}

/**
 * ink 的按键 → 面板认得的那几种。
 *
 * 只有一件事不在这里：回车与 Esc（它们不是「编辑」，是提交与取消，由组件自己接）。
 */
function translateKey(
  input: string,
  key: {
    tab?: boolean;
    shift?: boolean;
    upArrow?: boolean;
    downArrow?: boolean;
    leftArrow?: boolean;
    rightArrow?: boolean;
    backspace?: boolean;
    delete?: boolean;
    ctrl?: boolean;
    meta?: boolean;
  },
): FormKey | undefined {
  if (key.tab) return key.shift ? { kind: "prev" } : { kind: "next" };
  if (key.downArrow) return { kind: "next" };
  if (key.upArrow) return { kind: "prev" };
  if (key.leftArrow) return { kind: "step", delta: -1 };
  if (key.rightArrow) return { kind: "step", delta: 1 };
  if (key.backspace || key.delete) return { kind: "backspace" };
  if (input === " ") return { kind: "space" };
  if (input.length > 0 && !key.ctrl && !key.meta) return { kind: "text", input };
  return undefined;
}
