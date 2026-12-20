export {
  displayWidth,
  wrapText,
  layoutInput,
  INPUT_PREFIX_WIDTH,
  usableFrameRows,
  stripCwdNote,
} from "../text.js";

export { contentLines, toolSpans, clipSpans, spanLine, innerWidth } from "./lines.js";
export type { LineKind, RLine, Span } from "./lines.js";

export {
  messageToLines,
  cachedMessageToLines,
  transcriptLines,
  messageText,
  entersContext,
  ReasoningClock,
  EMPTY_MESSAGE_STREAM,
} from "./messages-view.js";
export type {
  MessageViewMode,
  MessageRenderOptions,
  TranscriptRenderOptions,
} from "./messages-view.js";

export {
  inputLines,
  inputWindow,
  INPUT_MAX_ROWS,
  moveCursorRow,
  isWordChar,
  wordLeft,
  wordRight,
  deleteWordLeft,
  deleteWordRight,
  deleteToLineEnd,
  deleteToLineStart,
} from "./input.js";

export {
  TRANSCRIPT_GAP_LINES,
  pickerLines,
  pickerCapacity,
  computeChatLayout,
  clampViewTop,
} from "./layout.js";
export type { ChatLayoutInput, ChatLayout } from "./layout.js";

export { welcomeLines } from "./welcome.js";

export { NoticeChannel, noticeLines, MAX_NOTICE_LINES } from "./notice.js";
export type { Notice } from "./notice.js";

export { Chat, resolveSubmitText, workingSpinnerLabel } from "./chat.js";
export type { ChatDeps, ChatDepsInput, ChatExitValue, ChatScreenProps } from "./chat.js";

export const RENDER_OPTIONS = {
  exitOnCtrlC: false,
  alternateScreen: false,
  incrementalRendering: true,
  kittyKeyboard: { mode: "disabled" },
} as const;
