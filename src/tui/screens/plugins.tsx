import { useState } from "react";
import { Box, Text, useCursor, useInput } from "ink";
import type { PluginRow } from "../../plugins.js";
import { KeyHints } from "../components.js";
import { theme } from "../theme.js";
import { usableFrameRows } from "../text.js";
import { Header, Row, WizardFrame, textRows } from "../config-wizard/frame.js";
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

function stateText(row: PluginRow): string {
  if (row.state === "installed") return t("plugins.state.installed");
  if (row.state === "disabled") return t("plugins.state.disabled");
  return t("plugins.state.failed");
}

function hintOf(row: PluginRow): string {
  const parts: string[] = [originText(row)];
  if (row.origin === "user") {
    parts.push(row.enabled ? t("plugins.enabled") : t("plugins.disabled"));
  }
  parts.push(stateText(row));
  if (row.enabled !== (row.state === "installed")) {
    parts.push(row.enabled ? t("plugins.pending.enable") : t("plugins.pending.disable"));
  }
  if (row.origin === "factory") parts.push(t("plugins.readonly"));
  return parts.join(" · ");
}

function pluginLines(row: PluginRow, columns: number, selected: boolean): Row[] {
  const marker = selected ? "❯ " : "  ";
  const lines = textRows(
    `${marker}${row.id}  ${hintOf(row)}`,
    columns,
    selected ? theme.highlight : theme.assistant,
    selected,
  );
  if (row.reason !== undefined) {
    for (const line of textRows(row.reason, Math.max(8, columns - 4), theme.error)) {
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

  const blocks = plugins.map((row, at) => pluginLines(row, columns, at === current));
  const budget = Math.max(1, usableFrameRows(rows) - (headerRows.length + 3));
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

  const contentLines = headerRows.length + 1 + Math.max(visibleLines.length, 1) + 1;

  return (
    <WizardFrame columns={columns} rows={rows} contentLines={contentLines}>
      <Header rows={headerRows} />
      <Box marginTop={1} flexDirection="column">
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
