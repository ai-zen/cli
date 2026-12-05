import { Box, Text } from "ink";
import { theme } from "../theme.js";
import type { NoticeLine, NoticeTone } from "./notice.js";

const TONE_COLOR: Record<NoticeTone, string> = {
  info: theme.dim,
  warn: theme.warn,
  error: theme.error,
};

export function NoticeBar({ lines, hint }: { lines: readonly NoticeLine[]; hint?: string | null }) {
  if (lines.length === 0) return null;
  return (
    <Box flexDirection="column" paddingX={1}>
      {lines.map((line, i) => (
        <Text key={i} color={TONE_COLOR[line.tone]} wrap="truncate">
          {line.text}
        </Text>
      ))}
      {hint ? (
        <Text color={theme.dim} wrap="truncate">
          {hint}
        </Text>
      ) : null}
    </Box>
  );
}
