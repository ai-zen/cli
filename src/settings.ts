import type { SettingRow } from "@ai-zen/agents-sdk";

import { parseConfigDocument, type AppConfig, type Preferences, type ViewMode } from "./config.js";
import { failureLogText } from "./failure.js";

export interface ConfigApi {
  "models.endpoints.list": { query(): Promise<{ endpoints: readonly unknown[] }> };
  "models.text.list": { query(): Promise<{ models: readonly unknown[] }> };
  "models.image.list": { query(): Promise<{ imageModels: readonly unknown[] }> };
  "settings.get": { query(): Promise<{ settings: readonly SettingRow[] }> };
}

export async function readConfig(api: ConfigApi): Promise<AppConfig> {
  const [endpoints, models, imageModels, { settings }] = await Promise.all([
    api["models.endpoints.list"].query(),
    api["models.text.list"].query(),
    api["models.image.list"].query(),
    api["settings.get"].query(),
  ]);
  return {
    ...parseConfigDocument({
      endpoints: endpoints.endpoints,
      models: models.models,
      imageModels: imageModels.imageModels,
    }),
    ...preferencesOf(settings),
  };
}

export function preferencesOf(rows: readonly SettingRow[]): Preferences {
  const at = new Map(rows.map((row) => [row.key, row] as const));
  const rowOf = (key: string): SettingRow => {
    const row = at.get(key);
    if (row === undefined) {
      throw new Error(`宿主返回的设置中没有字段「${key}」：该字段可能未登记，或当前版本不支持`);
    }
    return row;
  };
  const text = (key: string): string => {
    const value = rowOf(key).value;
    if (typeof value !== "string") throw wrong(key, "字符串", value);
    return value;
  };
  const viewModeOf = (): ViewMode => {
    const row = at.get("viewMode");
    if (row === undefined) return "detailed";
    const value = row.value;
    if (value !== "detailed" && value !== "brief") {
      throw new TypeError(`设置「viewMode」返回的值是「${String(value)}」，应为 detailed 或 brief`);
    }
    return value;
  };
  const idOf = (key: string): string | null => {
    const value = rowOf(key).value;
    if (value === null) return null;
    if (typeof value !== "string") throw wrong(key, "id 或 null", value);
    return value === "" ? null : value;
  };
  return {
    language: text("language"),
    autoTitle: bool(rowOf("autoTitle").value, "autoTitle"),
    maxToolOutput: numberOf(rowOf("maxToolOutput").value),
    abortedMessageStrategy: text("abortedMessageStrategy"),
    abortedToolRoundStrategy: text("abortedToolRoundStrategy"),
    defaultAgent: idOf("defaultAgent"),
    defaultModel: idOf("defaultModel"),
    defaultImageModel: idOf("defaultImageModel"),
    defaultMigrationModel: idOf("defaultMigrationModel"),
    namingModel: idOf("namingModel"),
    viewMode: viewModeOf(),
  };
}

export async function readViewMode(
  api: Pick<ConfigApi, "settings.get">,
  warn: (line: string) => void,
): Promise<ViewMode> {
  try {
    const { settings } = await api["settings.get"].query();
    const row = settings.find((one) => one.key === "viewMode");
    if (row === undefined) return "detailed";
    const value = row.value;
    if (value === "detailed" || value === "brief") return value;
    throw new Error(`设置「viewMode」的值不是 detailed 或 brief（实际为 ${String(value)}）`);
  } catch (error) {
    warn(`无法读取宿主的显示模式设置：${failureLogText(error)}（将按详细模式启动）`);
    return "detailed";
  }
}

function bool(value: unknown, key: string): boolean {
  if (typeof value !== "boolean") throw wrong(key, "true 或 false", value);
  return value;
}

function numberOf(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw wrong("maxToolOutput", "数字", value);
  return value;
}

function wrong(key: string, wanted: string, value: unknown): TypeError {
  return new TypeError(`设置「${key}」的返回类型为 ${typeof value}，期望：${wanted}`);
}
