import { useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import { useInput } from "ink";
import type { CommandHint } from "../../../commands/registry.js";
import type { ClipboardImage } from "../../../clipboard.js";
import type { ChatSession, FileEntry } from "../../../session.js";
import { t } from "../../../i18n/index.js";
import { failureText } from "../../../failure.js";
import { keyDebug } from "../../key-debug.js";
import { PasteAssembler } from "../../paste.js";
import { extractMention } from "../../mention.js";
import { innerColumns, DEFAULT_TERMINAL_COLUMNS } from "../../layout-constants.js";
import {
  handleClearAllNoticesKey,
  handleClearNoticesKey,
  handleCtrlDExit,
  handleOpenImageKey,
  handleScrollKey,
} from "../common-keys.js";
import type { NoticeChannel } from "../notice.js";
import { resolveSubmitText } from "./support.js";

interface ChatKeymapOptions {
  isActive: boolean;
  working: boolean;
  handing_off: boolean;
  input: string;
  columns: number | undefined;
  sessionRef: RefObject<ChatSession | null>;
  noticeChannel: NoticeChannel;
  scrollByWheel: (dir: -1 | 1) => void;
  scrollByPage: (dir: -1 | 1) => void;
  scrollByLine: (dir: -1 | 1) => void;
  scrollToBottom: () => void;
  typeIntoDraft: (text: string) => void;
  reportAbortFailed: (error: unknown) => void;
  doExit: () => void;
  clearTranscript: () => void;
  clearNotices: () => void;
  clearAllNotices: () => Promise<void>;
  openImage: () => Promise<void>;
  pasteClipboard: () => Promise<void>;
  setInputText: (text: string) => void;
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
  runSubmit: (text: string, options?: { asMessage?: boolean }) => Promise<void>;
  hints: CommandHint[];
  menuIndex: number;
  setMenuIndex: Dispatch<SetStateAction<number>>;
  menuCount: number;
  menuWant: number;
  mention: ReturnType<typeof extractMention>;
  fileMatches: readonly FileEntry[];
  completeMentionSelection: () => void;
  dismissMention: () => void;
  pastedImages: readonly ClipboardImage[];
  restoredAssetIds: readonly string[];
  setPastedImages: Dispatch<SetStateAction<readonly ClipboardImage[]>>;
  setRestoredAssetIds: Dispatch<SetStateAction<readonly string[]>>;
}

export function useChatKeymap(options: ChatKeymapOptions): void {
  const {
    isActive,
    working,
    handing_off,
    input,
    columns,
    sessionRef,
    noticeChannel,
    scrollByWheel,
    scrollByPage,
    scrollByLine,
    scrollToBottom,
    typeIntoDraft,
    reportAbortFailed,
    doExit,
    clearTranscript,
    clearNotices,
    clearAllNotices,
    openImage,
    pasteClipboard,
    setInputText,
    deleteBeforeCursor,
    deleteAfterCursor,
    deleteWordBeforeCursor,
    deleteWordAfterCursor,
    deleteToStartOfLine,
    deleteToEndOfLine,
    deletePrevWhitespace,
    yank,
    undoEdit,
    toggleStash,
    moveCursor,
    moveCursorToLineStart,
    moveCursorToLineEnd,
    moveCursorUpRow,
    moveCursorDownRow,
    moveCursorByWord,
    historyPrev,
    historyNext,
    runSubmit,
    hints,
    menuIndex,
    setMenuIndex,
    menuCount,
    menuWant,
    mention,
    fileMatches,
    completeMentionSelection,
    dismissMention,
    pastedImages,
    restoredAssetIds,
    setPastedImages,
    setRestoredAssetIds,
  } = options;
  const pasteRef = useRef<PasteAssembler | null>(null);
  if (pasteRef.current == null) pasteRef.current = new PasteAssembler();
  const ctrlDAtRef = useRef(0);
  const ctrlDExit = {
    lastAt: ctrlDAtRef,
    notify: () => noticeChannel.push(t("notice.pressCtrlDAgain")),
    exit: doExit,
  };
  const clearNoticesKeys = { clear: clearNotices };
  const clearAllNoticesKeys = { ask: () => void clearAllNotices() };
  const openImageKeys = { open: () => void openImage() };
  const scrollKeys = { scrollByWheel, scrollByPage, scrollByLine };

  const resumeOutput = () => {
    const current = sessionRef.current;
    if (current?.output_paused === true) {
      void current.resumeInboxOutput().catch((error: unknown) => {
        noticeChannel.push(t("notice.resumeFailed", { error: failureText(error) }), "error");
      });
    }
  };
  const stepMenuOrHistory = (up: boolean) => {
    if (menuCount > 0) {
      setMenuIndex((i) => (up ? (i + 1) % menuCount : (i - 1 + menuCount) % menuCount));
      return;
    }
    if (up) historyPrev();
    else historyNext();
  };
  const ctrlCharActions: Record<string, () => void> = {
    r: resumeOutput,
    l: clearTranscript,
    u: deleteToStartOfLine,
    k: deleteToEndOfLine,
    w: deletePrevWhitespace,
    y: yank,
    s: toggleStash,
    v: () => void pasteClipboard(),
    a: moveCursorToLineStart,
    e: moveCursorToLineEnd,
    j: () => typeIntoDraft("\n"),
    p: () => stepMenuOrHistory(true),
    n: () => stepMenuOrHistory(false),
  };

  useInput(
    (char, key) => {
      keyDebug(char, key);
      const paste = pasteRef.current!.feed(char);
      if (paste.kind === "pending") return;
      if (paste.kind === "text") {
        if (paste.text.length > 0) typeIntoDraft(paste.text);
        return;
      }
      if (handleScrollKey(char, key, scrollKeys)) return;
      if (key.return && (key.ctrl || key.shift)) {
        typeIntoDraft("\n");
        return;
      }
      if (char === "c" && key.ctrl) {
        if (working) void sessionRef.current?.abort().catch(reportAbortFailed);
        else if (input.length > 0) {
          setInputText("");
          noticeChannel.push(t("notice.inputCleared"));
        } else void doExit();
        return;
      }
      if (char === "d" && key.ctrl && input.length > 0) {
        deleteAfterCursor();
        return;
      }
      if (handleCtrlDExit(char, key, ctrlDExit)) return;
      if (handleClearNoticesKey(char, key, clearNoticesKeys)) return;
      if (handleClearAllNoticesKey(char, key, clearAllNoticesKeys)) return;
      if (handleOpenImageKey(char, key, openImageKeys)) return;
      if ((char === "_" && key.ctrl) || (char === "-" && key.ctrl && key.shift)) {
        undoEdit();
        return;
      }
      if (key.ctrl && char !== "") {
        const action = ctrlCharActions[char];
        if (action !== undefined) {
          action();
          return;
        }
      }
      if (key.super && (char === "v" || char === "V")) {
        void pasteClipboard();
        return;
      }
      if (key.backspace && (key.ctrl || key.super)) {
        deleteWordBeforeCursor();
        return;
      }
      if (key.delete && (key.ctrl || key.super)) {
        deleteWordAfterCursor();
        return;
      }
      if (key.return) {
        if (mention && fileMatches.length > 0) {
          completeMentionSelection();
          return;
        }
        void runSubmit(resolveSubmitText(input, hints, menuIndex));
        return;
      }
      if (key.tab && menuCount > 0) {
        if (mention) {
          completeMentionSelection();
          return;
        }
        const name = hints[menuIndex]?.name;
        if (name !== undefined) setInputText(`/${name} `);
        return;
      }
      if (key.upArrow || key.downArrow) {
        if (key.shift) {
          scrollByLine(key.upArrow ? -1 : 1);
          return;
        }
        if (menuCount > 0) {
          setMenuIndex((i) =>
            key.upArrow ? (i + 1) % menuCount : (i - 1 + menuCount) % menuCount,
          );
          return;
        }
        const wrapWidth = innerColumns(columns ?? DEFAULT_TERMINAL_COLUMNS);
        if (key.upArrow ? moveCursorUpRow(wrapWidth) : moveCursorDownRow(wrapWidth)) return;
        if (key.upArrow) historyPrev();
        else historyNext();
        return;
      }
      if (key.leftArrow) {
        if (key.ctrl || key.super) moveCursorByWord(-1);
        else moveCursor(-1);
        return;
      }
      if (key.rightArrow) {
        if (key.ctrl || key.super) moveCursorByWord(1);
        else moveCursor(1);
        return;
      }
      if (key.home) {
        moveCursorToLineStart();
        return;
      }
      if (key.end) {
        moveCursorToLineEnd();
        return;
      }
      if (key.escape) {
        if (handing_off) {
          void sessionRef.current?.abort().catch(reportAbortFailed);
          noticeChannel.push(t("notice.handoffAborted"));
          return;
        }
        if (mention && menuWant > 0) {
          dismissMention();
          return;
        }
        if (working) {
          void sessionRef.current?.abort().catch(reportAbortFailed);
          return;
        }
        if (pastedImages.length > 0 || restoredAssetIds.length > 0) {
          setPastedImages([]);
          setRestoredAssetIds([]);
          noticeChannel.push(t("notice.imagesCleared"));
          return;
        }
        setInputText("");
        scrollToBottom();
        return;
      }
      if (key.backspace) {
        if (handing_off) return;
        deleteBeforeCursor();
        return;
      }
      if (key.delete) {
        if (handing_off) return;
        deleteAfterCursor();
        return;
      }
      if (char && !key.ctrl && !key.meta && !key.super) {
        typeIntoDraft(char);
      }
    },
    { isActive },
  );
}
