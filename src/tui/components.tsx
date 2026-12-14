import { createContext, useContext, useState } from "react";
import { Box, Text } from "ink";
import { useInput } from "ink";
import { theme } from "./theme.js";
import { clipWidth, displayWidth } from "./text.js";
import type { AgentNS } from "@ai-zen/agents-core";
import { packSegments, type StatusSegment } from "./status-segments.js";
import { t } from "../i18n/index.js";
import { thinkingView } from "../reasoning-effort.js";
import type { SelectItem } from "../commands/types.js";
import type { InboxItem } from "../session.js";

import type { StatusBlock } from "../status-blocks.js";
export type { StatusBlock };

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export const AnimationClock = createContext(0);

export function useAnimationTick(): number {
  return useContext(AnimationClock);
}

export function Spinner({ label }: { label?: string }) {
  const frame = useAnimationTick() % SPINNER_FRAMES.length;
  return (
    <Text wrap="truncate">
      <Text color={theme.brand[0]}>{SPINNER_FRAMES[frame]}</Text>
      {label ? <Text color={theme.dim}> {label}</Text> : null}
    </Text>
  );
}

export function PhaseLine({ label }: { label: string }) {
  return (
    <Box paddingX={1}>
      <Spinner label={label} />
    </Box>
  );
}

export type { SelectItem } from "../commands/types.js";

export interface SelectListProps<T> {
  items: SelectItem<T>[];
  onSelect: (value: T) => void;
  isActive?: boolean;
  initialIndex?: number;
  columns?: number;
  maxRows?: number;
}

function padToWidth(text: string, width: number): string {
  const missing = width - displayWidth(text);
  return missing > 0 ? `${text}${" ".repeat(missing)}` : text;
}

interface ColumnedRow {
  readonly label: string;
  readonly hint?: string;
}

function alignColumns(
  rows: readonly { readonly label: string; readonly hint?: string; readonly icon?: string }[],
  available: number,
  gap: number,
  minHint: number,
): ColumnedRow[] {
  const texts = rows.map((row) => (row.icon ? `${row.icon} ${row.label}` : row.label));
  const longest = texts.reduce((max, text) => Math.max(max, displayWidth(text)), 0);

  const width = Math.max(1, Math.min(longest, available));
  const hintWidth = available - width - gap;

  return rows.map((row, index) => {
    const label = padToWidth(clipWidth(texts[index]!, width), width);
    if (row.hint === undefined || hintWidth < minHint) return { label };
    return { label, hint: clipWidth(row.hint, hintWidth) };
  });
}

export function SelectList<T>({
  items,
  onSelect,
  isActive = true,
  initialIndex = 0,
  columns,
  maxRows,
}: SelectListProps<T>) {
  const [index, setIndex] = useState(Math.min(initialIndex, Math.max(items.length - 1, 0)));
  const safeIndex = Math.min(index, Math.max(items.length - 1, 0));

  useInput(
    (_input, key) => {
      if (items.length === 0) return;
      if (key.upArrow) setIndex((i) => (i - 1 + items.length) % items.length);
      else if (key.downArrow) setIndex((i) => (i + 1) % items.length);
      else if (key.return) onSelect(items[safeIndex]!.value);
    },
    { isActive },
  );

  const { from, to } = viewport(items.length, safeIndex, Math.max(1, maxRows ?? items.length));
  const rows = alignColumns(items.slice(from, to), Math.max(8, (columns ?? 0) - 4), 2, 4);
  return (
    <Box flexDirection="column">
      {items.slice(from, to).map((raw, offset) => {
        const i = from + offset;
        const item = rows[offset]!;
        const selected = i === safeIndex;
        const marker = selected
          ? "❯ "
          : i === from && from > 0
            ? "↑ "
            : i === to - 1 && to < items.length
              ? "↓ "
              : "  ";
        return (
          <Box key={`${i}-${raw.label}`}>
            <Text color={selected ? theme.brand[0] : theme.faint} wrap="truncate">
              {marker}
            </Text>
            <Text
              bold={selected}
              color={selected ? theme.highlight : theme.assistant}
              wrap="truncate"
            >
              {item.label}
            </Text>
            {item.hint ? (
              <Text color={theme.dim} wrap="truncate">
                {"  "}
                {item.hint}
              </Text>
            ) : null}
          </Box>
        );
      })}
    </Box>
  );
}

