// 横向嵌边与侧栏宽度：NoticeBar / InboxArea / AsyncTasksLine / Chat 输入块共用一份
export const SCREEN_INSET = 4;
export const SIDE_BAR_WIDTH = 1;
export const SIDE_PADDING_X = 2;

// 侧栏块内正文宽度：块宽（屏宽 − SCREEN_INSET）减去色条与左右内边距
const MIN_TEXT_COLUMNS = 4;
const BLOCK_TEXT_DEDUCTION = SCREEN_INSET + SIDE_BAR_WIDTH + SIDE_PADDING_X * 2;

export function blockTextWidth(columns: number): number {
  return Math.max(MIN_TEXT_COLUMNS, columns - BLOCK_TEXT_DEDUCTION);
}

// 列表/文本内容区：整屏减去左右各 1 列内边距
export const MIN_CONTENT_COLUMNS = 8;
export const CONTENT_INSET = 2;

export function contentColumns(columns: number): number {
  return Math.max(MIN_CONTENT_COLUMNS, columns - CONTENT_INSET);
}

export function screenWidth(columns: number): number {
  return Math.max(MIN_CONTENT_COLUMNS, columns - SCREEN_INSET);
}

// 整屏正文内宽（外层左右各 2 列）
export const INNER_INSET = 4;

export function innerColumns(columns: number): number {
  return Math.max(MIN_TEXT_COLUMNS, columns - INNER_INSET);
}

// 聊天输入块：外框比整屏收 SCREEN_INSET，内部竖条与左右内边距各占一份
export const CHAT_INPUT_BAR_WIDTH = 1;
export const CHAT_INPUT_PADDING_X = 2;

export const DEFAULT_TERMINAL_COLUMNS = 80;
export const DEFAULT_TERMINAL_ROWS = 24;

// 与 Panel 的固定行数是同一份：对不上算出来的条数会把面板撑出屏
export const PANEL_CHROME_ROWS = 6;
// Panel 横向固定占位：竖条 2 + 左右内边距 2×2
export const PANEL_BAR_WIDTH = 2;
export const PANEL_PADDING_X = 2;
export const PANEL_CHROME_COLUMNS = PANEL_BAR_WIDTH + PANEL_PADDING_X * 2;

// 状态栏 / 元信息行的左右嵌边
export const STATUS_BAR_INSET = 3;
export const HINT_ROW_MIN_COLUMNS = 12;

// 区块内文本（提示行 / 状态栏）左右嵌边
export const HINT_INSET = 6;
// 插件表格说明行缩进 + 左右边距
export const PLUGIN_DETAIL_INSET = 8;
