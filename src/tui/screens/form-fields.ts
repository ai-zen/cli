import { t } from "../../i18n/index.js";
import type { FormFieldView, FormSchemaView } from "../../types/index.js";

type FormValues = Record<string, string | boolean | readonly string[]>;

type FormMode = "browsing" | "editing";

export interface FormEditing {
  readonly values: FormValues;
  readonly mode: FormMode;
  readonly focus: number;
  readonly cursors: Readonly<Record<string, number>>;
  readonly buttonCursor: number;
  readonly error?: string;
}

export type FormKey =
  | { kind: "next" }
  | { kind: "prev" }
  | { kind: "step"; delta: -1 | 1 }
  | { kind: "space" }
  | { kind: "text"; input: string }
  | { kind: "backspace" }
  | { kind: "enter" }
  | { kind: "escape" };

export type FormStep =
  | { kind: "state"; editing: FormEditing }
  | { kind: "accept" }
  | { kind: "decline" }
  | { kind: "cancel" };

export function fieldNames(schema: FormSchemaView): string[] {
  return Object.keys(schema.properties);
}

function labelOf(name: string, field: FormFieldView): string {
  return field.title ?? name;
}

export function initialEditing(schema: FormSchemaView): FormEditing {
  const values: Record<string, string | boolean | readonly string[]> = {};
  for (const [name, field] of Object.entries(schema.properties)) {
    switch (field.type) {
      case "string":
        values[name] = field.default ?? "";
        break;
      case "number":
      case "integer":
        values[name] = field.default === undefined ? "" : String(field.default);
        break;
      case "boolean":
        values[name] = field.default ?? false;
        break;
      case "array":
        values[name] = field.default ?? [];
        break;
    }
  }
  return {
    values,
    mode: singleEnumOf(schema) === undefined ? "browsing" : "editing",
    focus: 0,
    cursors: {},
    buttonCursor: 0,
  };
}

function singleEnumOf(schema: FormSchemaView): { name: string; field: FormFieldView } | undefined {
  const names = fieldNames(schema);
  if (names.length !== 1) return undefined;
  const name = names[0]!;
  const field = schema.properties[name]!;
  return enumValues(field) === undefined ? undefined : { name, field };
}

const ALL_ACTIONS = ["accept", "decline", "cancel"] as const;

export type FormAction = (typeof ALL_ACTIONS)[number];

export function buttonsOf(buttons: readonly FormAction[] | undefined): FormAction[] {
  if (buttons === undefined) return [...ALL_ACTIONS];
  return ALL_ACTIONS.filter((action) => buttons.includes(action));
}

export function applyFormKey(
  editing: FormEditing,
  schema: FormSchemaView,
  key: FormKey,
  buttons?: readonly FormAction[],
): FormStep {
  const names = fieldNames(schema);
  const shown = buttonsOf(buttons);
  const actionRow = names.length;
  const hasActions = shown.length > 0;
  const cleared: FormEditing =
    editing.error === undefined ? editing : { ...editing, error: undefined };

  const slots = names.length + (hasActions ? 1 : 0);
  const move = (delta: 1 | -1): FormStep => ({
    kind: "state",
    editing: { ...cleared, focus: (cleared.focus + delta + slots) % slots },
  });
  const chosenAt = Math.min(Math.max(cleared.buttonCursor, 0), Math.max(shown.length - 1, 0));
  const chosen = shown[chosenAt];

  if (key.kind === "escape") {
    if (names.length === 1) return { kind: "cancel" };
    return cleared.mode === "editing"
      ? { kind: "state", editing: { ...cleared, mode: "browsing" } }
      : { kind: "cancel" };
  }

  if (cleared.mode === "browsing") {
    const focusedField =
      cleared.focus < names.length ? schema.properties[names[cleared.focus]!] : undefined;
    const focusedName = cleared.focus < names.length ? names[cleared.focus]! : undefined;

    switch (key.kind) {
      case "next":
      case "prev":
        return move(key.kind === "prev" ? -1 : 1);
      case "step":
        if (cleared.focus !== actionRow || !hasActions) {
          return { kind: "state", editing: cleared };
        }
        return {
          kind: "state",
          editing: {
            ...cleared,
            buttonCursor: (chosenAt + key.delta + shown.length) % shown.length,
          },
        };
      case "text":
        if (!typing(focusedField)) return { kind: "state", editing: cleared };
        return { kind: "state", editing: type(cleared, focusedName!, focusedField!, key.input) };
      case "backspace":
        if (!typing(focusedField)) return { kind: "state", editing: cleared };
        return {
          kind: "state",
          editing: backspace(cleared, focusedName!, focusedField!),
        };
      case "enter": {
        if (hasActions && cleared.focus === actionRow) {
          return chosen === "accept"
            ? { kind: "accept" }
            : chosen === "decline"
              ? { kind: "decline" }
              : { kind: "cancel" };
        }

        if (focusedField === undefined || focusedName === undefined) {
          return { kind: "state", editing: cleared };
        }
        if (focusedField.type === "boolean") {
          return { kind: "state", editing: toggle(cleared, focusedName, focusedField) };
        }
        if (enumValues(focusedField) === undefined) return move(1);
        return { kind: "state", editing: { ...cleared, mode: "editing" } };
      }
      case "space": {
        const field = schema.properties[names[cleared.focus]!];
        if (field === undefined || field.type !== "boolean") {
          return { kind: "state", editing: cleared };
        }
        return { kind: "state", editing: toggle(cleared, names[cleared.focus]!, field) };
      }
      default:
        return { kind: "state", editing: cleared };
    }
  }

  if (names.length === 0) return { kind: "state", editing: { ...cleared, mode: "browsing" } };
  const name = names[Math.min(cleared.focus, names.length - 1)]!;
  const field = schema.properties[name]!;

  switch (key.kind) {
    case "enter":
      if (singleEnumOf(schema) !== undefined) return { kind: "accept" };
      return { kind: "state", editing: { ...cleared, mode: "browsing" } };
    case "next":
    case "prev":
      return { kind: "state", editing: step(cleared, name, field, key.kind === "next" ? 1 : -1) };
    case "step":
      return { kind: "state", editing: step(cleared, name, field, key.delta) };
    case "space":
      return { kind: "state", editing: toggle(cleared, name, field) };
    case "backspace":
      return { kind: "state", editing: backspace(cleared, name, field) };
    case "text":
      return { kind: "state", editing: type(cleared, name, field, key.input) };
  }
}

