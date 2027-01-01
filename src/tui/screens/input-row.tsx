import { useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";
import { Box, measureElement, Text, type DOMElement } from "ink";
import { displayWidth } from "../text.js";
import { readableTextOn, theme } from "../../theme.js";

export interface CursorPosition {
  x: number;
  y: number;
}

interface CursorInputRowProps {
  tone?: string;
  dim?: boolean;
  before: string;
  at: string;
  after: string;
  onMeasure: (position: CursorPosition) => void;
}

// 一整行就一个 Text：光标是其中嵌套的一段底色字。宽度由布局层给准（每行 ≤ 输入宽度），这里不裁不缩
export function CursorInputRow({
  tone = theme.brand[0],
  dim,
  before,
  at,
  after,
  onMeasure,
}: CursorInputRowProps) {
  const rowRef = useRef<DOMElement | null>(null);
  const lastKeyRef = useRef<string | null>(null);
  const cursorForeground = readableTextOn(tone);
  const beforeWidth = displayWidth(before);

  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const box = measureElement(row);
    const position = { x: box.x + beforeWidth, y: box.y };
    const key = `${position.x}:${position.y}`;
    if (key === lastKeyRef.current) return;
    lastKeyRef.current = key;
    onMeasure(position);
  }, [tone, before, at, after, onMeasure, beforeWidth]);

  return (
    <Box ref={rowRef} flexShrink={0}>
      <Text color={theme.assistant} dimColor={dim}>
        {before}
      </Text>
      <Text color={cursorForeground} backgroundColor={tone}>
        {at}
      </Text>
      <Text color={theme.assistant} dimColor={dim}>
        {after}
      </Text>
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
