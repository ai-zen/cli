import { useLayoutEffect, useRef, useState } from "react";
import { Box, measureElement, Text, type DOMElement } from "ink";
import { clipCells, clipCellsStart, displayWidth } from "../text.js";
import { readableTextOn, theme } from "../theme.js";

export interface CursorPosition {
  x: number;
  y: number;
}

export interface CursorInputRowProps {
  /** 光标那一格的颜色（随忙闲变，由主屏给）：不传就是品牌色 */
  tone?: string;
  /** 浮层开着时压暗（光标那一格改成底色块后仍然不压暗 —— 前景色要一直读得出来） */
  dim?: boolean;
  /**
   * 这一行真实可用的显示宽（列）：主屏按输入块的内宽传。不给就量自己这根横盒的宽度
   * （独立用例与别处复用时不留一条「按得比盒子宽」的暗账）。
   */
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

/**
 * 把三段按显示宽裁进一行，**不补省略号**。
 *
 * - 光标那一格优先留着（它是背景色块，不能裁没）；
 * - 放不下时先裁 `after` 的尾巴（右边界截断，留离光标近的那半）；
 * - 连 `before + 光标` 都放不下就丢 `before` 的开头，让光标停在可用区右沿 —— 这与终端输入框
 *   横向滚动时看到的一样：离光标最近的字符留着。
 *
 * 宽字符整簇进整簇出（`clipCells` / `clipCellsStart` 都走字素簇），不会切出半个 emoji / 中文。
 */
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
      {/* 下面两段也要显式给色：草稿的字坐在输入框的底色块上，默认前景色（浅色终端下是黑的）
          落上去就看不见了。三段都已经按显示宽裁进这一行，绝不再交给 ink 的 truncate 去补 `…` */}
      <Box flexShrink={1} minWidth={0}>
        <Text color={theme.assistant} dimColor={dim}>
          {fitted.before}
        </Text>
      </Box>
      <Box ref={cursorRef} flexShrink={0}>
        {/* 光标那一格用底色块画（不再反显）：前景色按这块底色的相对亮度挑深/浅墨，深浅终端都读得出来；
            这里也不传 dimColor —— 浮层压暗前后两段与提示符，光标块仍要清楚，且 dim 开着时对比度不塌 */}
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