function step(
  editing: FormEditing,
  name: string,
  field: FormFieldView,
  delta: -1 | 1,
): FormEditing {
  const options = enumValues(field);
  if (options === undefined || options.length === 0) return editing;

  if (field.type === "array") {
    const at = cursorOf(editing, name, field);
    return {
      ...editing,
      cursors: { ...editing.cursors, [name]: (at + delta + options.length) % options.length },
    };
  }

  const current = String(editing.values[name] ?? "");
  const at = options.indexOf(current);
  const next =
    at === -1
      ? options[delta === 1 ? 0 : options.length - 1]!
      : options[(at + delta + options.length) % options.length]!;
  return { ...editing, values: { ...editing.values, [name]: next } };
}

export function cursorOf(editing: FormEditing, name: string, field: FormFieldView): number {
  const options = enumValues(field) ?? [];
  const at = editing.cursors[name] ?? 0;
  return Math.min(Math.max(at, 0), Math.max(options.length - 1, 0));
}

function toggle(editing: FormEditing, name: string, field: FormFieldView): FormEditing {
  if (field.type === "boolean") {
    return { ...editing, values: { ...editing.values, [name]: !(editing.values[name] === true) } };
  }
  if (field.type === "array") {
    const options = field.items.enum;
    const target = options[cursorOf(editing, name, field)];
    if (target === undefined) return editing;
    const picked = (editing.values[name] as readonly string[] | undefined) ?? [];
    const next = picked.includes(target)
      ? picked.filter((item) => item !== target)
      : [...picked, target];
    return { ...editing, values: { ...editing.values, [name]: next } };
  }
  return editing;
}

function backspace(editing: FormEditing, name: string, field: FormFieldView): FormEditing {
  if (field.type !== "string" && field.type !== "number" && field.type !== "integer")
    return editing;
  const current = String(editing.values[name] ?? "");
  return { ...editing, values: { ...editing.values, [name]: current.slice(0, -1) } };
}

function type(
  editing: FormEditing,
  name: string,
  field: FormFieldView,
  input: string,
): FormEditing {
  const isText = field.type === "string";
  const isNumber = field.type === "number" || field.type === "integer";
  if (!isText && !isNumber) return editing;
  if (isNumber && !/^[0-9.\-]+$/.test(input)) return editing;

  const current = String(editing.values[name] ?? "");
  const next = current + input;
  const capped =
    field.type === "string" && field.maxLength !== undefined
      ? next.slice(0, field.maxLength)
      : next;
  return { ...editing, values: { ...editing.values, [name]: capped } };
}

function enumValues(field: FormFieldView): readonly string[] | undefined {
  if (field.type === "string") return field.enum;
  if (field.type === "array") return field.items.enum;
  return undefined;
}

function labelsOf(field: FormFieldView): readonly string[] {
  if (field.type === "string") return field.enumNames ?? field.enum ?? [];
  if (field.type === "array") return field.items.enumNames ?? field.items.enum;
  return [];
}

