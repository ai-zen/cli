import { useState } from "react";
import { Box, Text, useCursor, useInput } from "ink";
import type { SettingCellWithLayer } from "../../settings.js";

import { theme } from "../theme.js";
import { KeyHints, SelectList, type SelectItem } from "../components.js";
import { usableFrameRows } from "../text.js";
import { Header, Row, WizardFrame, textRows } from "../config-wizard/frame.js";
import { PromptScreen } from "../config-wizard/prompt.js";
import { t } from "../../i18n/index.js";

declare type SettingChoices = NonNullable<SettingCellWithLayer["choices"]>;

interface SettingsScreenProps {
  columns: number;
  rows: number;
  settings: readonly SettingCellWithLayer[];
  choiceLists?: Partial<Record<SettingChoices, readonly SelectItem<string>[]>>;
  onSet: (key: string, value: unknown) => Promise<string | null>;
  onBack: () => void;
  notice?: string | null;
}

type Control = "switch" | "choice" | "number" | "text";

function controlOf(row: SettingCellWithLayer): Control {
  if (row.type === "boolean") return "switch";
  if (row.values !== undefined && row.values.length > 0) return "choice";
  if (row.choices !== undefined) return "choice";
  if (row.type === "number") return "number";
  return "text";
}

function shownValue(row: SettingCellWithLayer): string {
  const value = row.value;
  if (value === null || value === undefined || value === "") return t("settings.unset");
  if (typeof value === "boolean") return value ? t("settings.on") : t("settings.off");
  return String(value);
}

function optionLabel(row: SettingCellWithLayer, value: string): string {
  if (row.type === "boolean") return value === "true" ? t("settings.on") : t("settings.off");
  return value === "" ? t("settings.unset") : value;
}

function layerNote(row: SettingCellWithLayer): string | null {
  return row.layer === "workspace" ? t("settings.fromWorkspace") : null;
}

function rowNote(row: SettingCellWithLayer): string {
  const note = layerNote(row);
  return note === null ? shownValue(row) : `${shownValue(row)} · ${note}`;
}

function rangeText(row: SettingCellWithLayer): string | null {
  const min = row.range?.min;
  const max = row.range?.max;
  if (min !== undefined && max !== undefined) return t("settings.range.both", { min, max });
  if (min !== undefined) return t("settings.range.min", { min });
  if (max !== undefined) return t("settings.range.max", { max });
  return null;
}

function parseInput(row: SettingCellWithLayer, raw: string): unknown {
  const text = raw.trim();
  if (text === "") return null;
  if (row.type !== "number") return text;
  const n = Number(text);
  return Number.isFinite(n) ? n : undefined;
}

export function SettingsScreen(props: SettingsScreenProps) {
  const { columns, rows, settings, choiceLists, onSet, onBack, notice } = props;

  const [step, setStep] = useState<
    | { kind: "list" }
    | { kind: "pick"; row: SettingCellWithLayer }
    | { kind: "type"; row: SettingCellWithLayer }
  >({ kind: "list" });
  const [said, setSaid] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const write = async (row: SettingCellWithLayer, value: unknown): Promise<void> => {
    setFailure(null);
    const failed = await onSet(row.key, value);
    if (failed !== null) {
      setFailure(failed);
      return;
    }
    setSaid(t("settings.updated", { label: row.label, value: shownValue({ ...row, value }) }));
    setStep({ kind: "list" });
  };

  if (step.kind === "pick") {
    const row = step.row;
    return (
      <SettingsList
        columns={columns}
        rows={rows}
        title={row.label}
        warning={failure}
        items={[...candidatesOf(row, choiceLists), { label: t("settings.reset"), value: RESET }]}
        onPick={(value) => {
          void write(row, value === RESET ? null : value);
        }}
        onCancel={() => {
          setFailure(null);
          setStep({ kind: "list" });
        }}
      />
    );
  }

  if (step.kind === "type") {
    const row = step.row;
    const range = rangeText(row);
    return (
      <PromptScreen
        key={row.key}
        columns={columns}
        rows={rows}
        title={row.label}
        details={range === null ? undefined : [range]}
        initialValue={row.value === null || row.value === undefined ? "" : String(row.value)}
        error={failure}
        hints={[
          ["Enter", t("ui.save")],
          ["Esc", t("ui.back")],
        ]}
        onSubmit={(raw) => {
          const parsed = parseInput(row, raw);
          if (parsed === undefined) {
            setFailure(t("settings.notANumber"));
            return;
          }
          void write(row, parsed);
        }}
        onCancel={() => {
          setFailure(null);
          setStep({ kind: "list" });
        }}
      />
    );
  }

  return (
    <SettingsList
      columns={columns}
      rows={rows}
      title={t("settings.title")}
      notice={notice}
      said={said}
      warning={failure}
      items={settings.map((row) => ({
        label: row.label,
        value: row.key,
        hint: rowNote(row),
      }))}
      onPick={(key) => {
        const row = settings.find((one) => one.key === key);
        if (row === undefined) return;
        setFailure(null);
        setSaid(null);
        const control = controlOf(row);
        if (control === "switch") {
          void write(row, row.value !== true);
          return;
        }
        setStep(control === "choice" ? { kind: "pick", row } : { kind: "type", row });
      }}
      onCancel={onBack}
    />
  );
}

function candidatesOf(
  row: SettingCellWithLayer,
  choiceLists: Partial<Record<SettingChoices, readonly SelectItem<string>[]>> | undefined,
): readonly SelectItem<string>[] {
  if (row.values !== undefined && row.values.length > 0) {
    return row.values.map((value) => ({ label: optionLabel(row, value), value }));
  }
  if (row.choices === undefined) return [];
  return choiceLists?.[row.choices] ?? [];
}

const RESET = "\u0000settings-reset";

function SettingsList(props: {
  columns: number;
  rows: number;
  title: string;
  items: SelectItem<string>[];
  notice?: string | null;
  said?: string | null;
  warning?: string | null;
  onPick: (value: string) => void;
  onCancel: () => void;
}) {
  const { columns, rows, title, items, notice, said, warning, onPick, onCancel } = props;
  const { setCursorPosition } = useCursor();
  setCursorPosition(undefined);
  useInput((char, key) => {
    if (key.escape || (key.ctrl && char === "c")) onCancel();
  });

  const headerRows: Row[] = [
    ...textRows(title, columns, theme.highlight, true),
    ...(notice ? textRows(notice, columns, theme.dim) : []),
    ...(said ? textRows(`✔ ${said}`, columns, theme.ok) : []),
    ...(warning ? textRows(`✖ ${warning}`, columns, theme.error) : []),
  ];
  const maxItems = Math.max(1, usableFrameRows(rows) - (headerRows.length + 3));
  const contentLines = headerRows.length + 1 + Math.max(Math.min(items.length, maxItems), 1) + 1;

  return (
    <WizardFrame columns={columns} rows={rows} contentLines={contentLines}>
      <Header rows={headerRows} />
      <Box marginTop={1} flexDirection="column">
        {items.length > 0 ? (
          <SelectList
            key={title}
            items={items}
            onSelect={onPick}
            columns={columns}
            maxRows={maxItems}
          />
        ) : (
          <Text color={theme.faint} wrap="truncate">
            {t("wiz.listEmpty")}
          </Text>
        )}
      </Box>
      <KeyHints
        hints={[
          ["↑ ↓", t("ui.select")],
          ["Enter", t("ui.confirm")],
          ["Esc", t("ui.back")],
        ]}
      />
    </WizardFrame>
  );
}
