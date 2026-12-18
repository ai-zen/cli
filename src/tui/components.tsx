import { createContext, useContext, useState, type ReactNode } from "react";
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

/**
 * 转圈那一格此刻该是哪个字符。
 *
 * 阶段信息挪进状态栏之后，spinner 不再是 `<Spinner>` 那个组件（状态栏的每一段是数据、不是组件），
 * 于是转圈成了「主屏按动画钟取一格、当数据交下去」。帧表只留这一份：两处各写一张表，迟早有一处少一帧。
 */
export function spinnerGlyph(tick: number): string {
  const index = ((tick % SPINNER_FRAMES.length) + SPINNER_FRAMES.length) % SPINNER_FRAMES.length;
  return SPINNER_FRAMES[index]!;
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
  /** 浮层开着时把底下这一大片压暗（ink 没有 alpha，压暗是 scrim 的等价物） */
  dim?: boolean;
  /** 两侧留几列（缺省 1）：在输入块里那一次要贴齐块的左内边距，传 0 */
  inset?: number;
}

const NBSP = "\u00a0";

function formatRate(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "";
  return value >= 10 ? `${Math.round(value)}${NBSP}tok/s` : `${value.toFixed(1)}${NBSP}tok/s`;
}

const INNER_SEPARATOR = " · ";

/** 这一轮的量占上下文窗口几成：四舍五入到整数个百分点，上限写 999（窗口再小也不写出四位数） */
export function contextPercent(tokens: number, contextWindow: number): number {
  const percent = Math.round((tokens / contextWindow) * 100);
  return Math.max(0, Math.min(999, percent));
}

