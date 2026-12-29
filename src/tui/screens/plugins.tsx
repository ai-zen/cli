import { useState } from "react";
import { Box, Text, useCursor, useInput } from "ink";
import type { PluginRow } from "../../plugins.js";
import { KeyHints } from "../components.js";
import { theme } from "../theme.js";
import { clipWidth, displayWidth, usableFrameRows } from "../text.js";
import { Header, Row, WizardFrame, padDisplay, textRows } from "../config-wizard/frame.js";
import { t } from "../../i18n/index.js";

interface PluginsScreenProps {
  columns: number;
  rows: number;
  plugins: readonly PluginRow[];
  stateError?: string | null;
  notice?: string | null;
  onToggle: (id: string, enabled: boolean) => Promise<string | null>;
  onBack: () => void;
}

function originText(row: PluginRow): string {
  return row.origin === "factory" ? t("plugins.origin.factory") : t("plugins.origin.user");
}

function switchText(row: PluginRow): string {
  if (row.origin === "factory") return t("plugins.readonly");
  return row.enabled ? t("plugins.enabled") : t("plugins.disabled");
}

function stateText(row: PluginRow): string {
  if (row.state === "installed") return t("plugins.state.installed");
  if (row.state === "disabled") return t("plugins.state.disabled");
  return t("plugins.state.failed");
}

function pendingOf(row: PluginRow): string | null {
  if (row.origin !== "user") return null;
  return row.enabled === (row.state === "installed") ? null : t("plugins.pending");
}

interface TableLayout {
  readonly idWidth: number;
  readonly originWidth: number;
  readonly switchWidth: number;
  readonly stateWidth: number;
}

const ROW_GAP = 2;
const ROW_MARKER = 2;

function widest(texts: readonly string[]): number {
  return texts.reduce((max, text) => Math.max(max, displayWidth(text)), 0);
}

function layoutOf(plugins: readonly PluginRow[], columns: number): TableLayout {
  const originWidth = widest([t("plugins.col.origin"), ...plugins.map(originText)]);
  const switchWidth = widest([t("plugins.col.enabled"), ...plugins.map(switchText)]);
  const stateWidth = widest([t("plugins.col.state"), ...plugins.map(stateText)]);
  const idHeader = displayWidth(t("plugins.col.plugin"));
  const fixed = ROW_MARKER + 3 * ROW_GAP + originWidth + switchWidth + stateWidth;
  const room = Math.max(idHeader, columns - 2 - fixed);
  const idWidth = Math.min(Math.max(idHeader, ...plugins.map((row) => displayWidth(row.id))), room);
  return { idWidth, originWidth, switchWidth, stateWidth };
}

function alignedRow(cells: {
  readonly id: string;
  readonly origin: string;
  readonly state: string;
  readonly toggle: string;
  readonly layout: TableLayout;
}): string {
  const { id, origin, state, toggle, layout } = cells;
  return [
    padDisplay(clipWidth(id, layout.idWidth), layout.idWidth),
    padDisplay(origin, layout.originWidth),
    padDisplay(toggle, layout.switchWidth),
    padDisplay(state, layout.stateWidth),
  ].join(" ".repeat(ROW_GAP));
}

function pluginLines(
  row: PluginRow,
  columns: number,
  selected: boolean,
  layout: TableLayout,
): Row[] {
  const text = alignedRow({
    id: row.id,
    origin: originText(row),
    toggle: switchText(row),
    state: stateText(row),
    layout,
  });
  const lines: Row[] = [
    {
      text: `${selected ? "❯ " : "  "}${text}`,
      color: selected ? theme.highlight : theme.assistant,
      bold: selected,
    },
  ];
  const pending = pendingOf(row);
  if (pending !== null) {
    for (const line of textRows(pending, Math.max(8, columns - 8), theme.dim)) {
      lines.push({ text: `    ${line.text}`, color: theme.dim, bold: false });
    }
  }
  if (row.reason !== undefined) {
    for (const line of textRows(row.reason, Math.max(8, columns - 8), theme.error)) {
      lines.push({ text: `    ${line.text}`, color: theme.error, bold: false });
    }
  }
  return lines;
}

export function PluginsScreen(props: PluginsScreenProps) {
  const { columns, rows, plugins, stateError, notice, onToggle, onBack } = props;
  const [index, setIndex] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const { setCursorPosition } = useCursor();
  setCursorPosition(undefined);

  const current = plugins.length === 0 ? -1 : Math.min(index, plugins.length - 1);

  useInput((char, key) => {
    if (key.escape || (key.ctrl && char === "c")) {
      onBack();
      return;
    }
    if (plugins.length === 0) return;
    if (key.upArrow) {
      setIndex((i) => (i - 1 + plugins.length) % plugins.length);
      return;
    }
    if (key.downArrow) {
      setIndex((i) => (i + 1) % plugins.length);
      return;
    }
    if (!key.return) return;
    const row = plugins[current];
    if (row === undefined) return;
    if (row.origin !== "user") return;
    const wanted = !row.enabled;
    setFailure(null);
    void onToggle(row.id, wanted).then((failed) => {
      if (failed !== null) setFailure(failed);
    });
  });

  const headerRows: Row[] = [
    ...textRows(t("plugins.title"), columns, theme.highlight, true),
    ...(stateError ? textRows(stateError, columns, theme.error) : []),
    ...(notice ? textRows(notice, columns, theme.dim) : []),
    ...(failure ? textRows(`✖ ${failure}`, columns, theme.error) : []),
  ];

  const layout = layoutOf(plugins, columns);
  const columnHeader = `${" ".repeat(ROW_MARKER)}${alignedRow({
    id: t("plugins.col.plugin"),
    origin: t("plugins.col.origin"),
    toggle: t("plugins.col.enabled"),
    state: t("plugins.col.state"),
    layout,
  })}`;

  const blocks = plugins.map((row, at) =>
    pluginLines(row, columns, at === current, layout),
  );
  const tableChrome = headerRows.length + (plugins.length > 0 ? 2 : 0);
  const budget = Math.max(1, usableFrameRows(rows) - (tableChrome + 3));
  let from = current < 0 ? 0 : current;
  let to = current < 0 ? 0 : current + 1;
  let used = current < 0 ? 0 : (blocks[current]?.length ?? 0);
  while (to < blocks.length && used + (blocks[to]?.length ?? 0) <= budget) {
    used += blocks[to]?.length ?? 0;
    to += 1;
  }
  while (from > 0 && used + (blocks[from - 1]?.length ?? 0) <= budget) {
    from -= 1;
    used += blocks[from]?.length ?? 0;
  }
  let visibleLines = blocks.slice(from, to).flat();
  if (visibleLines.length > budget) visibleLines = visibleLines.slice(0, budget);

  const contentLines =
    headerRows.length + 1 + (plugins.length > 0 ? 1 : 0) + Math.max(visibleLines.length, 1) + 1;

  return (
    <WizardFrame columns={columns} rows={rows} contentLines={contentLines}>
      <Header rows={headerRows} />
      <Box marginTop={1} flexDirection="column" paddingX={1}>
        {plugins.length > 0 ? (
          <Text color={theme.faint} wrap="truncate">
            {columnHeader}
          </Text>
        ) : null}
        {visibleLines.length > 0 ? (
          visibleLines.map((line, at) => (
            <Text key={at} color={line.color} bold={line.bold} wrap="truncate">
              {line.text}
            </Text>
          ))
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
