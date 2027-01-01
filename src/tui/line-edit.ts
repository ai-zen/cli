import { useState } from "react";
import type { Key } from "ink";
import { graphemes } from "./text.js";
import { clampCursor } from "./input-editing.js";

interface LineEdit {
  value: string;
  chars: string[];
  caret: number;
  display: string;
  start: (text: string) => void;
  update: (next: string, nextCursor: number) => void;
  insert: (text: string) => void;
  deleteBefore: () => void;
  deleteAfter: () => void;
  moveLeft: () => void;
  moveRight: () => void;
  home: () => void;
  end: () => void;
  clear: () => void;
}

export function useLineEdit(initial = "", mask = false): LineEdit {
  const [value, setValue] = useState(initial);
  const [cursor, setCursor] = useState(graphemes(initial).length);
  const chars = graphemes(value);
  const caret = clampCursor(chars, cursor);
  const display = mask ? "•".repeat(chars.length) : value;

  const update = (next: string, nextCursor: number) => {
    setValue(next);
    setCursor(nextCursor);
  };
  const start = (text: string) => update(text, graphemes(text).length);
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
  const moveLeft = () => setCursor(Math.max(0, caret - 1));
  const moveRight = () => setCursor(Math.min(chars.length, caret + 1));
  const home = () => setCursor(0);
  const end = () => setCursor(chars.length);
  const clear = () => update("", 0);

  return {
    value,
    chars,
    caret,
    display,
    start,
    update,
    insert,
    deleteBefore,
    deleteAfter,
    moveLeft,
    moveRight,
    home,
    end,
    clear,
  };
}

export function handleLineEditKey(
  char: string,
  key: Key,
  edit: LineEdit,
  handlers: { submit: () => void; cancel: () => void },
): void {
  if (key.escape || (char === "c" && key.ctrl)) {
    handlers.cancel();
    return;
  }
  if (key.return) {
    handlers.submit();
    return;
  }
  if (char === "u" && key.ctrl) {
    edit.clear();
    return;
  }
  if (key.leftArrow) {
    edit.moveLeft();
    return;
  }
  if (key.rightArrow) {
    edit.moveRight();
    return;
  }
  if (key.home) {
    edit.home();
    return;
  }
  if (key.end) {
    edit.end();
    return;
  }
  if (key.backspace) {
    edit.deleteBefore();
    return;
  }
  if (key.delete) {
    edit.deleteAfter();
    return;
  }
  if (char && !key.ctrl && !key.meta) edit.insert(char);
}
