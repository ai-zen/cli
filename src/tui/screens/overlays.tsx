import { useState } from "react";
import { Text, useInput } from "ink";
import { theme } from "../theme.js";
import { displayWidth, wrapText } from "../text.js";
import {
  Panel,
  panelInnerWidth,
  panelWidth,
  hintRowWidth,
  SelectList,
  SelectItem,
} from "../components.js";
import { t } from "../../i18n/index.js";
import type { FormAnswerView, FormSchemaView } from "../../types/index.js";
import {
  answerOf,
  buttonsOf,
  type FormAction,
  applyFormKey,
  fieldNames,
  formLines,
  initialEditing,
  lineText,
  type FormEditing,
  type FormKey,
  type FormLine,
} from "./form-fields.js";

/** 选择器那一行的选中标记「❯ 」占两列 —— 量宽度时得算进去，不然长标签会被右边缘切掉半列 */
const PICKER_MARKER_WIDTH = 2;

/** 选择器内容要多宽：标记 + 标签（带图标时图标与标签之间一个空格）+ 两空格 + 提示 */
function pickerContentWidth(items: readonly SelectItem<string>[]): number {
  return items.reduce((max, item) => {
    const label = displayWidth(item.icon ? `${item.icon} ${item.label}` : item.label);
    const hint = item.hint === undefined ? 0 : 2 + displayWidth(item.hint);
    return Math.max(max, PICKER_MARKER_WIDTH + label + hint);
  }, 0);
}

/** 表单内容要多宽：行是拼好的一段一段（`lineText` 把 segments、星号、尾巴都拼回来了） */
function formContentWidth(lines: readonly FormLine[]): number {
  return lines.reduce((max, line) => Math.max(max, displayWidth(lineText(line))), 0);
}

export function PickerOverlay({
  title,
  items,
  columns,
  maxRows,
  initialValue,
  onPick,
}: {
  title: string;
  items: SelectItem<string>[];
  /** 终端宽度：面板按它算自己该多宽、最多能有多宽 */
  columns: number;
  maxRows: number;
  /**
   * 打开时光标先停在哪一行，按 `value` 认（`/sessions` 与 `/load` 拿它把光标先放到当前那一段上）。
   *
   * 不传就是第 0 行；传了而它不在 `items` 里（跨项目没搜到、它被删了）也退回第 0 行 ——
   * 光标总得压在一行上，而「那一行没了」不是能报给人的一声错。
   */
  initialValue?: string;
  onPick: (value: string | null) => void;
}) {
  useInput((input, key) => {
    if (key.escape || (key.ctrl && input === "c")) onPick(null);
  });
  const hints: [string, string][] = [
    ["↑ ↓", t("ui.select")],
    ["Enter", t("ui.confirm")],
    ["Esc", t("ui.cancel")],
  ];
  const titleText = `? ${title}`;
  // 默认选中的那一行：按 `value` 认。没给与找不到（`-1`）同一条路 —— 都落回第 0 行
  const found =
    initialValue === undefined ? -1 : items.findIndex((item) => item.value === initialValue);
  const initialIndex = Math.max(0, found);
  const width = panelWidth(
    columns,
    Math.max(pickerContentWidth(items), hintRowWidth(hints), displayWidth(titleText)),
  );
  return (
    <Panel tone={theme.accent} title={titleText} width={width} hints={hints}>
      <SelectList
        items={items}
        columns={panelInnerWidth(width)}
        maxRows={maxRows}
        initialIndex={initialIndex}
        onSelect={(v) => onPick(v)}
      />
    </Panel>
  );
}

