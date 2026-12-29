import { useEffect, useState } from "react";
import { Box, Text, useCursor, useInput } from "ink";
import { theme } from "../theme.js";
import { KeyHints } from "../components.js";
import { bottomPadding, displayWidth, graphemes, isTerminalReply } from "../text.js";
import { Header, WizardFrame, Row, textRows, padDisplay } from "./frame.js";
import { ListStep } from "./list.js";
import { t } from "../../i18n/index.js";

export type DetailFieldKind = "text" | "secret" | "number" | "enum" | "bool" | "open";

export interface DetailField {
  key: string;
  label: string;
  kind: DetailFieldKind;
  value: string;
  initial?: string;
  options?: { label: string; value: string }[];
  commit?: (raw: string) => string | null | Promise<string | null>;
  toggle?: () => string | null | Promise<string | null>;
  open?: () => void;
  readOnly?: boolean;
  confirm?: { title: string; cost: readonly string[] };
}

export interface DetailAction {
  label: string;
  run: () => Promise<string | null>;
  danger?: boolean;
  cost?: readonly string[];
}

interface DetailStepProps {
  columns: number;
  rows: number;
  title: string;
  details?: string[];
  fields: DetailField[];
  notice?: string | null;
  actions?: DetailAction[];
  onBack: () => void;
}

