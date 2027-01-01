import { Text, useCursor, useInput } from "ink";
import { contentColumns } from "./layout-constants.js";
import { theme } from "../theme.js";
import { SelectList, listHints, SelectItem } from "./components.js";
import { ListScreenFrame, Row, textRows } from "./frame.js";
import { t } from "../i18n/index.js";
import type { SettingCellWithLayer } from "../settings.js";

declare type SettingChoices = NonNullable<SettingCellWithLayer["choices"]>;

export interface SettingChoiceGroup {
  readonly label?: string;
  readonly items: readonly SelectItem<string>[];
}

export type SettingChoiceLists = Partial<Record<SettingChoices, readonly SettingChoiceGroup[]>>;

interface ListStepProps<T> {
  columns: number;
  rows: number;
  title: string;
  subtitle?: string;
  notice?: string | null;
  said?: string | null;
  warning?: string | null;
  items: SelectItem<T>[];
  onPick: (value: T) => void;
  onCancel: () => void;
}

export function ListStep<T>({
  columns,
  rows,
  title,
  subtitle,
  notice,
  said,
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
    ...(notice ? textRows(notice, columns, theme.dim) : []),
    ...(said ? textRows(`✔ ${said}`, columns, theme.ok) : []),
    ...(warning ? textRows(`✖ ${warning}`, columns, theme.error) : []),
  ];
  const maxItems = Math.max(1, Math.max(1, rows) - (headerRows.length + 3));
  const visibleCount = Math.min(items.length, maxItems);
  const contentLines = headerRows.length + 1 + Math.max(visibleCount, 1) + 1;

  return (
    <ListScreenFrame
      columns={columns}
      rows={rows}
      contentLines={contentLines}
      headerRows={headerRows}
      hints={listHints()}
    >
      {items.length > 0 ? (
        <SelectList
          key={title}
          items={items}
          onSelect={onPick}
          columns={contentColumns(columns)}
          maxRows={maxItems}
        />
      ) : (
        <Text color={theme.faint} wrap="truncate">
          {t("wiz.listEmpty")}
        </Text>
      )}
    </ListScreenFrame>
  );
}
