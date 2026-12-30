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

export interface SettingChoiceGroup {
  readonly label?: string;
  readonly items: readonly SelectItem<string>[];
}

export type SettingChoiceLists = Partial<Record<SettingChoices, readonly SettingChoiceGroup[]>>;

interface SettingsScreenProps {
  columns: number;
  rows: number;
  settings: readonly SettingCellWithLayer[];
  choiceLists?: SettingChoiceLists;
  onSet: (key: string, value: unknown) => Promise<string | null>;
  onBack: () => void;
  notice?: string | null;
}

type Control = "switch" | "choice" | "number" | "text";

type Step =
  | { kind: "list" }
  | { kind: "groups"; row: SettingCellWithLayer; groups: readonly SettingChoiceGroup[] }
  | { kind: "pick"; row: SettingCellWithLayer; group?: SettingChoiceGroup }
  | { kind: "type"; row: SettingCellWithLayer };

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

function optionLabel(value: string): string {
  return value === "" ? t("settings.unset") : value;
}

function rowTitle(row: SettingCellWithLayer): string {
  return row.title ?? row.label;
}

function rowDescription(row: SettingCellWithLayer): string | undefined {
  return row.title !== undefined && row.label !== row.title ? row.label : undefined;
}

function rowNote(row: SettingCellWithLayer): string {
  const value = shownValue(row);
  return row.layer === "workspace" ? `${value} · ${t("settings.fromWorkspace")}` : value;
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

function groupsOf(
  row: SettingCellWithLayer,
  choiceLists: SettingChoiceLists | undefined,
): readonly SettingChoiceGroup[] {
  if (row.type === "boolean") {
    return [
      {
        items: [
          { label: t("settings.on"), value: "true" },
          { label: t("settings.off"), value: "false" },
        ],
      },
    ];
  }
  if (row.values !== undefined && row.values.length > 0) {
    return [{ items: row.values.map((value) => ({ label: optionLabel(value), value })) }];
  }
  if (row.choices === undefined) return [];
  return choiceLists?.[row.choices] ?? [];
}

export function SettingsScreen(props: SettingsScreenProps) {
  const { columns, rows, settings, choiceLists, onSet, onBack, notice } = props;

  const [step, setStep] = useState<Step>({ kind: "list" });
  const [said, setSaid] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const write = async (row: SettingCellWithLayer, value: unknown): Promise<void> => {
    setFailure(null);
    const failed = await onSet(row.key, value);
    if (failed !== null) {
      setFailure(failed);
      return;
    }
    setSaid(t("settings.updated", { title: rowTitle(row), value: shownValue({ ...row, value }) }));
    setStep({ kind: "list" });
  };

  const backFrom = (row: SettingCellWithLayer): void => {
    setFailure(null);
    const groups = groupsOf(row, choiceLists);
    setStep(groups.length > 1 ? { kind: "groups", row, groups } : { kind: "list" });
  };

  if (step.kind === "groups") {
    const { row, groups } = step;
    return (
      <SettingsList
        columns={columns}
        rows={rows}
        title={rowTitle(row)}
        description={rowDescription(row)}
        warning={failure}
        items={groups.map((group, index) => ({
          label: group.label ?? "",
          value: String(index),
          hint: t("settings.groupCount", { n: group.items.length }),
        }))}
        onPick={(value) => {
          const group = groups[Number(value)];
          if (group === undefined) return;
          setFailure(null);
          setStep({ kind: "pick", row, group });
        }}
        onCancel={() => {
          setFailure(null);
          setStep({ kind: "list" });
        }}
      />
    );
  }

  if (step.kind === "pick") {
    const { row, group } = step;
    const groupLabel = group?.label;
    return (
      <SettingsList
        columns={columns}
        rows={rows}
        title={groupLabel ? `${rowTitle(row)} · ${groupLabel}` : rowTitle(row)}
        description={rowDescription(row)}
        warning={failure}
        items={[...(group?.items ?? []), { label: t("settings.reset"), value: RESET }]}
        onPick={(value) => {
          if (value === RESET) {
            void write(row, null);
            return;
          }
          void write(row, row.type === "boolean" ? value === "true" : value);
        }}
        onCancel={() => {
          backFrom(row);
        }}
      />
    );
  }

  if (step.kind === "type") {
    const row = step.row;
    const range = rangeText(row);
    const description = rowDescription(row);
    return (
      <PromptScreen
        key={row.key}
        columns={columns}
        rows={rows}
        title={rowTitle(row)}
        details={[
          ...(description === undefined ? [] : [description]),
          ...(range === null ? [] : [range]),
        ]}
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
        label: rowTitle(row),
        value: row.key,
        hint: rowNote(row),
      }))}
      onPick={(key) => {
        const row = settings.find((one) => one.key === key);
        if (row === undefined) return;
        setFailure(null);
        setSaid(null);
        const control = controlOf(row);
        if (control === "switch" || control === "choice") {
          const groups = groupsOf(row, choiceLists);
          if (groups.length > 1) {
            setStep({ kind: "groups", row, groups });
            return;
          }
          setStep({ kind: "pick", row, group: groups[0] });
          return;
        }
        setStep({ kind: "type", row });
      }}
      onCancel={onBack}
    />
  );
}

const RESET = "\u0000settings-reset";

function SettingsList(props: {
  columns: number;
  rows: number;
  title: string;
  description?: string;
  items: SelectItem<string>[];
  notice?: string | null;
  said?: string | null;
  warning?: string | null;
  onPick: (value: string) => void;
  onCancel: () => void;
}) {
  const { columns, rows, title, description, items, notice, said, warning, onPick, onCancel } =
    props;
  const { setCursorPosition } = useCursor();
  setCursorPosition(undefined);
  useInput((char, key) => {
    if (key.escape || (key.ctrl && char === "c")) onCancel();
  });

  const headerRows: Row[] = [
    ...textRows(title, columns, theme.accent, true),
    ...(description === undefined ? [] : textRows(description, columns, theme.dim)),
    ...(notice ? textRows(notice, columns, theme.dim) : []),
    ...(said ? textRows(`✔ ${said}`, columns, theme.ok) : []),
    ...(warning ? textRows(`✖ ${warning}`, columns, theme.error) : []),
  ];
  const maxLines = Math.max(1, usableFrameRows(rows) - (headerRows.length + 3));
  const contentLines = headerRows.length + 1 + Math.max(Math.min(items.length, maxLines), 1) + 1;

  return (
    <WizardFrame columns={columns} rows={rows} contentLines={contentLines}>
      <Header rows={headerRows} />
      <Box marginTop={1} flexDirection="column" paddingX={1}>
        {items.length > 0 ? (
          <SelectList
            key={title}
            items={items}
            onSelect={onPick}
            columns={Math.max(8, columns - 2)}
            maxRows={maxLines}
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
