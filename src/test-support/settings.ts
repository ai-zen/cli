import { writeFile } from "node:fs/promises";

import type { SettingRowWithLayer, SettingType } from "@ai-zen/agents-sdk";

function rowOf(
  key: string,
  type: SettingType,
  value: unknown,
  extra: {
    values?: readonly string[];
    default?: unknown;
    label?: string;
    layer?: SettingRowWithLayer["layer"];
  } = {},
): SettingRowWithLayer {
  return {
    key,
    type,
    ...(extra.values === undefined ? {} : { values: [...extra.values] }),
    default: extra.default === undefined ? value : extra.default,
    label: extra.label ?? key,
    value,
    layer: extra.layer ?? "default",
  };
}

export function settingRows(overrides: Record<string, unknown> = {}): SettingRowWithLayer[] {
  const value = (key: string, fallback: unknown): unknown =>
    key in overrides ? overrides[key] : fallback;
  return [
    rowOf("language", "string", value("language", "en"), { values: ["en", "zh"] }),
    rowOf("autoTitle", "boolean", value("autoTitle", true)),
    rowOf("maxToolOutput", "number", value("maxToolOutput", 32768)),
    rowOf("abortedMessageStrategy", "string", value("abortedMessageStrategy", "keep"), {
      values: ["keep", "drop"],
    }),
    rowOf("abortedToolRoundStrategy", "string", value("abortedToolRoundStrategy", "fill"), {
      values: ["fill", "drop"],
    }),
    rowOf("defaultAgent", "string", value("defaultAgent", "default")),
    rowOf("defaultModel", "string", value("defaultModel", null)),
    rowOf("defaultImageModel", "string", value("defaultImageModel", null)),
    rowOf("defaultMigrationModel", "string", value("defaultMigrationModel", null)),
    rowOf("namingModel", "string", value("namingModel", null)),
    rowOf("viewMode", "string", value("viewMode", "detailed"), { values: ["detailed", "brief"] }),
  ];
}

export function appliedRows(
  rows: readonly SettingRowWithLayer[],
  key: string,
  value: unknown,
): SettingRowWithLayer[] {
  return rows.map((row) =>
    row.key === key ? { ...row, value: value === null ? row.default : value } : row,
  );
}

export async function writeSettingsFile(
  file: string,
  preferences: Record<string, unknown>,
): Promise<void> {
  await writeFile(file, `${JSON.stringify(preferences, null, 2)}\n`, "utf-8");
}
