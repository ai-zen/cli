import { useRef, useState } from "react";
import {
  deleteToLineEnd,
  deleteToLineStart,
  deleteWordLeft,
  deleteWordRight,
  moveCursorRow,
  wordLeft,
  wordRight,
} from "./input.js";
import {
  deleteToPrevWhitespace,
  killedText,
  killAt,
  popUndo,
  pushKill,
  pushUndo,
  type EditState,
} from "../input-editing.js";
import { graphemes } from "../text.js";
import { t } from "../../i18n/index.js";
import type { ClipboardImage } from "../../clipboard.js";
import type { HistoryEntry } from "../chat-history.js";
import type { Notice } from "./notice.js";

interface InputEditingDeps {
  initialText?: string;
  notify: (text: string, tone?: Notice["tone"]) => void;
  historySource: () => readonly HistoryEntry[];
  restoreAttachments: (images: readonly ClipboardImage[], asset_ids: readonly string[]) => void;
}

interface InputEditing {
  input: string;
  cursor: number;
  setInputText: (text: string) => void;
  insertAtCursor: (text: string) => void;
  replaceRange: (start: number, end: number, text: string) => void;
  deleteBeforeCursor: () => void;
  deleteAfterCursor: () => void;
  deleteWordBeforeCursor: () => void;
  deleteWordAfterCursor: () => void;
  deleteToStartOfLine: () => void;
  deleteToEndOfLine: () => void;
  deletePrevWhitespace: () => void;
  yank: () => void;
  undoEdit: () => void;
  toggleStash: () => void;
  moveCursor: (delta: number) => void;
  moveCursorToLineStart: () => void;
  moveCursorToLineEnd: () => void;
  moveCursorUpRow: (width: number) => boolean;
  moveCursorDownRow: (width: number) => boolean;
  moveCursorByWord: (dir: -1 | 1) => void;
  historyPrev: () => void;
  historyNext: () => void;
  clearDraft: () => void;
}

