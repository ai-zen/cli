import { createContext, useContext, useState, type ReactNode } from "react";
import { Box, Text } from "ink";
import { useInput } from "ink";
import { theme } from "../theme.js";
import { clipWidth, displayWidth } from "./text.js";
import type { AgentNS } from "@ai-zen/agents-core";
import { packSegments, type StatusSegment } from "./status-segments.js";
import { t } from "../i18n/index.js";
import { thinkingView } from "../reasoning-effort.js";
import type { SelectItem } from "../commands/types.js";
import type { AsyncTaskItem, InboxItem } from "../session.js";

import type { StatusBlock } from "../status-blocks.js";
import {
  MIN_CONTENT_COLUMNS,
  PANEL_BAR_WIDTH,
  PANEL_PADDING_X,
  SIDE_BAR_WIDTH,
  SIDE_PADDING_X,
  STATUS_BAR_INSET,
  screenWidth,
} from "./layout-constants.js";

export type { StatusBlock };

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export const AnimationClock = createContext(0);

function useAnimationTick(): number {
  return useContext(AnimationClock);
}

export function Spinner({ label, dim }: { label?: string; dim?: boolean }) {
  return (
    <Text wrap="truncate" dimColor={dim}>
      <Text color={theme.brand[0]} dimColor={dim}>
        {spinnerGlyph(useAnimationTick())}
      </Text>
      {label ? (
        <Text color={theme.dim} dimColor={dim}>
          {" "}
          {label}
        </Text>
      ) : null}
    </Text>
  );
}

export function spinnerGlyph(tick: number): string {
  const index = ((tick % SPINNER_FRAMES.length) + SPINNER_FRAMES.length) % SPINNER_FRAMES.length;
  return SPINNER_FRAMES[index]!;
}

export type { SelectItem } from "../commands/types.js";

export const SELECT_TONE_WIDTH = 2;

const SELECT_MARKER_WIDTH = 2;

interface SelectListProps<T> {
  items: SelectItem<T>[];
  onSelect: (value: T) => void;
  isActive?: boolean;
  initialIndex?: number;
  columns?: number;
  maxRows?: number;
}