export interface StatusBarProps {
  blocks: readonly StatusBlock[];
  hint?: string;
  columns?: number;
}

const NBSP = "\u00a0";

function formatRate(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "";
  return value >= 10 ? `${Math.round(value)}${NBSP}tok/s` : `${value.toFixed(1)}${NBSP}tok/s`;
}

const INNER_SEPARATOR = " · ";

function statusBlockSegments(block: StatusBlock, hint: string | undefined): StatusSegment[] {
  switch (block.id) {
    case "identity": {
      const { model, thinking } = block.facts;
      const view = thinkingView(thinking);
      return [
        { text: "◆ ", color: theme.brand[0] },
        { text: model.modelId ?? t("status.noModel"), color: theme.accent },
        { text: t("status.effort"), color: theme.dim },
        { text: view.text, color: view.dimmed ? theme.faint : theme.reasoning },
      ];
    }
    case "gates": {
      const { status, inputPaused, outputPaused, alive } = block.facts;
      if (status === null) return [];
      // 四档各写各的词，不留 else：`state_update` 那一格还能是 `unknown`（这条路上看不到这一段了，
      // 见 `server-client/mirror.ts` 的 `MirrorState`）。照旧写成「working / pending / 其余算空闲」
      // 的话，那一句「不知道」会落进最后一支画成一盏「空闲」灯 —— 不报错、不抛异常，只是错的。
      // 最后那一支给一句实话，不给空白：读的人盯着的是一段他看不见状态的会话，空着会被读成
      // 「我是不是点错地方了」。
      const badge =
        status === "working"
          ? { text: t("status.busy"), color: theme.accent }
          : status === "pending"
            ? { text: t("status.queued"), color: theme.warn }
            : status === "idle"
              ? { text: t("status.idle"), color: theme.dim }
              : { text: t("这条路上看不到这一段了"), color: theme.faint };
      const segments: StatusSegment[] = [badge];
      const pushGate = (text: string, color: string) => {
        segments.push({ text: INNER_SEPARATOR, color: theme.dim });
        segments.push({ text, color });
      };
      const gate = (name: string, paused: boolean | null) => {
        if (paused === null) return;
        pushGate(
          t("status.gate", {
            name,
            state: paused ? t("status.gateClosed") : t("status.gateOpen"),
          }),
          paused ? theme.warn : theme.dim,
        );
      };
      if (alive === false) pushGate(t("status.dead"), theme.error);
      gate(t("status.gateInput"), inputPaused);
      gate(t("status.gateOutput"), outputPaused);
      return segments;
    }
    case "usage": {
      const segments: StatusSegment[] = [];
      const pushUsage = (text: string) => {
        if (segments.length > 0) segments.push({ text: INNER_SEPARATOR, color: theme.dim });
        segments.push({ text, color: theme.dim });
      };
      if (block.facts.lastTokens != null) {
        pushUsage(t("status.lastTokens", { n: block.facts.lastTokens }));
      }
      if (block.facts.totalTokens != null) {
        pushUsage(t("status.totalTokens", { n: block.facts.totalTokens }));
      }
      return segments;
    }
    case "rate": {
      const { rate, working } = block.facts;
      const rateText = working
        ? rate?.live != null
          ? `⚡${NBSP}${formatRate(rate.live)}`
          : ""
        : rate?.average != null
          ? t("status.avgRate", { rate: formatRate(rate.average) })
          : "";
      return rateText ? [{ text: rateText, color: theme.tool }] : [];
    }
    case "keys":
      return hint ? [{ text: hint, color: theme.faint }] : [];
  }
}

function statusBarBlocks(props: StatusBarProps): StatusSegment[][] {
  return props.blocks.map((block) => statusBlockSegments(block, props.hint));
}

export function statusBarRows(props: StatusBarProps, columns = 80): StatusSegment[][] {
  const width = Math.max(8, columns - 3);
  return packSegments(statusBarBlocks(props), width, [{ text: INNER_SEPARATOR, color: theme.dim }]);
}

export function StatusBar(props: StatusBarProps) {
  const rows = statusBarRows(props, props.columns ?? 80);
  return (
    <Box flexDirection="column" flexShrink={0} width="100%">
      {rows.map((row, index) => (
        <Box key={index} paddingX={1} width="100%">
          <Text wrap="truncate">
            {row.map((segment, i) => (
              <Text key={i} color={segment.color} bold={segment.bold}>
                {segment.text}
              </Text>
            ))}
          </Text>
        </Box>
      ))}
    </Box>
  );
}

