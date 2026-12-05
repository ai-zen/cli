import { useEffect, useRef } from "react";
import { Box, measureElement, Text, type DOMElement } from "ink";
import { theme } from "../theme.js";

export interface CursorPosition {
  x: number;
  y: number;
}

export interface CursorInputRowProps {
  firstLine: boolean;
  before: string;
  at: string;
  after: string;
  onMeasure: (position: CursorPosition) => void;
}

export function CursorInputRow({ firstLine, before, at, after, onMeasure }: CursorInputRowProps) {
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
  }, [firstLine, before, at, after, onMeasure]);

  return (
    <Box flexDirection="row">
      <Box flexShrink={0}>
        {firstLine ? (
          <Text color={theme.brand[0]} bold>
            {"❯ "}
          </Text>
        ) : (
          <Text>{"  "}</Text>
        )}
      </Box>

      <Box flexShrink={1} minWidth={0}>
        <Text wrap="truncate">{before}</Text>
      </Box>
      <Box ref={cursorRef} flexShrink={0}>
        <Text inverse color={theme.brand[0]}>
          {at}
        </Text>
      </Box>
      <Box flexShrink={1} minWidth={0}>
        <Text wrap="truncate">{after}</Text>
      </Box>
    </Box>
  );
}
