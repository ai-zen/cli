import { Box, Text, useCursor, useInput } from "ink";
import { theme } from "../theme.js";
import { KeyHints } from "./components.js";
import {
  INPUT_PREFIX_WIDTH,
  bottomPadding,
  displayWidth,
  graphemes,
  layoutInput,
  isTerminalReply,
} from "./text.js";
import { handleLineEditKey, useLineEdit } from "./line-edit.js";
import { innerColumns } from "./layout-constants.js";
import { Header, WizardFrame, Row, textRows } from "./frame.js";
import { t } from "../i18n/index.js";

interface PromptLayoutInput {
  terminalRows: number;
  headerLines: number;
  inputLines: number;
  extraLines: number;
  hintLines: number;
  cursorRow: number;
  cursorCol: number;
  lineText: string;
}

interface PromptLayout {
  contentLines: number;
  topPadding: number;
  cursor: { x: number; y: number };
}

export function promptLayout(input: PromptLayoutInput): PromptLayout {
  const contentLines = input.headerLines + input.inputLines + input.extraLines + input.hintLines;
  const topPadding = bottomPadding(input.terminalRows, contentLines);
  const before = graphemes(input.lineText).slice(0, input.cursorCol).join("");
  return {
    contentLines,
    topPadding,
    cursor: {
      x: INPUT_PREFIX_WIDTH + displayWidth(before),
      y: topPadding + input.headerLines + input.cursorRow,
    },
  };
}

interface PromptScreenProps {
  columns: number;
  rows: number;
  title: string;
  details?: string[];
  initialValue?: string;
  mask?: boolean;
  error?: string | null;
  hints: [string, string][];
  onSubmit: (value: string) => void;
  onCancel: () => void;
}

export function PromptScreen(props: PromptScreenProps) {
  const { setCursorPosition } = useCursor();
  const edit = useLineEdit(props.initialValue ?? "", props.mask === true);
  const chars = edit.chars;
  const caret = edit.caret;
  const layout = layoutInput(edit.display, caret, innerColumns(props.columns));

  const header: Row[] = [
    ...textRows(`? ${props.title}`, props.columns, theme.warn, true),
    ...(props.details ?? []).flatMap((detail) => textRows(detail, props.columns, theme.dim)),
  ];
  const extraLines = (chars.length === 0 ? 1 : 0) + (props.error ? 1 : 0);
  const position = promptLayout({
    terminalRows: props.rows,
    headerLines: header.length,
    inputLines: layout.lines.length,
    extraLines,
    hintLines: 1,
    cursorRow: layout.cursorRow,
    cursorCol: layout.cursorCol,
    lineText: layout.lines[layout.cursorRow] ?? "",
  });
  setCursorPosition(position.cursor);

  useInput((char, key) => {
    if (isTerminalReply(char)) return;
    handleLineEditKey(char, key, edit, {
      cancel: props.onCancel,
      submit: () => props.onSubmit(edit.value),
    });
  });

  return (
    <WizardFrame columns={props.columns} rows={props.rows} contentLines={position.contentLines}>
      <Header rows={header} />

      <Box flexDirection="column" paddingX={1}>
        {layout.lines.map((line, index) => {
          const prompt =
            index === 0 ? (
              <Text color={theme.brand[0]} bold>
                {"❯ "}
              </Text>
            ) : (
              <Text>{"  "}</Text>
            );
          if (index !== layout.cursorRow) {
            return (
              <Text key={index} wrap="truncate">
                {prompt}
                <Text>{line}</Text>
              </Text>
            );
          }
          const rowChars = graphemes(line);
          const at = rowChars[layout.cursorCol];
          return (
            <Text key={index} wrap="truncate">
              {prompt}
              <Text>{rowChars.slice(0, layout.cursorCol).join("")}</Text>
              <Text inverse color={theme.brand[0]}>
                {at ?? " "}
              </Text>
              <Text>{rowChars.slice(layout.cursorCol + 1).join("")}</Text>
            </Text>
          );
        })}
      </Box>

      {chars.length === 0 ? (
        <Box paddingX={1}>
          <Text color={theme.faint} wrap="truncate">
            {props.mask ? t("wiz.promptSecretHint") : t("wiz.promptHint")}
          </Text>
        </Box>
      ) : null}

      {props.error ? (
        <Box paddingX={1}>
          <Text color={theme.error} wrap="truncate">
            ✖ {props.error}
          </Text>
        </Box>
      ) : null}

      <KeyHints hints={props.hints} />
    </WizardFrame>
  );
}