type SubmitResult =
  { ok: true; content: Record<string, unknown> } | { ok: false; focus: number; reason: string };

interface EnumChoice {
  readonly name: string;
  readonly items: { readonly label: string; readonly value: string }[];
  readonly initialValue?: string;
}

// 只有一个必填单选字段的表单就是一道选择题：无按钮的那种按选择器画，别画成表单（自动交接的询问就是这样一张表）
export function singleEnumChoice(schema: FormSchemaView): EnumChoice | undefined {
  const single = singleEnumOf(schema);
  if (single === undefined || single.field.type !== "string" || single.field.enum === undefined) {
    return undefined;
  }
  if (!(schema.required ?? []).includes(single.name)) return undefined;
  const options = single.field.enum;
  if (options.length === 0) return undefined;
  const labels = labelsOf(single.field);
  const initial = single.field.default;
  return {
    name: single.name,
    items: options.map((value, index) => ({ label: labels[index] ?? value, value })),
    ...(initial !== undefined && options.includes(initial) ? { initialValue: initial } : {}),
  };
}

export function answerOf(schema: FormSchemaView, values: FormValues): SubmitResult {
  const names = fieldNames(schema);
  const required = new Set(schema.required ?? []);

  for (const [index, name] of names.entries()) {
    const field = schema.properties[name]!;
    const value = values[name];
    const problem = checkField(field, value, required.has(name));
    if (problem !== undefined)
      return { ok: false, focus: index, reason: `${labelOf(name, field)}：${problem}` };
  }

  const content: Record<string, unknown> = {};
  for (const name of names) {
    const field = schema.properties[name]!;
    const value = values[name];
    if (field.type === "number" || field.type === "integer") {
      if (value === "") continue;
      content[name] = Number(value);
    } else if (field.type === "array") {
      content[name] = [...((value as readonly string[] | undefined) ?? [])];
    } else if (field.type === "boolean") {
      content[name] = value === true;
    } else {
      if (field.type === "string" && field.enum !== undefined && String(value ?? "") === "")
        continue;
      content[name] = String(value ?? "");
    }
  }
  return { ok: true, content };
}

function checkField(field: FormFieldView, value: unknown, required: boolean): string | undefined {
  switch (field.type) {
    case "string": {
      const text = typeof value === "string" ? value : "";
      if (required && text.length === 0) return t("form.required");
      if (!required && text.length === 0) return undefined;
      if (field.minLength !== undefined && text.length < field.minLength) return t("form.tooShort");
      if (field.maxLength !== undefined && text.length > field.maxLength) return t("form.tooLong");
      if (field.enum !== undefined && !field.enum.includes(text)) return t("form.notInOptions");
      return formatProblem(field.format, text);
    }
    case "number":
    case "integer": {
      const text = String(value ?? "");
      if (text.length === 0) return required ? t("form.required") : undefined;
      const parsed = Number(text);
      if (!Number.isFinite(parsed)) return t("form.number");
      if (field.type === "integer" && !Number.isInteger(parsed)) return t("form.integer");
      if (field.minimum !== undefined && parsed < field.minimum) return t("form.min");
      if (field.maximum !== undefined && parsed > field.maximum) return t("form.max");
      return undefined;
    }
    case "boolean":
      return undefined;
    case "array": {
      const picked = (value as readonly string[] | undefined) ?? [];
      if (required && picked.length === 0) return t("form.requiredChoice");
      if (!picked.every((item) => field.items.enum.includes(item)))
        return t("form.itemNotInOptions");
      if (field.minItems !== undefined && picked.length < field.minItems)
        return t("form.tooFewItems");
      if (field.maxItems !== undefined && picked.length > field.maxItems)
        return t("form.tooManyItems");
      return undefined;
    }
  }
}

function formatProblem(
  format: "email" | "uri" | "date" | "date-time" | undefined,
  text: string,
): string | undefined {
  switch (format) {
    case undefined:
      return undefined;
    case "email":
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) ? undefined : t("form.email");
    case "uri":
      return /^[a-z][a-z0-9+.-]*:\S*$/i.test(text) ? undefined : t("form.uri");
    case "date":
      return /^\d{4}-\d{2}-\d{2}$/.test(text) ? undefined : t("form.date");
    case "date-time":
      return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text) ? undefined : t("form.dateTime");
  }
}

export interface FormLine {
  readonly text: string;
  readonly star?: boolean;
  readonly rest?: string;
  readonly focused?: boolean;
  readonly tone?: "accept" | "decline" | "cancel" | "error";
  readonly segments?: readonly {
    readonly text: string;
    readonly tone: "accept" | "decline" | "cancel";
    readonly focused?: boolean;
  }[];
}

