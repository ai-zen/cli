import { Box, Text } from "ink";
import { theme } from "../theme.js";
import type { NoticeLine, NoticeTone } from "./notice.js";

/**
 * 通知栏：照输入块那副样子 —— 左边一列实心色条，右边一块底色。
 *
 * 底色用 `theme.surfaceRaised`（比输入块的 `theme.surface` 再亮一档）：两块上下相接，同色就看不出
 * 哪一块是通知、哪一块是输入框；垫高一档，通知自己是一块、输入框自己是一块。
 *
 * 与输入块不一样的两处，各有各的理由：
 *
 * - **色条是按行分色的**（一条通知的每一行各占一格底色，同一条的通知是同一个档位，所以那几格连起来
 *   就是一根色条）。一条通知一个颜色，是这一栏唯一的「这是什么档」的信号：info 蓝、warn 黄、error 红。
 *   整栏一根色条的话，同一批里既有 info 又有 error 时只能画一个颜色 —— 那等于少说一个档位。
 * - **上下不给内边距**：通知栏压在输入块上面，它一高一低都在挤对话区。左右各 2 列照输入块来 ——
 *   正文的起点因此与输入块里那一列对齐。
 *
 * 正文一律用 `theme.assistant`（底色块上的正文字色，与输入块里的草稿同一个色）：档位由色条说，
 * 字不再自己染一遍色 —— 两处都在说同一件事，读起来只是花。
 */
const SCREEN_INSET = 4;
const BAR_WIDTH = 1;
const PADDING_X = 2;

/** 档位 → 色条颜色。`info` 用蓝（`running` 是主题里那一档蓝，与「信息」不冲突：它只在色条上） */
const TONE_BAR: Record<NoticeTone, string> = {
  info: theme.running,
  warn: theme.warn,
  error: theme.error,
};

/** 「Ctrl+X 清空…」那行提示不是通知，色条给最暗那一档：它在那儿，但不像一条消息 */
const HINT_BAR = theme.faint;

/** 某一档的色条颜色（三种档位三种颜色 —— 这是这一栏里唯一说「这是什么档」的信号） */
export function noticeToneBar(tone: NoticeTone): string {
  return TONE_BAR[tone];
}

/** 通知栏外框宽度：与输入块左右对齐（整屏宽减两侧各 2 列留白） */
export function noticeBarWidth(columns: number): number {
  return Math.max(8, columns - SCREEN_INSET);
}

export interface NoticeBarProps {
  lines: readonly NoticeLine[];
  hint?: string | null;
  /** 整屏列数：外框宽度与块内宽度都从它算（与输入块同一个几何） */
  columns: number;
  dim?: boolean;
}

export function NoticeBar({ lines, hint, columns, dim }: NoticeBarProps) {
  if (lines.length === 0) return null;
  const width = noticeBarWidth(columns);
  return (
    <Box flexDirection="row" width={width} flexShrink={0}>
      <Box flexDirection="column" width={BAR_WIDTH} flexShrink={0}>
        {lines.map((line, i) => (
          // 空的 Box 不给高度就是 0 行（什么也画不出来）：一格一行得自己说
          <Box key={i} height={1} backgroundColor={TONE_BAR[line.tone]} />
        ))}
        {hint ? <Box height={1} backgroundColor={HINT_BAR} /> : null}
      </Box>
      <Box
        flexDirection="column"
        width={width - BAR_WIDTH}
        paddingLeft={PADDING_X}
        paddingRight={PADDING_X}
        backgroundColor={theme.surfaceRaised}
      >
        {lines.map((line, i) => (
          <Text key={i} color={theme.assistant} wrap="truncate" dimColor={dim}>
            {line.text}
          </Text>
        ))}
        {hint ? (
          <Text color={theme.dim} wrap="truncate" dimColor={dim}>
            {hint}
          </Text>
        ) : null}
      </Box>
    </Box>
  );
}