export function FormOverlay({
  title,
  schema,
  columns,
  maxRows,
  buttons,
  onAnswer,
}: {
  title: string;
  schema: FormSchemaView;
  /** 终端宽度：面板按它算自己该多宽、最多能有多宽 */
  columns: number;
  maxRows?: number;
  buttons?: readonly FormAction[];
  onAnswer: (answer: FormAnswerView) => void;
}) {
  const [editing, setEditing] = useState<FormEditing>(() => initialEditing(schema));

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
        else return { ...current, mode: "browsing", focus: answer.focus, error: answer.reason };
        return current;
      }
      onAnswer({ action: "cancel" });
      return current;
    });
  };

  useInput((input, key) => {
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

  const hints = hintsOf(schema, editing, buttons);
  const titleText = `? ${title}`;
  const width = panelWidth(
    columns,
    Math.max(formContentWidth(lines), hintRowWidth(hints), displayWidth(titleText)),
  );

  return (
    <Panel tone={theme.warn} title={titleText} width={width} hints={hints}>
      {lines.map((line, index) => (
        <Text
          key={index}
          color={line.segments === undefined ? lineColor(line) : undefined}
          bold={line.segments === undefined ? line.focused === true : undefined}
          wrap="wrap"
        >
          {line.segments === undefined ? (line.text === "" ? " " : line.text) : null}

          {line.segments?.map((segment, at) => (
            <Text key={at} color={toneColor(segment.tone)} bold={segment.focused === true}>
              {segment.text}
            </Text>
          ))}

          {line.star === true ? <Text color={theme.error}> *</Text> : null}
          {line.rest ?? ""}
        </Text>
      ))}
    </Panel>
  );
}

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
  if (expanded && choices) out.push(["↑ ↓", t("ui.form.choose")]);

  if (toggles) out.push(["Space", t("ui.form.toggle")]);

  if (expanded) {
    const single = names.length === 1;
    out.push(
      ["Enter", single ? t("ui.form.accept") : t("ui.form.commit")],
      ["Esc", t("ui.form.back")],
    );
    return out;
  }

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
  if (onRow) out.push(["← →", t("ui.form.choose")]);
  return [["↑ ↓", t("ui.form.switch")], ...out, enter, ["Esc", t("ui.form.cancel")]];
}

/**
 * 每一行都要给一个明确的颜色 —— 没有 `undefined` 这一支。
 *
 * 从前未聚焦的行返回 `undefined`，靠的是终端默认前景色。面板铺了底色块之后那条路断了：浅色主题下
 * 默认前景色是黑的，落在 `theme.surface` 上就是一行看不见的字。所以「没有语气」这一支给
 * `theme.assistant`，那是这层底上的正文字色。取消按钮同理：不给色就等于不给字。
 */
function lineColor(line: FormLine): string {
  if (line.tone === "accept" || line.tone === "decline" || line.tone === "cancel") {
    return toneColor(line.tone);
  }
  if (line.tone === "error") return theme.error;
  return line.focused === true ? theme.accent : theme.assistant;
}

function toneColor(tone: "accept" | "decline" | "cancel"): string {
  if (tone === "accept") return theme.accent;
  if (tone === "decline") return theme.error;
  return theme.reasoning;
}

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

/**
 * 详情浮层的折行宽度：终端宽度 − 8。
 *
 * 为什么是 8：面板最宽长到「终端宽度 − 2」，再减掉色条两列与两侧内边距四列，能放字的最宽处就是
 * 「终端宽度 − 8」。这里多折一列，浮层里就会多切掉半个字 —— 折行宽度与面板内宽必须对上，所以
 * 这两个数写在一处（`panelWidth` 那边是 `PANEL_BAR_WIDTH + PANEL_PADDING_X * 2` = 6）。
 */
export function detailWindow(lines: readonly string[], columns: number): string[] {
  return lines.flatMap((line) => wrapText(line, Math.max(8, columns - 8)));
}

export function DetailOverlay({
  title,
  lines,
  columns,
  maxRows,
  onClose,
}: {
  title: string;
  lines: readonly string[];
  /** 终端宽度：面板按它算自己该多宽、最多能有多宽 */
  columns: number;
  maxRows: number;
  onClose: () => void;
}) {
  const [offset, setOffset] = useState(0);
  const rows = Math.max(1, maxRows);
  const limit = Math.max(0, lines.length - rows);
  const move = (delta: number) =>
    setOffset((current) => Math.max(0, Math.min(limit, current + delta)));

  useInput((input, key) => {
    if (key.escape || (key.ctrl && input === "c") || input === "q") {
      onClose();
      return;
    }
    if (key.upArrow) move(-1);
    else if (key.downArrow) move(1);
    else if (key.pageUp) move(-rows);
    else if (key.pageDown) move(rows);
  });

  const shown = lines.slice(offset, offset + rows);
  const hints: [string, string][] = [
    ["↑ ↓", t("ui.detail.scroll")],
    ["Esc", t("ui.detail.close")],
  ];
  const widest = lines.reduce((max, line) => Math.max(max, displayWidth(line)), 0);
  const width = panelWidth(columns, Math.max(widest, hintRowWidth(hints), displayWidth(title)));
  return (
    <Panel tone={theme.brand[0]} title={title} width={width} hints={hints}>
      {shown.map((line, index) => (
        <Text key={offset + index} color={theme.assistant} wrap="truncate">
          {line === "" ? " " : line}
        </Text>
      ))}
    </Panel>
  );
}