export function useInputEditing({
  initialText,
  notify,
  historySource,
  restoreAttachments,
}: InputEditingDeps): InputEditing {
  const [input, setInput] = useState(newLine(initialText ?? ""));
  const [cursor, setCursor] = useState(graphemes(newLine(initialText ?? "")).length);
  const historyIndex = useRef(-1);
  const killRingRef = useRef<string[]>([]);
  const undoStackRef = useRef<EditState[]>([]);
  const stashRef = useRef<EditState | null>(null);

  const setInputText = (text: string) => {
    const clean = newLine(text);
    setInput(clean);
    setCursor(graphemes(clean).length);
  };

  const clampCursor = () => {
    const chars = graphemes(input);
    return { chars, cp: Math.max(0, Math.min(cursor, chars.length)) };
  };

  const insertAtCursor = (text: string) => {
    const { chars, cp } = clampCursor();
    const clean = newLine(text);
    setInput(chars.slice(0, cp).join("") + clean + chars.slice(cp).join(""));
    setCursor(cp + graphemes(clean).length);
  };

  const deleteBeforeCursor = () => {
    const { chars, cp } = clampCursor();
    if (cp === 0) return;
    setInput(chars.slice(0, cp - 1).join("") + chars.slice(cp).join(""));
    setCursor(cp - 1);
  };

  const deleteAfterCursor = () => {
    const { chars, cp } = clampCursor();
    if (cp >= chars.length) return;
    setInput(chars.slice(0, cp).join("") + chars.slice(cp + 1).join(""));
  };

  const applyEdit = (r: EditState) => {
    if (r.text === input && r.cursor === cursor) return;
    undoStackRef.current = pushUndo(undoStackRef.current, { text: input, cursor });
    setInput(r.text);
    setCursor(r.cursor);
  };

  const replaceRange = (start: number, end: number, text: string) => {
    const { chars } = clampCursor();
    const from = Math.max(0, Math.min(start, chars.length));
    const to = Math.max(from, Math.min(end, chars.length));
    const clean = newLine(text);
    applyEdit({
      text: chars.slice(0, from).join("") + clean + chars.slice(to).join(""),
      cursor: from + graphemes(clean).length,
    });
  };

  const applyKill = (r: EditState) => {
    if (r.text === input && r.cursor === cursor) return;
    killRingRef.current = pushKill(killRingRef.current, killedText(input, r.text));
    applyEdit(r);
  };

  const yank = () => {
    const text = killAt(killRingRef.current, 0);
    if (text === undefined) return;
    insertAtCursor(text);
  };

  const undoEdit = () => {
    const popped = popUndo(undoStackRef.current);
    if (!popped) return;
    undoStackRef.current = popped.rest;
    setInput(popped.state.text);
    setCursor(popped.state.cursor);
  };

  const toggleStash = () => {
    if (input.length > 0) {
      stashRef.current = { text: input, cursor };
      setInputText("");
      notify(t("notice.draftSaved"));
      return;
    }
    const stashed = stashRef.current;
    if (!stashed) return;
    stashRef.current = null;
    setInput(stashed.text);
    setCursor(stashed.cursor);
    notify(t("notice.draftRestored"));
  };

  const moveCursor = (delta: number) => {
    const len = graphemes(input).length;
    setCursor((c) => Math.max(0, Math.min(len, c + delta)));
  };

  const moveCursorByWord = (dir: -1 | 1) => {
    setCursor(dir === -1 ? wordLeft(input, cursor) : wordRight(input, cursor));
  };

  const moveCursorToLineStart = () => {
    const { chars, cp } = clampCursor();
    let i = cp;
    while (i > 0 && chars[i - 1] !== "\n") i -= 1;
    setCursor(i);
  };

  const moveCursorToLineEnd = () => {
    const { chars, cp } = clampCursor();
    let i = cp;
    while (i < chars.length && chars[i] !== "\n") i += 1;
    setCursor(i);
  };

  const moveCursorRowBy = (dir: -1 | 1, width: number): boolean => {
    const next = moveCursorRow(input, cursor, width, dir);
    if (next == null) return false;
    setCursor(next);
    return true;
  };

  const recall = (entry: HistoryEntry) => {
    setInputText(entry.text);
    restoreAttachments([], entry.asset_ids);
  };

  const historyPrev = () => {
    const entries = historySource();
    if (entries.length === 0) return;
    const idx =
      historyIndex.current < 0 ? entries.length - 1 : Math.max(0, historyIndex.current - 1);
    historyIndex.current = idx;
    recall(entries[idx]!);
  };

  const historyNext = () => {
    if (historyIndex.current < 0) return;
    const entries = historySource();
    const idx = historyIndex.current + 1;
    if (idx >= entries.length) {
      historyIndex.current = -1;
      setInputText("");
      restoreAttachments([], []);
      return;
    }
    historyIndex.current = idx;
    recall(entries[idx]!);
  };

  const clearDraft = () => {
    setInput("");
    setCursor(0);
    historyIndex.current = -1;
  };

  return {
    input,
    cursor,
    setInputText,
    insertAtCursor,
    replaceRange,
    deleteBeforeCursor,
    deleteAfterCursor,
    deleteWordBeforeCursor: () => applyKill(deleteWordLeft(input, cursor)),
    deleteWordAfterCursor: () => applyKill(deleteWordRight(input, cursor)),
    deleteToStartOfLine: () => applyKill(deleteToLineStart(input, cursor)),
    deleteToEndOfLine: () => applyKill(deleteToLineEnd(input, cursor)),
    deletePrevWhitespace: () => applyKill(deleteToPrevWhitespace(input, cursor)),
    yank,
    undoEdit,
    toggleStash,
    moveCursor,
    moveCursorToLineStart,
    moveCursorToLineEnd,
    moveCursorUpRow: (width: number) => moveCursorRowBy(-1, width),
    moveCursorDownRow: (width: number) => moveCursorRowBy(1, width),
    moveCursorByWord,
    historyPrev,
    historyNext,
    clearDraft,
  };
}

// 草稿只认 LF：CRLF 里的 CR 会被字素切成一个独立簇，换行会被画成「行尾吞字」
function newLine(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}