export interface MenuItem {
  key: string;
  label: string;
  hint?: string;
}

function viewport(total: number, selected: number, maxRows: number): { from: number; to: number } {
  const size = Math.min(total, Math.max(0, maxRows));
  if (size <= 0) return { from: 0, to: 0 };
  const active = Math.max(0, Math.min(selected, total - 1));
  const from = Math.max(0, Math.min(active - size + 1, total - size));
  return { from, to: from + size };
}

export interface BottomMenuProps {
  items: MenuItem[];
  selected: number;
  maxRows: number;
  columns: number;
  topLine?: string;
}

const MENU_INDENT = 4;
const MENU_GAP = 2;
const MENU_HINT_MIN = 4;

export function BottomMenu({ items, selected, maxRows, columns, topLine }: BottomMenuProps) {
  const innerRows = Math.max(0, maxRows - (topLine ? 1 : 0));
  const { from, to } = viewport(items.length, selected, innerRows);
  const active = Math.max(0, Math.min(selected, items.length - 1));
  const rows = alignColumns(
    items.slice(from, to),
    Math.max(1, columns - MENU_INDENT),
    MENU_GAP,
    MENU_HINT_MIN,
  );
  return (
    <Box flexDirection="column" paddingLeft={2}>
      {topLine && maxRows > 0 ? (
        <Text color={theme.faint} wrap="truncate">
          {topLine}
        </Text>
      ) : null}
      {items
        .slice(from, to)
        .reverse()
        .map((item, i) => {
          const isActive = to - 1 - i === active;
          const row = rows[to - 1 - i - from]!;
          return (
            <Box key={item.key}>
              <Text wrap="truncate">
                <Text color={isActive ? theme.brand[0] : theme.faint}>
                  {isActive ? "❯ " : "  "}
                </Text>
                <Text bold color={isActive ? theme.highlight : theme.assistant}>
                  {row.label}
                </Text>
                {row.hint ? (
                  <Text color={theme.dim}>{`${NBSP.repeat(MENU_GAP)}${row.hint}`}</Text>
                ) : null}
              </Text>
            </Box>
          );
        })}
    </Box>
  );
}

export function PastedImagesBar({ count }: { count: number }) {
  return (
    <Box paddingLeft={2}>
      <Text color={theme.tool} wrap="truncate">
        {`📎 ${t("input.pastedImages", { n: count })}`}
      </Text>
    </Box>
  );
}

export const INBOX_MAX_ROWS = 3;

const INBOX_SOURCE_MAX = 12;

export function inboxAreaLines(count: number): number {
  if (count <= 0) return 0;
  return Math.min(count, INBOX_MAX_ROWS);
}

export function inboxPrefix(source: AgentNS.MessageSource): string {
  if (source.kind === "user") return t("inbox.pending");
  const label = source.label;
  return label.length > INBOX_SOURCE_MAX ? `${label.slice(0, INBOX_SOURCE_MAX)}…` : label;
}

export function InboxArea({ items }: { items: readonly InboxItem[] }) {
  if (items.length === 0) return null;
  const overflow = items.length > INBOX_MAX_ROWS;
  const shown = overflow ? items.slice(0, INBOX_MAX_ROWS - 1) : items;
  const remaining = items.length - shown.length;
  return (
    <Box flexDirection="column">
      {shown.map((item) => (
        <Box key={item.messageId} paddingX={1}>
          <Text wrap="truncate">
            <Text color={theme.dim}>{item.priority}</Text>
            <Text color={theme.dim}>{` ${inboxPrefix(item.source)}`}</Text>
            <Text color={theme.faint}>{` ${item.preview}`}</Text>
          </Text>
        </Box>
      ))}
      {overflow ? (
        <Box paddingX={1}>
          <Text color={theme.dim} wrap="truncate">
            {t("inbox.more", { n: remaining })}
          </Text>
        </Box>
      ) : null}
    </Box>
  );
}

export function KeyHints({ hints }: { hints: [string, string][] }) {
  return (
    <Box paddingLeft={2} gap={2}>
      {hints.map(([key, label]) => (
        <Text key={key} color={theme.faint} wrap="truncate">
          <Text color={theme.dim} wrap="truncate">
            {key}
          </Text>{" "}
          {label}
        </Text>
      ))}
    </Box>
  );
}
