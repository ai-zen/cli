import { Box, Text } from "ink";
import { theme } from "../theme.js";
import type { NoticeLine, NoticeTone } from "./notice.js";

const SCREEN_INSET = 4;
const BAR_WIDTH = 1;
const PADDING_X = 2;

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
      <Box flexDirection="column" width={BAR_WIDTH} flexShrink={0}>
        {lines.map((line, i) => (
          <Box key={i} height={1} backgroundColor={toneBarColor(line.tone)} />
        ))}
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
      </Box>
    </Box>
  );
}