export function padDisplay(text: string, width: number): string {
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
    const label = padDisplay(clipWidth(texts[index]!, width), width);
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

  const totalLines = items.length;
  const { from, to } = lineViewport(
    items.map(() => 1),
    safeIndex,
    Math.max(1, maxRows ?? totalLines),
  );
  const withTone = items.some((item) => item.tone !== undefined);
  const toneWidth = withTone ? SELECT_TONE_WIDTH : 0;
  const rows = alignColumns(
    items.slice(from, to),
    Math.max(8, (columns ?? 0) - SELECT_MARKER_WIDTH - toneWidth),
    2,
    4,
  );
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
            {withTone ? (
              <Text color={raw.tone} wrap="truncate">
                {raw.tone === undefined ? "  " : "▌ "}
              </Text>
            ) : null}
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

interface StatusBarProps {
  blocks: readonly StatusBlock[];
  hint?: string;
  columns?: number;
  dim?: boolean;
  inset?: number;
}

const NBSP = "\u00a0";

function formatRate(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "";
  return value >= 10 ? `${Math.round(value)}${NBSP}tok/s` : `${value.toFixed(1)}${NBSP}tok/s`;
}

const INNER_SEPARATOR = " · ";

export function contextPercent(tokens: number, context_window: number): number {
  const percent = Math.round((tokens / context_window) * 100);
  return Math.max(0, Math.min(999, percent));
}

export function formatTokens(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "";
  if (value < 1000) return `${Math.round(value)}`;
  const units = [
    { size: 1e3, suffix: "K" },
    { size: 1e6, suffix: "M" },
    { size: 1e9, suffix: "B" },
  ] as const;
  let at = 0;
  while (at + 1 < units.length && value >= units[at + 1]!.size) at += 1;
  let scaled = value / units[at]!.size;
  if (scaled >= 999.5 && at + 1 < units.length) {
    at += 1;
    scaled = value / units[at]!.size;
  }
  const text = scaled >= 100 ? scaled.toFixed(0) : scaled.toFixed(1);
  return `${text.replace(/\.0$/, "")}${units[at]!.suffix}`;
}

function statusBlockSegments(block: StatusBlock, hint: string | undefined): StatusSegment[] {
  switch (block.id) {
    case "identity": {
      const { model, thinking } = block.facts;
      const view = thinkingView(thinking);
      return [
        { text: model.name === "" ? t("status.noModel") : model.name, color: theme.accent },
        { text: t("status.effort"), color: theme.dim },
        { text: view.text, color: view.dimmed ? theme.faint : theme.reasoning },
      ];
    }
    case "gates": {
      const { status, input_paused, output_paused, alive } = block.facts;
      const badge = status === "pending" ? { text: t("status.queued"), color: theme.warn } : null;
      const segments: StatusSegment[] = badge === null ? [] : [badge];
      const pushGate = (text: string, color: string) => {
        if (segments.length > 0) segments.push({ text: INNER_SEPARATOR, color: theme.dim });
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
      gate(t("status.gateInput"), input_paused);
      gate(t("status.gateOutput"), output_paused);
      return segments;
    }
    case "usage": {
      const segments: StatusSegment[] = [];
      const pushUsage = (text: string) => {
        if (segments.length > 0) segments.push({ text: INNER_SEPARATOR, color: theme.dim });
        segments.push({ text, color: theme.dim });
      };
      const { last_tokens, total_tokens, context_window } = block.facts;
      if (last_tokens != null) {
        pushUsage(
          context_window != null && context_window > 0
            ? t("status.context", { n: contextPercent(last_tokens, context_window) })
            : t("status.last_tokens", { n: formatTokens(last_tokens) }),
        );
      }
      if (total_tokens != null) {
        pushUsage(t("status.total_tokens", { n: formatTokens(total_tokens) }));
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
    case "phase": {
      const { spinner, label } = block.facts;
      return [
        { text: spinner, color: theme.brand[0] },
        { text: ` ${label}`, color: theme.dim },
      ];
    }
    case "keys":
      return hint ? [{ text: hint, color: theme.dim }] : [];
  }
}

function statusBarBlocks(props: StatusBarProps): StatusSegment[][] {
  return props.blocks.map((block) => statusBlockSegments(block, props.hint));
}

export function statusBarRows(props: StatusBarProps, columns = 80): StatusSegment[][] {
  const width = Math.max(MIN_CONTENT_COLUMNS, columns - STATUS_BAR_INSET);
  return packSegments(statusBarBlocks(props), width, [{ text: INNER_SEPARATOR, color: theme.dim }]);
}

export function StatusBar(props: StatusBarProps) {
  const rows = statusBarRows(props, props.columns ?? 80);
  const inset = props.inset ?? 1;
  return (
    <Box flexDirection="column" flexShrink={0} width="100%">
      {rows.map((row, index) => (
        <Box key={index} paddingX={inset} width="100%">
          <Text wrap="truncate" dimColor={props.dim}>
            {row.map((segment, i) => (
              <Text key={i} color={segment.color} bold={segment.bold} dimColor={props.dim}>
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

function lineViewport(
  heights: readonly number[],
  selected: number,
  maxLines: number,
): { from: number; to: number } {
  const total = heights.length;
  if (total === 0) return { from: 0, to: 0 };
  const active = Math.max(0, Math.min(selected, total - 1));
  const limit = Math.max(heights[active]!, maxLines);
  let from = active;
  let lines = heights[active]!;
  while (from > 0 && lines + heights[from - 1]! <= limit) {
    from -= 1;
    lines += heights[from]!;
  }
  let to = active + 1;
  while (to < total && lines + heights[to]! <= limit) {
    lines += heights[to]!;
    to += 1;
  }
  return { from, to };
}

function viewport(total: number, selected: number, maxRows: number): { from: number; to: number } {
  const size = Math.min(total, Math.max(0, maxRows));
  if (size <= 0) return { from: 0, to: 0 };
  const active = Math.max(0, Math.min(selected, total - 1));
  const from = Math.max(0, Math.min(active - size + 1, total - size));
  return { from, to: from + size };
}

interface BottomMenuProps {
  items: MenuItem[];
  selected: number;
  maxRows: number;
  columns: number;
  tone: string;
  topLine?: string;
}

const MENU_SCREEN_INSET = 2;
const MENU_BAR_WIDTH = 1;
const MENU_PADDING_LEFT = 1;
const MENU_PADDING_RIGHT = 2;
const MENU_MARKER_WIDTH = 2;
const MENU_GAP = 2;
const MENU_HINT_MIN = 4;

function menuWidth(columns: number): number {
  return Math.max(8, columns - MENU_SCREEN_INSET * 2);
}

export function BottomMenu({ items, selected, maxRows, columns, tone, topLine }: BottomMenuProps) {
  const width = menuWidth(columns);
  const inner = Math.max(1, width - MENU_BAR_WIDTH - MENU_PADDING_LEFT - MENU_PADDING_RIGHT);
  const innerRows = Math.max(0, maxRows - (topLine ? 1 : 0));
  const { from, to } = viewport(items.length, selected, innerRows);
  const active = Math.max(0, Math.min(selected, items.length - 1));
  const rows = alignColumns(
    items.slice(from, to),
    Math.max(1, inner - MENU_MARKER_WIDTH),
    MENU_GAP,
    MENU_HINT_MIN,
  );
  return (
    <Box flexDirection="row" width={width} flexShrink={0}>
      <Box width={MENU_BAR_WIDTH} flexShrink={0} backgroundColor={tone} />
      <Box
        flexDirection="column"
        width={width - MENU_BAR_WIDTH}
        paddingLeft={MENU_PADDING_LEFT}
        paddingRight={MENU_PADDING_RIGHT}
        backgroundColor={theme.surface}
      >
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
                  <Text color={isActive ? theme.brand[0] : theme.dim}>
                    {isActive ? "▪ " : "  "}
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
    </Box>
  );
}

export function PastedImagesBar({ count, dim }: { count: number; dim?: boolean }) {
  return (
    <Box paddingLeft={2}>
      <Text color={theme.tool} wrap="truncate" dimColor={dim}>
        {`📎 ${t("input.pastedImages", { n: count })}`}
      </Text>
    </Box>
  );
}

export const INBOX_MAX_ROWS = 3;

const INBOX_SOURCE_MAX = 12;

function inboxPrefix(source: AgentNS.MessageSource): string {
  if (source.kind === "user") return t("inbox.pending");
  const label = source.label;
  return label.length > INBOX_SOURCE_MAX ? `${label.slice(0, INBOX_SOURCE_MAX)}…` : label;
}

function inboxBarColor(priority: InboxItem["priority"]): string {
  return priority === "high" ? theme.warn : theme.dim;
}

export function inboxAreaWidth(columns: number): number {
  return screenWidth(columns);
}

export function InboxArea({
  items,
  columns,
  dim,
}: {
  items: readonly InboxItem[];
  columns: number;
  dim?: boolean;
}) {
  if (items.length === 0) return null;
  const overflow = items.length > INBOX_MAX_ROWS;
  const shown = overflow ? items.slice(0, INBOX_MAX_ROWS - 1) : items;
  const remaining = items.length - shown.length;
  const width = inboxAreaWidth(columns);
  return (
    <Box flexDirection="row" width={width} flexShrink={0}>
      <Box flexDirection="column" width={SIDE_BAR_WIDTH} flexShrink={0}>
        {shown.map((item) => (
          <Box key={item.message_id} height={1} backgroundColor={inboxBarColor(item.priority)} />
        ))}
        {overflow ? <Box height={1} backgroundColor={theme.faint} /> : null}
      </Box>
      <Box
        flexDirection="column"
        width={width - SIDE_BAR_WIDTH}
        paddingLeft={SIDE_PADDING_X}
        paddingRight={SIDE_PADDING_X}
        backgroundColor={theme.surfaceRaised}
      >
        {shown.map((item) => (
          <Text key={item.message_id} wrap="truncate" dimColor={dim}>
            <Text color={theme.dim} dimColor={dim}>
              {item.priority}
            </Text>
            <Text color={theme.dim} dimColor={dim}>{` ${inboxPrefix(item.source)}`}</Text>
            <Text color={theme.reasoning} dimColor={dim}>{` ${item.preview}`}</Text>
          </Text>
        ))}
        {overflow ? (
          <Text color={theme.dim} wrap="truncate" dimColor={dim}>
            {t("inbox.more", { n: remaining })}
          </Text>
        ) : null}
      </Box>
    </Box>
  );
}

export function AsyncTasksLine({
  tasks,
  columns,
  dim,
}: {
  tasks: readonly AsyncTaskItem[];
  columns: number;
  dim?: boolean;
}) {
  if (tasks.length === 0) return null;
  const width = inboxAreaWidth(columns);
  return (
    <Box flexDirection="row" width={width} flexShrink={0}>
      <Box width={SIDE_BAR_WIDTH} height={1} flexShrink={0} backgroundColor={theme.tool} />
      <Box
        flexDirection="row"
        width={width - SIDE_BAR_WIDTH}
        paddingLeft={SIDE_PADDING_X}
        paddingRight={SIDE_PADDING_X}
        backgroundColor={theme.surfaceRaised}
      >
        <Text color={theme.reasoning} wrap="truncate" dimColor={dim}>
          {t("asyncTasks.running", { n: tasks.length })}
        </Text>
      </Box>
    </Box>
  );
}

const PANEL_MIN_WIDTH = 28;

export function panelWidth(columns: number, contentWidth: number): number {
  const widest = Math.max(8, columns);
  const wanted = contentWidth + PANEL_BAR_WIDTH + PANEL_PADDING_X * 2;
  return Math.min(widest, Math.max(PANEL_MIN_WIDTH, wanted));
}

export function panelInnerWidth(width: number): number {
  return Math.max(1, width - PANEL_BAR_WIDTH - PANEL_PADDING_X * 2);
}

export function hintRowWidth(hints: readonly (readonly [string, string])[]): number {
  return hints.reduce(
    (total, [key, label], index) =>
      total + displayWidth(key) + 1 + displayWidth(label) + (index === 0 ? 0 : 2),
    0,
  );
}

interface PanelProps {
  tone: string;
  title: string;
  width: number;
  hints?: readonly (readonly [string, string])[];
  children: ReactNode;
}

export function Panel({ tone, title, width, hints, children }: PanelProps) {
  const inner = panelInnerWidth(width);
  return (
    <Box width={width} flexDirection="row" backgroundColor={theme.surfaceRaised}>
      <Box width={PANEL_BAR_WIDTH} flexShrink={0} backgroundColor={tone} />
      <Box
        flexDirection="column"
        width={inner + PANEL_PADDING_X * 2}
        paddingX={PANEL_PADDING_X}
        paddingY={1}
      >
        <Text color={tone} bold wrap="wrap">
          {title}
        </Text>
        <Box flexDirection="column" marginTop={1}>
          {children}
        </Box>
        {hints && hints.length > 0 ? (
          <Box marginTop={1} gap={2}>
            {hints.map(([key, label]) => (
              <Text key={key} wrap="truncate">
                <Text color={theme.dim}>{key}</Text>
                <Text color={theme.reasoning}>{` ${label}`}</Text>
              </Text>
            ))}
          </Box>
        ) : null}
      </Box>
    </Box>
  );
}

export function listHints(backLabel: string = t("ui.back")): [string, string][] {
  return [
    ["↑ ↓", t("ui.select")],
    ["Enter", t("ui.confirm")],
    ["Esc", backLabel],
  ];
}

export function KeyHints({ hints }: { hints: [string, string][] }) {
  return (
    <Box paddingLeft={1} gap={2}>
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
