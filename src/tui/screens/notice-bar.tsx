import { Box, Text } from "ink";
import { theme } from "../theme.js";
import type { NoticeLine, NoticeTone } from "./notice.js";
import { SCREEN_INSET, SIDE_BAR_WIDTH, SIDE_PADDING_X } from "../layout-constants.js";

function toneBarColor(tone: NoticeTone): string {
  if (tone === "warn") return theme.warn;
  if (tone === "error") return theme.error;
  return theme.running;
}

export function noticeBarWidth(columns: number): number {
  return Math.max(8, columns - SCREEN_INSET);
}

interface NoticeBarProps {
  lines: readonly NoticeLine[];
  columns: number;
  dim?: boolean;
}

export function NoticeBar({ lines, columns, dim }: NoticeBarProps) {
  if (lines.length === 0) return null;
  const width = noticeBarWidth(columns);
  return (
    <Box flexDirection="row" width={width} flexShrink={0}>
      <Box flexDirection="column" width={SIDE_BAR_WIDTH} flexShrink={0}>
        {lines.map((line, i) => (
          <Box key={i} height={1} backgroundColor={toneBarColor(line.tone)} />
        ))}
      </Box>
      <Box
        flexDirection="column"
        width={width - SIDE_BAR_WIDTH}
        paddingLeft={SIDE_PADDING_X}
        paddingRight={SIDE_PADDING_X}
        backgroundColor={theme.surfaceRaised}
      >
        {lines.map((line, i) => (
          <Text key={i} color={theme.assistant} wrap="truncate" dimColor={dim}>
            {line.text}
          </Text>
        ))}
      </Box>
    </Box>
  );
}
