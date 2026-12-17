import { useEffect, useRef } from "react";
import { Box, measureElement, Text, type DOMElement } from "ink";
import { theme } from "../theme.js";

export interface CursorPosition {
  x: number;
  y: number;
}

export interface CursorInputRowProps {
  firstLine: boolean;
  /** 提示符与光标那一格的颜色（随忙闲变，由主屏给）：不传就是品牌色 */
  tone?: string;
  before: string;
  at: string;
  after: string;
  onMeasure: (position: CursorPosition) => void;
}

export function CursorInputRow({
  firstLine,
  tone = theme.brand[0],
  before,
  at,
  after,
  onMeasure,
}: CursorInputRowProps) {
  const cursorRef = useRef<DOMElement | null>(null);
  const lastKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const node = cursorRef.current;
    if (!node) return;
    const { x, y } = measureElement(node);
    const key = `${x}:${y}`;
    if (key === lastKeyRef.current) return;
    lastKeyRef.current = key;
    onMeasure({ x, y });
  }, [firstLine, tone, before, at, after, onMeasure]);

  return (
    <Box flexDirection="row">
      <Box flexShrink={0}>
        {firstLine ? (
          <Text color={tone} bold>
            {"❯ "}
          </Text>
        ) : (
          <Text color={theme.assistant}>{"  "}</Text>
        )}
      </Box>

      {/* 下面两段也要显式给色：草稿的字坐在输入框的底色块上，默认前景色（浅色终端下是黑的）
          落上去就看不见了 */}
      <Box flexShrink={1} minWidth={0}>
        <Text color={theme.assistant} wrap="truncate">
          {before}
        </Text>
      </Box>
      <Box ref={cursorRef} flexShrink={0}>
        <Text inverse color={tone}>
          {at}
        </Text>
      </Box>
      <Box flexShrink={1} minWidth={0}>
        <Text color={theme.assistant} wrap="truncate">
          {after}
        </Text>
      </Box>
    </Box>
  );
}
