import { useState } from "react";
import { Box, Text, useInput } from "ink";
import { theme } from "../theme.js";
import { wrapText } from "../text.js";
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
  maxRows: number;
  onPick: (value: string | null) => void;
}) {
  useInput((input, key) => {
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

export function FormOverlay({
  title,
  schema,
  maxRows,
  buttons,
  onAnswer,
}: {
  title: string;
  schema: FormSchemaView;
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
      </Box>
      <Box marginTop={1}>
        <KeyHints hints={hintsOf(schema, editing, buttons)} />
      </Box>
    </Box>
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

function lineColor(line: FormLine): string | undefined {
  if (line.tone === "accept" || line.tone === "decline" || line.tone === "cancel") {
    return toneColor(line.tone);
  }
  if (line.tone === "error") return theme.error;
  return line.focused === true ? theme.accent : undefined;
}

function toneColor(tone: "accept" | "decline" | "cancel"): string | undefined {
  if (tone === "accept") return theme.accent;
  if (tone === "decline") return theme.error;
  return undefined;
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

export function detailWindow(lines: readonly string[], columns: number): string[] {
  const width = Math.max(8, columns - 6);
  return lines.flatMap((line) => wrapText(line, width));
}

export function DetailOverlay({
  title,
  lines,
  maxRows,
  onClose,
}: {
  title: string;
  lines: readonly string[];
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
  return (
    <Box
      flexDirection="column"
      marginTop={1}
      borderStyle="round"
      borderColor={theme.border}
      paddingX={2}
    >
      <Text color={theme.error} wrap="truncate">
        {title}
      </Text>
      <Box flexDirection="column" marginTop={1}>
        {shown.map((line, index) => (
          <Text key={offset + index} wrap="truncate">
            {line === "" ? " " : line}
          </Text>
        ))}
      </Box>
      <Box marginTop={1}>
        <KeyHints
          hints={[
            ["↑ ↓", t("ui.detail.scroll")],
            ["Esc", t("ui.detail.close")],
          ]}
        />
      </Box>
    </Box>
  );
}
