import { writeFile } from "node:fs/promises";

import type { SettingRowWithLayer, SettingType } from "@ai-zen/agents-sdk";

function rowOf(
  key: string,
  type: SettingType,
  value: unknown,
  extra: {
    title?: string;
    label?: string;
    values?: readonly string[];
    choices?: SettingRowWithLayer["choices"];
    default?: unknown;
    layer?: SettingRowWithLayer["layer"];
  } = {},
): SettingRowWithLayer {
  return {
    key,
    type,
    ...(extra.values === undefined ? {} : { values: [...extra.values] }),
    ...(extra.choices === undefined ? {} : { choices: extra.choices }),
    default: extra.default === undefined ? value : extra.default,
    ...(extra.title === undefined ? {} : { title: extra.title }),
    label: extra.label ?? key,
    value,
    layer: extra.layer ?? "default",
  };
}

export function settingRows(overrides: Record<string, unknown> = {}): SettingRowWithLayer[] {
  const value = (key: string, fallback: unknown): unknown =>
    key in overrides ? overrides[key] : fallback;
  return [
    rowOf("language", "string", value("language", "en"), {
      title: "语言",
      label: "宿主输出内容使用的语言",
      values: ["en", "zh"],
    }),
    rowOf("auto_title", "boolean", value("auto_title", true), {
      title: "自动命名",
      label: "新会话首次回复后是否自动生成会话名称",
    }),
    rowOf("max_tool_output", "number", value("max_tool_output", 32768), {
      title: "工具输出上限",
      label: "单次工具调用输出提供给模型的最大字符数",
    }),
    rowOf("aborted_strategy", "string", value("aborted_strategy", "keep"), {
      title: "中断的回合",
      label:
        "被中断的回合是保留进下一轮请求（缺的工具结果补一条中断结果，正文写理由），还是整块丢掉",
      values: ["keep", "drop"],
    }),
    rowOf("default_agent", "string", value("default_agent", "default"), {
      title: "默认助手定义",
      label: "未指定助手时使用的助手定义",
      choices: "agents",
    }),
    rowOf("default_model", "string", value("default_model", null), {
      title: "默认模型",
      label: "会话与助手定义均未指定时使用的模型",
      choices: "models",
    }),
    rowOf("default_image_model", "string", value("default_image_model", null), {
      title: "默认图片模型",
      label: "未指定图片模型时使用的图片模型",
      choices: "image_models",
    }),
    rowOf("default_migration_model", "string", value("default_migration_model", null), {
      title: "迁移模型",
      label: "迁移使用的模型",
      choices: "models",
    }),
    rowOf("naming_model", "string", value("naming_model", null), {
      title: "命名模型",
      label: "新会话命名使用的模型",
      choices: "models",
    }),
    rowOf("view_mode", "string", value("view_mode", "detailed"), {
      title: "显示级别",
      label: "终端回复的显示级别（详细 / 简洁）",
      values: ["detailed", "brief"],
    }),
    rowOf("bell_on_idle", "boolean", value("bell_on_idle", true), {
      title: "空闲响铃",
      label: "一轮结束或需要作答时，若已经十秒没有按键就在终端响铃",
    }),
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
