/**
 * 用例台面那一份**插件表**：`plugins.list` / `plugins.setEnabled` 交回的那一份（`PluginsListing`）。
 *
 * 为什么要有它：插件那一屏不认过程名之外的任何宿主事实 —— 一行的 `origin` / `enabled` / `state` /
 * `reason` 与顶层的 `stateError` 就是它画的全部内容。用例的假宿主按这个形状回答，才知道「出厂那几行
 * 只读、用户那几行带开关」与「两格不一致就是待重启」这两件事是不是照宿主给的那份表画的。
 *
 * **不模拟宿主那一侧的判据**：一张表交回什么就是什么（要演「装了又停用、重启前后两格不一致」就直接
 * 给那一行换两格）；`plugins.setEnabled` 的三种错也不在台面上判，用例要的错由假宿主那一侧抛那一句。
 */
import type { PluginRow, PluginsListing } from "../plugins.js";

/**
 * 一份默认的表：一颗出厂（`handoff`）＋一颗用户插件（`smoke`），都在本次启动装上了。
 *
 * `overrides` 按 id 换某几格（例如把 `smoke` 的 `state` 换成 `"disabled"`，演「已启用、本次未运行」）。
 */
export function pluginRows(
  overrides: Partial<Record<string, Partial<PluginRow>>> = {},
): PluginRow[] {
  const rows: PluginRow[] = [
    { id: "handoff", origin: "factory", enabled: true, state: "installed" },
    { id: "smoke", origin: "user", enabled: true, state: "installed" },
  ];
  return rows.map((row) => ({ ...row, ...(overrides[row.id] ?? {}) }));
}

/** 一整份回执（两格行 + 顶层那一笔状态表的错，没坏就不给） */
export function pluginsListing(plugins: readonly PluginRow[], stateError?: string): PluginsListing {
  return stateError === undefined
    ? { plugins: [...plugins] }
    : { plugins: [...plugins], stateError };
}

/**
 * 把一次 `plugins.setEnabled` 的 `{ id, enabled }` 落到一张表上：只换那一行的**愿望**那一格
 * （`state` 是本次启动的结果，写一次开关不会跟着变 —— 这与宿主那一侧同一条口径）。
 *
 * 那张表里没有这个 id 时原样不动（宿主会按 `not-found` / `plugin-missing` 拒；用例要演那一路就让
 * 假宿主直接抛，不在这里造一个宽松的模拟）。
 */
export function appliedPluginEnabled(
  rows: readonly PluginRow[],
  id: string,
  enabled: boolean,
): PluginRow[] {
  return rows.map((row) => (row.id === id ? { ...row, enabled } : row));
}