/**
 * 把 token 数写成人看的样子：`999` / `1.2K` / `20.3K` / `1.2M` / `3B`。
 *
 * 一位小数、`>= 100` 时不要小数；`.0` 结尾的省掉（`12.0K` 写 `12K`）。`999_999` 这种一位小数会进位成
 * `1000K` 的，往上进一位写 `1M`。
 */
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
  // 999_999 → 999.999K：一位小数会写成 1000K，那还不如写 1M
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
        // 显示的是**这台模型自己的名字**（`ModelState.name`，配置里那一格 `name`）：`modelId` 带着
        // 供应商前缀（`opencode-go:deepseek-v4.1-flash`），状态栏那一行没地方摆供应商 —— 那是 `/model`
        // 那一屏的事（它一屏只列一个供应商）。名字空着（配置里连这一台都找不到）才写那个「—」。
        { text: model.name === "" ? t("status.noModel") : model.name, color: theme.accent },
        { text: t("status.effort"), color: theme.dim },
        { text: view.text, color: view.dimmed ? theme.faint : theme.reasoning },
      ];
    }
    case "gates": {
      const { status, inputPaused, outputPaused, alive } = block.facts;
      if (status === null) return [];
      // 「处理中 / 空闲」那两格已经拿掉：此刻在干什么由阶段那一格说（`phase` 块，排在速率后面），
      // 闲着就是没有那一格。留下的是阶段说不出来的那两档 —— 压着活的 `pending`，以及
      // `state_update` 里那个 `unknown`（这条路上看不到这一段了，见 `server-client/mirror.ts` 的
      // `MirrorState`）：前者阶段一律不报，后者写成一个分支而不是落进「其余算空闲」——
      // 那一句「不知道」画成一盏「空闲」灯，不报错、不抛异常，只是错的。
      const badge =
        status === "working" || status === "idle"
          ? null
          : status === "pending"
            ? { text: t("status.queued"), color: theme.warn }
            : { text: t("这条路上看不到这一段了"), color: theme.faint };
      const segments: StatusSegment[] = badge === null ? [] : [badge];
      const pushGate = (text: string, color: string) => {
        // 分隔符跟着前一段走：徽标拿掉之后这一块是**从闸门起头**的，先推一个 `·` 就顶在段首了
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
      const { lastTokens, totalTokens, contextWindow } = block.facts;
      if (lastTokens != null) {
        // 知道这台模型的窗口就报百分比（opencode 那个「39,413 20%」里的 20%）；不知道就报这一轮的量，
        // 不编一个分母出来
        pushUsage(
          contextWindow != null && contextWindow > 0
            ? t("status.context", { n: contextPercent(lastTokens, contextWindow) })
            : t("status.lastTokens", { n: formatTokens(lastTokens) }),
        );
      }
      if (totalTokens != null) {
        pushUsage(t("status.totalTokens", { n: formatTokens(totalTokens) }));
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
      // 与旧版那一行（`PhaseLine`）同一副配色：转圈的字符是品牌色、文案是暗色。两段而不是一段，
      // 是为了让那一个字符与后面的话各是各的颜色（合成一段就只能一个色）
      return [
        { text: spinner, color: theme.brand[0] },
        { text: ` ${label}`, color: theme.dim },
      ];
    }
    case "keys":
      // 底带上是深色底块，`faint` 落上去太暗（对比度不到 2:1）—— 提示那一行得看得见
      return hint ? [{ text: hint, color: theme.dim }] : [];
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
  /** 左侧那条竖线的颜色（与输入块那条同一个色：`promptTone`） */
  tone: string;
  topLine?: string;
}

/** 与输入块同一个几何：整屏左右各留 2 列，块是 `columns - 4` 宽、左边 1 列竖线 */
const MENU_SCREEN_INSET = 2;
const MENU_BAR_WIDTH = 1;
/** 块内左内边距：比输入块少一列 —— 候选那两格选中标记自己就占了两列，再缩一格才不显得悬在中间 */
const MENU_PADDING_LEFT = 1;
/** 块内右内边距：与输入块那列对齐 */
const MENU_PADDING_RIGHT = 2;
/** 选中标记「▪ 」占两列 */
const MENU_MARKER_WIDTH = 2;
const MENU_GAP = 2;
const MENU_HINT_MIN = 4;

/** 候选块的外框宽度：与输入块同宽 */
function menuWidth(columns: number): number {
  return Math.max(8, columns - MENU_SCREEN_INSET * 2);
}

/**
 * 候选块（`/` 的命令提示与 `@` 的文件提示共用）。
 *
 * 它是**浮层**：由屏上那一层绝对定位在输入块上沿（`chat.tsx`），不占排版的行 —— 从前它摆在底部那一列里，
 * 一弹出来就把转录区挤矮几行，前面的正文被顶走。
 *
 * 样子照输入块来（左边一条实心竖线、比终端底色只亮一档的底块）：候选的文字与草稿的
 * 第一个字对齐，读起来是输入框往上长出来的一截。所以底色必须是实心的 —— 浮层压在正文上，底块漏一行，
 * 底下的字就从缝里透出来。上下不给内边距：每一条候选自己就是一行。
 *
 * 左内边距比输入块少一列（`MENU_PADDING_LEFT`）：输入块里那个字就摆在离竖线两列的地方，候选前面
 * 还有两格选中标记，所以缩一列就刚好。
 */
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

export function inboxAreaLines(count: number): number {
  if (count <= 0) return 0;
  return Math.min(count, INBOX_MAX_ROWS);
}

export function inboxPrefix(source: AgentNS.MessageSource): string {
  if (source.kind === "user") return t("inbox.pending");
  const label = source.label;
  return label.length > INBOX_SOURCE_MAX ? `${label.slice(0, INBOX_SOURCE_MAX)}…` : label;
}

/** 排队区左边那条色条：优先级高的给黄（还压着没处理的那几句），低的给暗色 */
const INBOX_BAR: Record<InboxItem["priority"], string> = {
  high: theme.warn,
  low: theme.dim,
};

/** 「还有 N 条」那一行不是哪一条消息，色条给最暗那一档 */
const INBOX_MORE_BAR = theme.faint;

const SCREEN_INSET = 4;
const INBOX_BAR_WIDTH = 1;
const INBOX_PADDING_X = 2;

/** 排队区外框宽度：与输入块、通知栏左右对齐（整屏宽减两侧各 2 列留白） */
export function inboxAreaWidth(columns: number): number {
  return Math.max(8, columns - SCREEN_INSET);
}

/** 某一档优先级的色条颜色 */
export function inboxBarColor(priority: InboxItem["priority"]): string {
  return INBOX_BAR[priority];
}

/**
 * 排队区（还压着没发出去的那几句）：照输入块那副样子 —— 左边一列实心色条、右边一块底色。
 *
 * 底色用 `theme.surfaceRaised`（与通知栏同一层，比输入块那一层亮一档）：它紧贴在输入块上面，
 * 同色就与草稿连成一块，分不出哪几行是「还没发的话」、哪一行是「正在打的字」。
 * 色条按优先级分色（`inboxBarColor`），一行一格，同一条连着的那几行自然连成一根。
 */
export function InboxArea({
  items,
  columns,
  dim,
}: {
  items: readonly InboxItem[];
  /** 整屏列数：外框宽度与块内宽度都从它算（与输入块、通知栏同一个几何） */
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
      <Box flexDirection="column" width={INBOX_BAR_WIDTH} flexShrink={0}>
        {shown.map((item) => (
          // 空的 Box 不给高度就是 0 行（与通知栏那一列同一个道理）
          <Box key={item.messageId} height={1} backgroundColor={INBOX_BAR[item.priority]} />
        ))}
        {overflow ? <Box height={1} backgroundColor={INBOX_MORE_BAR} /> : null}
      </Box>
      <Box
        flexDirection="column"
        width={width - INBOX_BAR_WIDTH}
        paddingLeft={INBOX_PADDING_X}
        paddingRight={INBOX_PADDING_X}
        backgroundColor={theme.surfaceRaised}
      >
        {shown.map((item) => (
          <Text key={item.messageId} wrap="truncate" dimColor={dim}>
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

/**
 * 浮层面板：**没有框线**，区块边界靠「底色块 + 左侧色条」划（opencode 那个 Dialog 也是无边框卡片）。
 *
 * 为什么不画框：框线一圈要吃掉两行两列，宽度一窄就只剩框、弹窗里的话被挤成一列一字；底色块不吃行，
 * 横向也不吃列，同样的终端宽度下内容能多放四列。
 *
 * 三条硬规矩：
 *
 * - **底色块必须是实心的**。浮层压在对话上面，底块只要漏一行，底下的字就从缝里透出来 —— 那一行读起来
 *   是「两段话叠在一起」。所以列宽给死、`paddingY` 上下各一行都铺底色，色条用 `backgroundColor` 而不是
 *   `▌` 字符（字符只在有字的那一行才画得出来，空行会断）。
 * - **面板里每句话都得自己给色**。底色块一铺，终端默认前景色（浅色主题下是黑的）就沉进去了。
 *   `theme.assistant` 是这层底上的正文字色。
 * - 底色用 `theme.surfaceRaised`（比输入块再亮一档）：浮层开着重时底下那片是压暗的，卡片要比它们都亮。
 * - 行数自算是「除内容之外的固定行数」，见 `PANEL_CHROME_ROWS`：它同时被 `layout.ts` 的
 *   `pickerLines` 用来算「这块屏最多能摆几条候选」，两处必须对得上，所以它是这里导出的常量。
 */
export const PANEL_BAR_WIDTH = 2;
export const PANEL_PADDING_X = 2;
/** 面板除内容之外的固定行数：上下内边距各一行 + 标题 + 内容前空行 + 提示前空行 + 提示行 */
export const PANEL_CHROME_ROWS = 6;
export const PANEL_MIN_WIDTH = 28;

/**
 * 面板该多宽：内容要多少给多少，夹在「最小宽度」与「终端宽度 − 2」之间（两侧各留一列，不贴着边缘）。
 *
 * 上限是硬上限、下限是软的：终端比 `PANEL_MIN_WIDTH` 还窄时跟着终端缩（宁可窄也不许撑出屏 ——
 * 撑出去的那几列会被终端切掉，而切掉的是右边，读的人看不出来）。
 */
export function panelWidth(columns: number, contentWidth: number): number {
  const widest = Math.max(8, columns - 2);
  const wanted = contentWidth + PANEL_BAR_WIDTH + PANEL_PADDING_X * 2;
  return Math.min(widest, Math.max(PANEL_MIN_WIDTH, wanted));
}

/** 面板里能放内容的那几列（外框宽度减掉色条与两侧内边距） */
export function panelInnerWidth(width: number): number {
  return Math.max(1, width - PANEL_BAR_WIDTH - PANEL_PADDING_X * 2);
}

/** 一行键位提示要占几列（键与说明之间一个空格，两条之间 `gap` 两列） */
export function hintRowWidth(hints: readonly (readonly [string, string])[]): number {
  return hints.reduce(
    (total, [key, label], index) =>
      total + displayWidth(key) + 1 + displayWidth(label) + (index === 0 ? 0 : 2),
    0,
  );
}

export interface PanelProps {
  /** 色条与标题的颜色：一个语境的色调，选择器紫、表单黄、详情青 */
  tone: string;
  title: string;
  /** 外框宽度（含色条与两侧内边距），来自 `panelWidth` */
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
        {/* 标题折行、不裁：破坏性动作之前那一问的代价就在标题里（`/shutdown` 的「同机其他客户端也会断开」
            落在后半截）——裁掉后半截等于少说一个事实。代价是长标题会把面板撑高几行，
            `PANEL_CHROME_ROWS` 量的是「一行标题」那一种。 */}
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
