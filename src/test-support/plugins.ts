import type { PluginRow, PluginsListing } from "../plugins.js";

export function pluginRows(
  overrides: Partial<Record<string, Partial<PluginRow>>> = {},
): PluginRow[] {
  const rows: PluginRow[] = [
    { id: "handoff", origin: "factory", enabled: true, state: "installed" },
    { id: "smoke", origin: "user", enabled: true, state: "installed" },
  ];
  return rows.map((row) => ({ ...row, ...(overrides[row.id] ?? {}) }));
}

export function pluginsListing(plugins: readonly PluginRow[], stateError?: string): PluginsListing {
  return stateError === undefined
    ? { plugins: [...plugins] }
    : { plugins: [...plugins], stateError };
}
