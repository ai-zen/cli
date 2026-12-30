import { Box, Text, useCursor, useInput } from "ink";
import { theme } from "../theme.js";
import { SelectList, KeyHints, SelectItem } from "../components.js";
import { usableFrameRows } from "../text.js";
import { Header, WizardFrame, Row, textRows } from "./frame.js";
import { t } from "../../i18n/index.js";

interface ListStepProps<T> {
  columns: number;
  rows: number;
  title: string;
  subtitle?: string;
  warning?: string;
  items: SelectItem<T>[];
  onPick: (value: T) => void;
  onCancel: () => void;
}

export function ListStep<T>({
  columns,
  rows,
  title,
  subtitle,
  warning,
  items,
  onPick,
  onCancel,
}: ListStepProps<T>) {
  const { setCursorPosition } = useCursor();
  setCursorPosition(undefined);
  useInput((char, key) => {
    if (key.escape || (key.ctrl && char === "c")) onCancel();
  });

  const headerRows: Row[] = [
    ...textRows(title, columns, theme.accent, true),
    ...(subtitle ? textRows(subtitle, columns, theme.dim) : []),
    ...(warning ? textRows(`✖ ${warning}`, columns, theme.error) : []),
  ];
  const maxItems = Math.max(1, usableFrameRows(rows) - (headerRows.length + 3));
  const visibleCount = Math.min(items.length, maxItems);
  const contentLines = headerRows.length + 1 + Math.max(visibleCount, 1) + 1;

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
