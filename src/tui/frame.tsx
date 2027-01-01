import { ReactNode } from "react";
import { Box, Text } from "ink";
import { bottomPadding, wrapText } from "./text.js";
import { KeyHints } from "./components.js";
import { contentColumns } from "./layout-constants.js";

export interface Row {
  text: string;
  color: string;
  bold: boolean;
}

export function textRows(text: string, columns: number, color: string, bold = false): Row[] {
  return wrapText(text, contentColumns(columns)).map((line) => ({ text: line, color, bold }));
}

export function Header({ rows: headerRows }: { rows: Row[] }) {
  return (
    <>
      {headerRows.map((row, index) => (
        <Box key={index} paddingX={1}>
          <Text color={row.color} bold={row.bold} wrap="truncate">
            {row.text}
          </Text>
        </Box>
      ))}
    </>
  );
}

export function WizardFrame({
  columns,
  rows,
  contentLines,
  children,
}: {
  columns: number;
  rows: number;
  contentLines: number;
  children: ReactNode;
}) {
  const pad = bottomPadding(rows, contentLines);
  return (
    <Box flexDirection="column" width={columns}>
      {Array.from({ length: pad }, (_, index) => (
        <Text key={`pad-${index}`}> </Text>
      ))}
      {children}
    </Box>
  );
}

export function ListScreenFrame({
  columns,
  rows,
  contentLines,
  headerRows,
  hints,
  children,
}: {
  columns: number;
  rows: number;
  contentLines: number;
  headerRows: Row[];
  hints: [string, string][];
  children: ReactNode;
}) {
  return (
    <WizardFrame columns={columns} rows={rows} contentLines={contentLines}>
      <Header rows={headerRows} />
      <Box marginTop={1} flexDirection="column" paddingX={1}>
        {children}
      </Box>
      <KeyHints hints={hints} />
    </WizardFrame>
  );
}