export function DetailStep({
  columns,
  rows,
  title,
  details,
  fields,
  actions,
  notice,
  onBack,
}: DetailStepProps) {
  const { setCursorPosition } = useCursor();
  const rowCount = Math.max(1, fields.length + (actions?.length ?? 0));
  const [index, setIndex] = useState(0);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [cursor, setCursor] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [confirming, setConfirming] = useState<number | null>(null);
  const [pendingWrite, setPendingWrite] = useState<string | null>(null);

  useEffect(() => {
    setIndex((i) => Math.min(i, Math.max(0, rowCount - 1)));
  }, [rowCount]);

  const labelWidth = Math.max(6, ...fields.map((f) => displayWidth(f.label)));
  const valueX = 2 + labelWidth + 2;
  const field = index < fields.length ? fields[index] : undefined;
  const currentAction = actions?.[index - fields.length];
  const onActionRow = Boolean(currentAction);

  const chars = graphemes(value);
  const caret = Math.max(0, Math.min(cursor, chars.length));
  const masked = field?.kind === "secret";

  const beginEdit = () => {
    if (!field || field.readOnly) return;
    const current = field.initial ?? field.value;
    setValue(current);
    setCursor(graphemes(current).length);
    setError(null);
    setEditing(true);
  };
  const update = (next: string, nextCursor: number) => {
    setValue(next);
    setCursor(nextCursor);
  };
  const insert = (text: string) =>
    update(
      chars.slice(0, caret).join("") + text + chars.slice(caret).join(""),
      caret + graphemes(text).length,
    );
  const deleteBefore = () => {
    if (caret === 0) return;
    update(chars.slice(0, caret - 1).join("") + chars.slice(caret).join(""), caret - 1);
  };
  const deleteAfter = () => {
    if (caret >= chars.length) return;
    update(chars.slice(0, caret).join("") + chars.slice(caret + 1).join(""), caret);
  };

  const apply = async (run: () => string | null | Promise<string | null>) => {
    setError(null);
    const failure = await run();
    if (failure) setError(failure);
  };

  const writeField = async (raw: string) => {
    setPendingWrite(null);
    if (!field?.commit) return;
    const failure = await field.commit(raw);
    if (failure) {
      setError(failure);
      return;
    }
    setEditing(false);
    setError(null);
  };

  const submit = async () => {
    if (!field?.commit) return;
    const raw = value.trim();
    const current = (field.initial ?? field.value).trim();
    if (raw === current) {
      setEditing(false);
      setError(null);
      return;
    }
    if (field.confirm) {
      setPendingWrite(raw);
      return;
    }
    await writeField(raw);
  };

  useInput(
    (char, key) => {
      if (isTerminalReply(char)) return;
      if (editing) {
        if (key.escape || (char === "c" && key.ctrl)) {
          setEditing(false);
          setError(null);
          return;
        }
        if (key.return) {
          void submit();
          return;
        }
        if (char === "u" && key.ctrl) {
          update("", 0);
          return;
        }
        if (key.leftArrow) {
          setCursor(Math.max(0, caret - 1));
          return;
        }
        if (key.rightArrow) {
          setCursor(Math.min(chars.length, caret + 1));
          return;
        }
        if (key.home) {
          setCursor(0);
          return;
        }
        if (key.end) {
          setCursor(chars.length);
          return;
        }
        if (key.backspace) {
          deleteBefore();
          return;
        }
        if (key.delete) {
          deleteAfter();
          return;
        }
        if (char && !key.ctrl && !key.meta) insert(char);
        return;
      }
      if (key.escape || (char === "c" && key.ctrl)) {
        onBack();
        return;
      }
      if (key.upArrow) {
        setIndex((i) => (i - 1 + rowCount) % rowCount);
        return;
      }
      if (key.downArrow) {
        setIndex((i) => (i + 1) % rowCount);
        return;
      }
      if (key.return) {
        if (currentAction) {
          setConfirming(index - fields.length);
          return;
        }
        if (!field) return;
        if (field.readOnly) return;
        if (field.kind === "bool") {
          if (field.toggle) void apply(field.toggle);
          return;
        }
        if (field.kind === "enum") {
          setChoosing(true);
          return;
        }
        if (field.kind === "open") {
          field.open?.();
          return;
        }
        beginEdit();
      }
    },
    { isActive: !choosing && confirming === null && pendingWrite === null },
  );

  const enumOptions = field?.options;
  if (choosing && field && enumOptions) {
    const target = field;
    return (
      <ListStep
        columns={columns}
        rows={rows}
        title={t("wiz.pickTitle", { label: target.label })}
        items={enumOptions.map((option) => ({
          label: option.label || t("common.empty"),
          value: option.value,
        }))}
        onPick={(picked) => {
          setChoosing(false);
          if (target.commit) void apply(() => target.commit!(picked));
        }}
        onCancel={() => setChoosing(false)}
      />
    );
  }

  if (pendingWrite !== null && field?.confirm) {
    const pending = pendingWrite;
    return (
      <ListStep
        columns={columns}
        rows={rows}
        title={field.confirm.title}
        subtitle={field.confirm.cost.join("\n")}
        items={[
          { label: t("common.yes"), value: "yes" },
          { label: t("common.no"), value: "no" },
        ]}
        onPick={(picked) => {
          if (picked === "yes") void writeField(pending);
          else {
            setPendingWrite(null);
            setEditing(false);
            setError(null);
          }
        }}
        onCancel={() => setPendingWrite(null)}
      />
    );
  }

  const target = confirming === null ? undefined : actions?.[confirming];
  if (target) {
    return (
      <ListStep
        columns={columns}
        rows={rows}
        title={t("wiz.confirmTitle", { label: target.label })}
        subtitle={[t("wiz.irreversible", { title }), ...(target.cost ?? [])].join("\n")}
        items={[
          { label: t("wiz.confirmAction", { label: target.label }), value: "yes" },
          { label: t("ui.cancel"), value: "no" },
        ]}
        onPick={(picked) => {
          setConfirming(null);
          if (picked === "yes") void apply(target.run);
        }}
        onCancel={() => setConfirming(null)}
      />
    );
  }

  const headerRows: Row[] = [
    ...textRows(title, columns, theme.accent, true),
    ...(details ?? []).flatMap((detail) => textRows(detail, columns, theme.dim)),
    ...(notice ? textRows(`✔ ${notice}`, columns, theme.ok) : []),
    ...(error ? textRows(`✖ ${error}`, columns, theme.error) : []),
  ];
  const contentLines = headerRows.length + 1 + fields.length + (actions?.length ?? 0) + 1;

  if (editing && field) {
    const shown = masked ? "•".repeat(chars.length) : value;
    const shownChars = graphemes(shown);
    setCursorPosition({
      x: valueX + displayWidth(shownChars.slice(0, caret).join("")),
      y: bottomPadding(rows, contentLines) + headerRows.length + 1 + index,
    });
  } else {
    setCursorPosition(undefined);
  }

  const hints: [string, string][] = editing
    ? masked
      ? [
          ["Enter", t("ui.save")],
          ["Tab", t("ui.plainOrMasked")],
          ["Esc", t("ui.cancel")],
        ]
      : [
          ["Enter", t("ui.save")],
          ["Esc", t("ui.cancel")],
        ]
    : onActionRow
      ? [
          ["Enter", t("ui.run")],
          ["↑ ↓", t("ui.move")],
          ["Esc", t("ui.back")],
        ]
      : field?.readOnly
        ? [
            ["↑ ↓", t("ui.move")],
            ["Esc", t("ui.back")],
          ]
        : field?.kind === "bool"
          ? [
              ["Enter", t("ui.toggle")],
              ["↑ ↓", t("ui.move")],
              ["Esc", t("ui.back")],
            ]
          : field?.kind === "enum"
            ? [
                ["Enter", t("ui.select")],
                ["↑ ↓", t("ui.move")],
                ["Esc", t("ui.back")],
              ]
            : field?.kind === "open"
              ? [
                  ["Enter", t("ui.open")],
                  ["↑ ↓", t("ui.move")],
                  ["Esc", t("ui.back")],
                ]
              : [
                  ["Enter", t("ui.edit")],
                  ["↑ ↓", t("ui.move")],
                  ["Esc", t("ui.back")],
                ];

  return (
    <WizardFrame columns={columns} rows={rows} contentLines={contentLines}>
      <Header rows={headerRows} />
      <Box marginTop={1} flexDirection="column" paddingX={1}>
        {fields.map((f, i) => {
          const selected = i === index;
          const active = editing && selected;
          const rowMasked = f.kind === "secret";
          let before = f.value;
          let at = "";
          let after = "";
          if (active) {
            const shown = rowMasked ? "•".repeat(chars.length) : value;
            const shownChars = graphemes(shown);
            before = shownChars.slice(0, caret).join("");
            at = shownChars[caret] ?? " ";
            after = shownChars.slice(caret + 1).join("");
          }
          return (
            <Text key={f.key} wrap="truncate">
              <Text color={selected ? theme.brand[0] : theme.faint}>{selected ? "❯ " : "  "}</Text>
              <Text bold={selected} color={selected ? theme.highlight : theme.assistant}>
                {padDisplay(f.label, labelWidth)}
              </Text>
              <Text>{"  "}</Text>
              {active ? (
                <>
                  <Text>{before}</Text>
                  <Text inverse color={theme.brand[0]}>
                    {at}
                  </Text>
                  <Text>{after}</Text>
                </>
              ) : (
                <Text color={f.kind === "text" ? theme.assistant : theme.dim}>{before}</Text>
              )}
            </Text>
          );
        })}
        {actions?.map((item, i) => {
          const selected = index === fields.length + i;
          return (
            <Text key={item.label} wrap="truncate">
              <Text color={selected ? theme.brand[0] : theme.faint}>{selected ? "❯ " : "  "}</Text>
              <Text bold={selected} color={item.danger ? theme.error : theme.assistant}>
                {padDisplay(item.label, labelWidth)}
              </Text>
            </Text>
          );
        })}
      </Box>
      <KeyHints hints={hints} />
    </WizardFrame>
  );
}
