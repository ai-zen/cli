/**
 * 屏这一片的汇总出口：主屏（`chat.tsx`）对外的那几样，加上它四周那几份纯逻辑。
 *
 * 为什么要有它：`components-and-layout.test.tsx` 那一册断的是「排版这一层的数学」，它要的那一串
 * 名字散在 `text` / `lines` / `messages-view` / `input` / `layout` 里 —— 用例逐个文件 import 就等于
 * 把「哪几份属于排版」这件事抄进用例；这一片把那条界线写一次。
 *
 * 从不做什么：不做初始化、不发过程、不碰连接。这里一个副作用都没有（`RENDER_OPTIONS` 是一份常量）。
 *
 * ## `RENDER_OPTIONS` 为什么在这儿
 *
 * 它既是入口 `render()` 的入参（`tui/index.tsx` 直接递给 ink），也是用例要钉的那一份终端协议决策
 * （`kittyKeyboard` 关、增量渲染开、`exitOnCtrlC` 关、不进备用屏）。定义在这一片、由 `tui/index.tsx`
 * 转出：用具例读的那一条路（`./index.js`）与真入口读的是同一份，两处各写一份常量就会在某一处悄悄
 * 换掉一个开关。
 */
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
} from "./messages-view.js";

export {
  inputLines,
  inputWindow,
  INPUT_MAX_ROWS,
  computeInputCursorPosition,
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
  STATUS_BAR_LINES,
  AGENT_TABS_LINES,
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

export { AgentTabs } from "./agent-tabs.js";
export type { AgentTab, AgentTabsProps } from "./agent-tabs.js";

export { Chat, resolveSubmitText, workingSpinnerLabel } from "./chat.js";
export type { ChatDeps, ChatDepsInput, ChatExitValue, ChatScreenProps } from "./chat.js";

/**
 * 终端协议那四个开关（入口 `render()` 的入参，一字不改地递给 ink）。
 *
 * 四格各锁一件事：
 *
 * - `kittyKeyboard: { mode: "disabled" }`：不开 Kitty 协议。开了之后按键的编码换了，而本屏的按键判据
 *   是按「字符 + 修饰键」写的（`useInput` 那一大段），换编码等于整套键位重新对一遍；
 * - `exitOnCtrlC: false`：Ctrl+C 由屏自己管 —— 手上有活时它是「中止」，闲时第一次是「清草稿」、
 *   再按一次才退出（`common-keys.ts` 的 `handleCtrlDExit` 与主屏里那一支）。交给 ink 就等于把
 *   「中止」这个动作删掉；
 * - `alternateScreen: false`：不进备用屏。出去之后终端上留着刚才那一屏（`ai` 退出之后复读一眼）；
 * - `incrementalRendering: true`：只重画变了的那几行 —— 流式回话每一片都要上屏，整屏重画在窄终端上
 *   会闪。
 */
export const RENDER_OPTIONS = {
  exitOnCtrlC: false,
  alternateScreen: false,
  incrementalRendering: true,
  kittyKeyboard: { mode: "disabled" },
} as const;