export function lineText(line: FormLine): string {
  const body =
    line.segments === undefined ? line.text : line.segments.map((segment) => segment.text).join("");
  return `${body}${line.star === true ? " *" : ""}${line.rest ?? ""}`;
}

interface FormTexts {
  readonly empty: string;
  readonly accept: string;
  readonly decline: string;
  readonly cancel: string;
}

export function formLines(
  schema: FormSchemaView,
  editing: FormEditing,
  texts: FormTexts,
  maxRows?: number,
  buttons?: readonly FormAction[],
): FormLine[] {
  const names = fieldNames(schema);
  const actionRow = names.length;
  const lines: FormLine[] = [];
  let focusAt = 0;

  for (const [index, name] of names.entries()) {
    const field = schema.properties[name]!;
    const isFocus = index === editing.focus;
    const inEditing = isFocus && editing.mode === "editing";
    if (isFocus) focusAt = lines.length;
    const marker = enumValues(field) === undefined ? "-" : "+";
    const label = labelOf(name, field);
    const options = enumValues(field);

    const star = (schema.required ?? []).includes(name) || undefined;

    if (options === undefined || !inEditing) {
      const live = isFocus && typing(field);
      const shown = live
        ? String(editing.values[name] ?? "")
        : browsingValue(field, editing.values[name], texts.empty);
      const caret = live ? "▏" : "";
      lines.push({
        text: `${marker} ${label}`,
        star,
        rest: `：${shown}${caret}`,
        focused: isFocus,
      });
      continue;
    }

    lines.push({ text: `${marker} ${label}`, star, focused: true });
    const labels = labelsOf(field);
    const picked =
      field.type === "array" ? ((editing.values[name] as readonly string[] | undefined) ?? []) : [];
    const cursor = cursorOf(editing, name, field);
    for (const [at, option] of options.entries()) {
      const mark =
        field.type === "array"
          ? picked.includes(option)
            ? "[x]"
            : "[ ]"
          : String(editing.values[name] ?? "") === option
            ? "(o)"
            : "( )";
      const pointer = field.type === "array" && at === cursor ? ">" : " ";
      lines.push({ text: `   ${pointer} ${mark} ${labels[at] ?? option}`, focused: true });
    }
  }

  const shown = buttonsOf(buttons);
  if (shown.length === 0) {
    if (editing.error !== undefined) lines.push({ text: editing.error, tone: "error" });
    return clip(lines, focusAt, maxRows);
  }

  lines.push({ text: "" });

  const labels: Record<FormAction, string> = {
    accept: texts.accept,
    decline: texts.decline,
    cancel: texts.cancel,
  };
  const onRow = editing.mode === "browsing" && editing.focus === actionRow;
  if (onRow) focusAt = lines.length;
  const cursor = Math.min(Math.max(editing.buttonCursor, 0), shown.length - 1);
  lines.push({
    text: "",
    focused: onRow,
    segments: shown.map((action, at) => ({
      text: onRow && at === cursor ? `[${labels[action]}]` : ` ${labels[action]} `,
      tone: action,
      focused: onRow && at === cursor,
    })),
  });

  if (editing.error !== undefined) lines.push({ text: editing.error, tone: "error" });
  return clip(lines, focusAt, maxRows);
}

function typing(field: FormFieldView | undefined): boolean {
  if (field === undefined) return false;
  if (field.type === "number" || field.type === "integer") return true;
  return field.type === "string" && field.enum === undefined;
}

function browsingValue(field: FormFieldView, value: unknown, emptyLabel: string): string {
  if (field.type === "boolean") return value === true ? "[x]" : "[ ]";

  const options = enumValues(field);
  if (options !== undefined) {
    const labels = labelsOf(field);
    if (field.type === "array") {
      const picked = (value as readonly string[] | undefined) ?? [];
      if (picked.length === 0) return emptyLabel;
      return picked.map((item) => labels[options.indexOf(item)] ?? item).join("、");
    }
    const at = options.indexOf(String(value ?? ""));
    return at < 0 ? emptyLabel : (labels[at] ?? options[at]!);
  }

  const text = String(value ?? "");
  return text.length === 0 ? emptyLabel : text;
}

function clip(lines: FormLine[], focusAt: number, maxRows: number | undefined): FormLine[] {
  if (maxRows === undefined || lines.length <= maxRows || maxRows <= 0) return lines;

  const half = Math.floor((maxRows - 1) / 2);
  const start = Math.min(Math.max(0, focusAt - half), lines.length - maxRows);
  const slice = lines.slice(start, start + maxRows);
  if (start > 0) slice[0] = { text: t("form.moreAbove", { n: start }) };
  const below = lines.length - (start + maxRows);
  if (below > 0) slice[slice.length - 1] = { text: t("form.moreBelow", { n: below }) };
  return slice;
}
