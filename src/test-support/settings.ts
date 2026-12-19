/**
 * 用例台面那一份**设置的表**：`settings.get` / `settings.set` 交回的那张登记表（`SettingRow`）。
 *
 * 为什么要有它：偏好从「一份混着实体与偏好的配置文档」里搬走了（`TRD.md` §18.6），`settings.get`
 * 交回的不再是文档、而是一张登记表（键 / 类型 / 取值集合 / 默认 / 一句人话 / 现在的值）。用例的假宿主
 * 要按那个形状回答，才知道「客户端读出来的是不是它该读的那十一格」。
 *
 * **不模拟宿主那一侧的校验**：一张表交回什么就是什么（写一格然后回一张新的表，或者交一份别的形状的
 * 表来演「宿主没登记那一格」「那一格的值不是它该有的那种」）。那些判据在宿主那一侧，这里替它判一遍
 * 等于把同一件事实现两次，而用例也再也造不出「宿主答了不该答的东西」那一路。
 */
import { writeFile } from "node:fs/promises";

import type { SettingRowWithLayer, SettingType } from "@ai-zen/agents-sdk";

/** 一格登记表里的行：`values` 只在有取值集合时给（与 `settings.get` 的出参同一形状） */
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

/**
 * 十一格默认那一份表（`preferencesOf` 读的就是它）：值都在「出厂那一档」上 —— 英文、自动起名开、
 * 工具输出上限 32768、两条中断策略 `keep` / `fill`、默认助手 `default`、其余四个默认项没指、
 * 显示档位 `detailed`。
 *
 * 装一出厂的宿主回的就是这一份；用例要演「用户改过哪几格」就在它上面换那几格（`overrides`）。
 */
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

/**
 * 把一次 `settings.set` 的 `{ key, value }` 落到一张表上：`null` 就是**恢复默认**（那一行回到它的
 * `default`，与宿主「从文件里删掉那一格」同一个读数），别的值写进那一行的 `value`。
 *
 * 那张表里没有这个键时原样不动（与宿主那一侧「没登记过的那把键当场抛」不同 —— 那是宿主的事；
 * 用例要演「宿主拒了」就让 `reply` 直接抛，不在这里造一个宽松的模拟）。
 */
export function appliedRows(
  rows: readonly SettingRowWithLayer[],
  key: string,
  value: unknown,
): SettingRowWithLayer[] {
  return rows.map((row) =>
    row.key === key ? { ...row, value: value === null ? row.default : value } : row,
  );
}

/**
 * 一摊**真宿主**的偏好那一份：把用例要的那几格写进 `<数据根>/v2/settings.json`。
 *
 * 为什么要有它：偏好搬出 `config.json` 之后，`defaultModel` / `defaultAgent` / `autoTitle` 那一类
 * 写在 `config.json` 里的台面宿主**读不到**了（`app.settings` 只从 `settings.json` 读，没写就是
 * 登记里的默认）—— 于是「建会话要解析出一台模型」当场落空（`这一段解析不出模型`）。
 *
 * 只写用例点出来的那几格（`settings.json` 本来就只写用户改过的值）；父目录由调用方建好（那一段
 * 与 `config.json` 同一个目录，台面里已经有 `mkdir` 了）。
 */
export async function writeSettingsFile(
  file: string,
  preferences: Record<string, unknown>,
): Promise<void> {
  await writeFile(file, `${JSON.stringify(preferences, null, 2)}\n`, "utf-8");
}
