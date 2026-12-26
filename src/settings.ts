import type { SettingRowWithLayer } from "@ai-zen/agents-sdk";

import { parseConfigDocument, type AppConfig, type Preferences, type ViewMode } from "./config.js";
import { failureLogText } from "./failure.js";
import { t } from "./i18n/index.js";

// 宿主送来的设置行：过线之后 default 与 value 成了可选格（JSON 那一份），cli 只读这两格
export type SettingCell = Omit<SettingRowWithLayer, "default" | "value" | "layer"> & {
  readonly default?: unknown;
  readonly value?: unknown;
};

export type SettingCellWithLayer = SettingCell & { readonly layer: SettingRowWithLayer["layer"] };

export interface ConfigClient {
  readonly models: {
    readonly endpoints: { readonly list: { query(): Promise<{ endpoints: readonly unknown[] }> } };
    readonly textModels: {
      readonly list: { query(): Promise<{ textModels: readonly unknown[] }> };
    };
    readonly imageModels: {
      readonly list: { query(): Promise<{ imageModels: readonly unknown[] }> };
    };
  };
  readonly settings: {
    readonly get: { query(): Promise<{ settings: readonly SettingCell[] }> };
  };
}

export async function readConfig(client: ConfigClient): Promise<AppConfig> {
  const [endpoints, textModels, imageModels, { settings }] = await Promise.all([
    client.models.endpoints.list.query(),
    client.models.textModels.list.query(),
    client.models.imageModels.list.query(),
    client.settings.get.query(),
  ]);
  return {
    ...parseConfigDocument({
      endpoints: endpoints.endpoints,
      models: textModels.textModels,
      imageModels: imageModels.imageModels,
    }),
    ...preferencesOf(settings),
  };
}

export function preferencesOf(rows: readonly SettingCell[]): Preferences {
  const at = new Map(rows.map((row) => [row.key, row] as const));
  const rowOf = (key: string): SettingCell => {
    const row = at.get(key);
    if (row === undefined) {
      throw new Error(t("settings.fieldMissing", { key }));
    }
    return row;
  };
  const text = (key: string): string => {
    const value = rowOf(key).value;
    if (typeof value !== "string") throw wrong(key, "a string", value);
    return value;
  };
  const viewModeOf = (): ViewMode => {
    const row = at.get("viewMode");
    if (row === undefined) return "detailed";
    const value = row.value;
    if (value !== "detailed" && value !== "brief") {
      throw new TypeError(
        `setting "viewMode" came back as ${String(value)}; expected detailed or brief`,
      );
    }
    return value;
  };
  const idOf = (key: string): string | null => {
    const value = rowOf(key).value;
    if (value === null) return null;
    if (typeof value !== "string") throw wrong(key, "an id or null", value);
    return value === "" ? null : value;
  };
  const bellOnIdleOf = (): boolean => {
    const row = at.get("bellOnIdle");
    if (row === undefined) return true;
    return bool(row.value, "bellOnIdle");
  };
  return {
    language: text("language"),
    autoTitle: bool(rowOf("autoTitle").value, "autoTitle"),
    maxToolOutput: numberOf(rowOf("maxToolOutput").value),
    abortedStrategy: text("abortedStrategy"),
    defaultAgent: idOf("defaultAgent"),
    defaultModel: idOf("defaultModel"),
    defaultImageModel: idOf("defaultImageModel"),
    defaultMigrationModel: idOf("defaultMigrationModel"),
    namingModel: idOf("namingModel"),
    viewMode: viewModeOf(),
    bellOnIdle: bellOnIdleOf(),
  };
}

export async function readViewMode(
  client: Pick<ConfigClient, "settings">,
  warn: (line: string) => void,
): Promise<ViewMode> {
  try {
    const { settings } = await client.settings.get.query();
    const row = settings.find((one) => one.key === "viewMode");
    if (row === undefined) return "detailed";
    const value = row.value;
    if (value === "detailed" || value === "brief") return value;
    throw new Error(t("settings.badViewMode", { value: String(value) }));
  } catch (error) {
    warn(`无法读取宿主的显示模式设置：${failureLogText(error)}（将按详细模式启动）`);
    return "detailed";
  }
}

function bool(value: unknown, key: string): boolean {
  if (typeof value !== "boolean") throw wrong(key, "true or false", value);
  return value;
}

function numberOf(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw wrong("maxToolOutput", "a number", value);
  return value;
}

function wrong(key: string, wanted: string, value: unknown): TypeError {
  return new TypeError(`setting "${key}" came back as ${typeof value}; expected: ${wanted}`);
}
