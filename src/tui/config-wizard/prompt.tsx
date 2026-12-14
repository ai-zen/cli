import { useState } from "react";
import { Box, Text, useCursor, useInput } from "ink";
import { theme } from "../theme.js";
import { KeyHints } from "../components.js";
import {
  INPUT_PREFIX_WIDTH,
  bottomPadding,
  displayWidth,
  graphemes,
  layoutInput,
  isTerminalReply,
} from "../text.js";
import { Header, WizardFrame, Row, textRows } from "./frame.js";
import { t } from "../../i18n/index.js";

export interface PromptLayoutInput {
  terminalRows: number;
  headerLines: number;
  inputLines: number;
  extraLines: number;
  hintLines: number;
  cursorRow: number;
  cursorCol: number;
  lineText: string;
}

export interface PromptLayout {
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

export interface PromptScreenProps {
  columns: number;
  rows: number;
  title: string;
  details?: string[];
  initialValue?: string;
  mask?: boolean;
  error?: string | null;
  hints: [string, string][];
  onChange?: (value: string) => void;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}

export function PromptScreen(props: PromptScreenProps) {
  const { setCursorPosition } = useCursor();
  const [value, setValue] = useState(props.initialValue ?? "");
  const [cursor, setCursor] = useState(graphemes(props.initialValue ?? "").length);

  const chars = graphemes(value);
  const caret = Math.max(0, Math.min(cursor, chars.length));
  const display = props.mask ? "•".repeat(chars.length) : value;
  const layout = layoutInput(display, caret, Math.max(4, props.columns - 4));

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

  const update = (next: string, nextCursor: number) => {
    setValue(next);
    setCursor(nextCursor);
    props.onChange?.(next);
  };
  const insert = (text: string) => {
    update(
      chars.slice(0, caret).join("") + text + chars.slice(caret).join(""),
      caret + graphemes(text).length,
    );
  };
  const deleteBefore = () => {
    if (caret === 0) return;
    update(chars.slice(0, caret - 1).join("") + chars.slice(caret).join(""), caret - 1);
  };
  const deleteAfter = () => {
    if (caret >= chars.length) return;
    update(chars.slice(0, caret).join("") + chars.slice(caret + 1).join(""), caret);
  };

  useInput((char, key) => {
    if (isTerminalReply(char)) return;
    if (key.escape || (char === "c" && key.ctrl)) {
      props.onCancel();
      return;
    }
    if (key.return) {
      props.onSubmit(value);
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
