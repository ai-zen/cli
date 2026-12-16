/**
 * 插件那一屏：列出这一台宿主发现的插件（出厂＋用户），用户那几行带开关。
 *
 * 这一屏只认宿主交回来的那几格（`PluginRow` 的 `origin` / `enabled` / `state` / `reason` 与顶层的
 * `stateError`），不认任何插件 id，也不自己判「哪一颗该不该能停」：
 *
 * - `origin: "factory"` 那几行只读（宿主那边拒改，界面这里也不发那条调用）；
 * - `enabled` 是**愿望**、`state` 是**本次启动的实际结果**：两格分开画，不另造第三格「待重启」——
 *   两格对不上（愿望已改、本次启动还没跟上）就在这一行后面说「重启宿主后生效」，两个方向各一句；
 * - `reason` / `stateError` 是宿主那边已经渲染好的一句成品话：**原样上屏，不再翻一次**（这里译一遍
 *   就与宿主那一侧的语言判据分成两处了）。
 *
 * 开关写下去的应答是**整份**表（与 `settings.set` 同一个做法）：外面把那一份直接放回这一屏，这一屏
 * 不自己把一行叠到旧的那一份上 —— 叠法一旦漏掉一格，屏上就安静地留着旧状态。失败时宿主那一句原话
 * 留在屏上、不换屏、也不假装改成了。
 */
import { useState } from "react";
import { Box, Text, useCursor, useInput } from "ink";
import type { PluginRow } from "../../plugins.js";
import { KeyHints } from "../components.js";
import { theme } from "../theme.js";
import { usableFrameRows } from "../text.js";
import { Header, Row, WizardFrame, textRows } from "../config-wizard/frame.js";
import { t } from "../../i18n/index.js";

export interface PluginsScreenProps {
  columns: number;
  rows: number;
  /** `plugins.list` 交回的那一份；开关写完之后换成 `plugins.setEnabled` 交回的那一份 */
  plugins: readonly PluginRow[];
  /** 状态表读不出来时宿主给的那一句（`plugins.json` 坏掉，fail-closed）—— 有就摆在屏顶 */
  stateError?: string | null;
  notice?: string | null;
  /** 切一颗的开关：返回宿主那一句失败原话；成功是 `null`（新的整份表由外面放回这一屏） */
  onToggle: (id: string, enabled: boolean) => Promise<string | null>;
  onBack: () => void;
}

function originText(row: PluginRow): string {
  return row.origin === "factory" ? t("plugins.origin.factory") : t("plugins.origin.user");
}

function stateText(row: PluginRow): string {
  if (row.state === "installed") return t("plugins.state.installed");
  if (row.state === "disabled") return t("plugins.state.disabled");
  return t("plugins.state.failed");
}

/**
 * 一行右边那串：来源 · 愿望（只对用户行）· 本次启动的实际结果 · 待重启（两格对不上）· 只读（出厂行）。
 *
 * 待重启那一句只由两格推：`state === "installed"` 说「这一趟装上了」，`enabled` 说「盘上想不想让它装」。
 * 两者不一致就是「改了开关，下一次启动才跟上」；这里不读第三格。
 */
function hintOf(row: PluginRow): string {
  const parts: string[] = [originText(row)];
  if (row.origin === "user") {
    parts.push(row.enabled ? t("plugins.enabled") : t("plugins.disabled"));
  }
  parts.push(stateText(row));
  if (row.enabled !== (row.state === "installed")) {
    parts.push(row.enabled ? t("plugins.pending.enable") : t("plugins.pending.disable"));
  }
  if (row.origin === "factory") parts.push(t("plugins.readonly"));
  return parts.join(" · ");
}

/** 一颗插件那几行：主行（标记 + id + 那一串）＋ 有 `reason` 就原样折在下面（成品话不再译） */
function pluginLines(row: PluginRow, columns: number, selected: boolean): Row[] {
  const marker = selected ? "❯ " : "  ";
  const lines = textRows(
    `${marker}${row.id}  ${hintOf(row)}`,
    columns,
    selected ? theme.highlight : theme.assistant,
    selected,
  );
  if (row.reason !== undefined) {
    for (const line of textRows(row.reason, Math.max(8, columns - 4), theme.error)) {
      lines.push({ text: `    ${line.text}`, color: theme.error, bold: false });
    }
  }
  return lines;
}

export function PluginsScreen(props: PluginsScreenProps) {
  const { columns, rows, plugins, stateError, notice, onToggle, onBack } = props;
  const [index, setIndex] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const { setCursorPosition } = useCursor();
  setCursorPosition(undefined);

  const current = plugins.length === 0 ? -1 : Math.min(index, plugins.length - 1);

  useInput((char, key) => {
    if (key.escape || (key.ctrl && char === "c")) {
      onBack();
      return;
    }
    if (plugins.length === 0) return;
    if (key.upArrow) {
      setIndex((i) => (i - 1 + plugins.length) % plugins.length);
      return;
    }
    if (key.downArrow) {
      setIndex((i) => (i + 1) % plugins.length);
      return;
    }
    if (!key.return) return;
    const row = plugins[current];
    if (row === undefined) return;
    // 出厂那几行只读：不发那条调用（宿主那边也会拒，界面这一步让按下去安静无动作）
    if (row.origin !== "user") return;
    const wanted = !row.enabled;
    setFailure(null);
    void onToggle(row.id, wanted).then((failed) => {
      if (failed !== null) setFailure(failed);
    });
  });

  const headerRows: Row[] = [
    ...textRows(t("plugins.title"), columns, theme.highlight, true),
    ...(stateError ? textRows(stateError, columns, theme.error) : []),
    ...(notice ? textRows(notice, columns, theme.dim) : []),
    ...(failure ? textRows(`✖ ${failure}`, columns, theme.error) : []),
  ];

  const blocks = plugins.map((row, at) => pluginLines(row, columns, at === current));
  const budget = Math.max(1, usableFrameRows(rows) - (headerRows.length + 3));
  let from = current < 0 ? 0 : current;
  let to = current < 0 ? 0 : current + 1;
  let used = current < 0 ? 0 : (blocks[current]?.length ?? 0);
  while (to < blocks.length && used + (blocks[to]?.length ?? 0) <= budget) {
    used += blocks[to]?.length ?? 0;
    to += 1;
  }
  while (from > 0 && used + (blocks[from - 1]?.length ?? 0) <= budget) {
    from -= 1;
    used += blocks[from]?.length ?? 0;
  }
  let visibleLines = blocks.slice(from, to).flat();
  if (visibleLines.length > budget) visibleLines = visibleLines.slice(0, budget);

  const contentLines = headerRows.length + 1 + Math.max(visibleLines.length, 1) + 1;

  return (
    <WizardFrame columns={columns} rows={rows} contentLines={contentLines}>
      <Header rows={headerRows} />
      <Box marginTop={1} flexDirection="column">
        {visibleLines.length > 0 ? (
          visibleLines.map((line, at) => (
            <Text key={at} color={line.color} bold={line.bold} wrap="truncate">
              {line.text}
            </Text>
          ))
        ) : (
          <Text color={theme.faint} wrap="truncate">
            {t("wiz.listEmpty")}
          </Text>
        )}
      </Box>
      <KeyHints
        hints={[
          ["↑ ↓", t("ui.select")],
          ["Enter", t("ui.confirm")],
          ["Esc", t("ui.back")],
        ]}
      />
    </WizardFrame>
  );
}
