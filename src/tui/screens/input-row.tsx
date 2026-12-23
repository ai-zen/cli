import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Box, measureElement, Text, type DOMElement } from "ink";
import { clipCells, clipCellsStart, displayWidth } from "../text.js";
import { readableTextOn, theme } from "../theme.js";

export interface CursorPosition {
  x: number;
  y: number;
}

interface CursorInputRowProps {
  tone?: string;
  dim?: boolean;
  width?: number;
  before: string;
  at: string;
  after: string;
  onMeasure: (position: CursorPosition) => void;
}

interface FittedRow {
  before: string;
  at: string;
  after: string;
}

function fitRow(before: string, at: string, after: string, width: number | null): FittedRow {
  if (width === null) return { before, at, after };
  const limit = Math.max(1, Math.floor(width));
  const beforeWidth = displayWidth(before);
  const atWidth = displayWidth(at);
  const afterWidth = displayWidth(after);
  if (beforeWidth + atWidth + afterWidth <= limit) return { before, at, after };
  if (beforeWidth + atWidth > limit) {
    return {
      before: clipCellsStart(before, Math.max(0, limit - atWidth)),
      at,
      after: "",
    };
  }
  return {
    before,
    at,
    after: clipCells(after, Math.max(0, limit - beforeWidth - atWidth)),
  };
}

export function CursorInputRow({
  tone = theme.brand[0],
  dim,
  width,
  before,
  at,
  after,
  onMeasure,
}: CursorInputRowProps) {
  const rowRef = useRef<DOMElement | null>(null);
  const cursorRef = useRef<DOMElement | null>(null);
  const lastKeyRef = useRef<string | null>(null);
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);

  const available = width ?? measuredWidth;
  const fitted = fitRow(before, at, after, available);

  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    if (width === undefined) {
      const rowWidth = measureElement(row).width;
      if (rowWidth > 0 && rowWidth !== measuredWidth) {
        setMeasuredWidth(rowWidth);
        return;
      }
    }
    const node = cursorRef.current;
    if (!node) return;
    const { x, y } = measureElement(node);
    const key = `${x}:${y}`;
    if (key === lastKeyRef.current) return;
    lastKeyRef.current = key;
    onMeasure({ x, y });
  }, [tone, before, at, after, onMeasure, width, measuredWidth]);

  const cursorForeground = readableTextOn(tone);

  return (
    <Box ref={rowRef} flexDirection="row" width="100%">
      <Box flexShrink={1} minWidth={0}>
        <Text color={theme.assistant} dimColor={dim}>
          {fitted.before}
        </Text>
      </Box>
      <Box ref={cursorRef} flexShrink={0}>
        <Text color={cursorForeground} backgroundColor={tone}>
          {fitted.at}
        </Text>
      </Box>
      <Box flexShrink={1} minWidth={0}>
        <Text color={theme.assistant} dimColor={dim}>
          {fitted.after}
        </Text>
      </Box>
    </Box>
  );
}

// 空草稿时显示的是占位符而不是 CursorInputRow：不把光标量在占位符行首，输入法就没有锚点（macOS 会掉到左下角）。
export function CursorAnchor({
  children,
  onMeasure,
}: {
  children: ReactNode;
  onMeasure: (position: CursorPosition) => void;
}) {
  const anchorRef = useRef<DOMElement | null>(null);
  const lastKeyRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    const node = anchorRef.current;
    if (!node) return;
    const { x, y } = measureElement(node);
    const key = `${x}:${y}`;
    if (key === lastKeyRef.current) return;
    lastKeyRef.current = key;
    onMeasure({ x, y });
  });

  return (
    <Box ref={anchorRef} flexShrink={0}>
      {children}
    </Box>
  );
}
