import type { SettingRowWithLayer } from "@ai-zen/agents-sdk";

import { parseConfigDocument, type AppConfig, type Preferences, type ViewMode } from "./config.js";
import { failureLogText } from "./failure.js";
import { getLocale, t } from "./i18n/index.js";

// 宿主送来的设置行：过线之后 default 与 value 成了可选格（JSON 那一份），cli 只读这两格
type SettingCell = Omit<SettingRowWithLayer, "default" | "value" | "layer"> & {
  readonly default?: unknown;
  readonly value?: unknown;
};

export type SettingCellWithLayer = SettingCell & { readonly layer: SettingRowWithLayer["layer"] };

export interface ConfigClient {
  readonly models: {
    readonly endpoints: { readonly list: { query(): Promise<{ endpoints: readonly unknown[] }> } };
    readonly text_models: {
      readonly list: { query(): Promise<{ text_models: readonly unknown[] }> };
    };
    readonly image_models: {
      readonly list: { query(): Promise<{ image_models: readonly unknown[] }> };
    };
  };
  readonly settings: {
    readonly get: { query(): Promise<{ settings: readonly SettingCell[] }> };
  };
}

export async function readConfig(
  client: ConfigClient,
  warn?: (line: string) => void,
): Promise<AppConfig> {
  const [endpoints, text_models, image_models, { settings }] = await Promise.all([
    client.models.endpoints.list.query(),
    client.models.text_models.list.query(),
    client.models.image_models.list.query(),
    client.settings.get.query(),
  ]);
  return {
    ...parseConfigDocument({
      endpoints: endpoints.endpoints,
      models: text_models.text_models,
      image_models: image_models.image_models,
    }),
    ...preferencesOf(settings, warn),
  };
}

const FALLBACK = {
  auto_title: true,
  max_tool_output: 32768,
  aborted_strategy: "keep",
  view_mode: "detailed" as ViewMode,
  bell_on_idle: true,
};

export function preferencesOf(
  rows: readonly SettingCell[],
  warn?: (line: string) => void,
): Preferences {
  const at = new Map((Array.isArray(rows) ? rows : []).map((row) => [row.key, row] as const));
  const cellOf = (key: string): { readonly value?: unknown } => {
    const row = at.get(key);
    if (row === undefined) {
      warn?.(t("settings.fieldMissing", { key }));
      return {};
    }
    if (row.value !== undefined) return { value: row.value };
    if (row.default !== undefined) return { value: row.default };
    warn?.(t("settings.fieldMissing", { key }));
    return {};
  };
  const fellBack = (key: string, value: unknown, wanted: string): void =>
    void warn?.(wrong(key, wanted, value).message);
  const readCell = <T>(
    key: string,
    fallback: T,
    accepts: (value: unknown) => value is T,
    wanted: string,
  ): T => {
    const value = cellOf(key).value;
    if (value === undefined) return fallback;
    if (!accepts(value)) {
      fellBack(key, value, wanted);
      return fallback;
    }
    return value;
  };
  const text = (key: string, fallback: string): string =>
    readCell(key, fallback, (value): value is string => typeof value === "string", "a string");
  const viewModeOf = (): ViewMode => {
    const value = cellOf("view_mode").value;
    if (value === undefined) return FALLBACK.view_mode;
    const parsed = parseViewMode(value);
    if (parsed === null) {
      void warn?.(t("settings.badViewMode", { value: String(value) }));
      return FALLBACK.view_mode;
    }
    return parsed;
  };
  const idOf = (key: string): string | null => {
    const value = readCell<string | null>(
      key,
      null,
      (one): one is string | null => one === null || typeof one === "string",
      "an id or null",
    );
    return value === "" ? null : value;
  };
  const boolOf = (key: string, fallback: boolean): boolean =>
    readCell(
      key,
      fallback,
      (value): value is boolean => typeof value === "boolean",
      "true or false",
    );
  const numberOr = (key: string, fallback: number): number =>
    readCell(
      key,
      fallback,
      (value): value is number => typeof value === "number" && Number.isFinite(value),
      "a number",
    );
  return {
    language: text("language", getLocale()),
    auto_title: boolOf("auto_title", FALLBACK.auto_title),
    max_tool_output: numberOr("max_tool_output", FALLBACK.max_tool_output),
    aborted_strategy: text("aborted_strategy", FALLBACK.aborted_strategy),
    default_agent: idOf("default_agent"),
    default_model: idOf("default_model"),
    default_image_model: idOf("default_image_model"),
    default_migration_model: idOf("default_migration_model"),
    naming_model: idOf("naming_model"),
    view_mode: viewModeOf(),
    bell_on_idle: boolOf("bell_on_idle", FALLBACK.bell_on_idle),
  };
}

export async function readViewMode(
  client: Pick<ConfigClient, "settings">,
  warn: (line: string) => void,
): Promise<ViewMode> {
  try {
    const { settings } = await client.settings.get.query();
    const row = settings.find((one) => one.key === "view_mode");
    if (row === undefined) throw new Error(t("settings.fieldMissing", { key: "view_mode" }));
    const value = row.value;
    const parsed = parseViewMode(value);
    if (parsed !== null) return parsed;
    throw new Error(t("settings.badViewMode", { value: String(value) }));
  } catch (error) {
    warn(`无法读取宿主的显示模式设置：${failureLogText(error)}（将按详细模式启动）`);
    return "detailed";
  }
}

function parseViewMode(value: unknown): ViewMode | null {
  return value === "detailed" || value === "brief" ? value : null;
}

function wrong(key: string, wanted: string, value: unknown): TypeError {
  return new TypeError(`setting "${key}" came back as ${typeof value}; expected: ${wanted}`);
}
