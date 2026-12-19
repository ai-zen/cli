/**
 * 偏好那一半的读：`settings.get` 交回的那张登记表折成 {@link Preferences} 十一格。
 *
 * 为什么折一次、不各处自己读那张表：`settings.get` 交回的是「登记 + 每一格现在的值」（键 / 类型 / 取值集合 /
 * 默认 / 一句人话 / 现在的值），客户端要的是十一格具名的偏好。折法抄两遍的话，某一格改名或换类型时
 * 只有一处认新形状，另一处就是旧值。命令层、配置向导、界面三个读点都走这里。
 *
 * **取的是那一行的 `value`（覆盖后的值），不是 `default`**：缺省只在宿主那一处补（`prd/14-settings.md`
 * 的「默认值跟着产品发」），客户端再补一次就是第二份判据 —— 两份不一致时用户读到的是这个数、实际跑的
 * 是那个数。所以这一侧不写「这一格可能没有，读不到就兜一个默认」，也不要 `?? 默认`。
 *
 * 十一格里缺了哪一格、或者某一格的值不是它该有的那种（布尔回来一个字符串），都当场抛并点名是哪一格：
 * 那是「这台宿主的表与这一版客户端对不上」的装配事实，不是一次以后会自己好的失败；照 `unknown` 收下去
 * 的话，下游每一处读法都得各自再判一次，而总有一处判成「取默认」。
 *
 * 写不在这一份里：`settings.set` 只有一处调用形状（`{ key, value }`，`value` 给 `null` 就是恢复默认 ——
 * 那一格从文件里删掉、回落到产品发的默认），调用点各自按自己的调用口发那一条，不入这一层转手。
 */
import type { SettingRow } from "@ai-zen/agents-sdk";

import { parseConfigDocument, type AppConfig, type Preferences, type ViewMode } from "./config.js";
import { failureLogText } from "./failure.js";

/**
 * 读那一份配置要的四条过程：三份清单各问自己的那一条（`models.endpoints.list` / `models.text.list` /
 * `models.image.list`），偏好在 `settings.get`。
 *
 * 写成结构类型而不是拿整张 `HostHandles["api"]`：命令层、配置向导、界面三处各有一份自己的调用口
 * 类型（都是同一张表派生出来的），这一层只要那四条动作 —— 把整张表当入参就是把这一处与全表绑在一起。
 */
export interface ConfigApi {
  "models.endpoints.list": { query(): Promise<{ endpoints: readonly unknown[] }> };
  "models.text.list": { query(): Promise<{ models: readonly unknown[] }> };
  "models.image.list": { query(): Promise<{ imageModels: readonly unknown[] }> };
  "settings.get": { query(): Promise<{ settings: readonly SettingRow[] }> };
}

/**
 * 把四份拼成一份 {@link AppConfig}：三份清单各问那一条、偏好问 `settings.get`，**四条并发**。
 *
 * 为什么四条而不是从前那一条 `config.get`：那一份是「三份实体 + 偏好」混着的文档（`config.json` 一份装下
 * 全部），新生形状把它们分开了（`TRD.md` §18.6）—— 每条过程各交自己那一份，没有一条「一下子交回整份」。
 * 这三条与 `settings.get` 之外没有别的读法（只读偏好、只读清单各自的调用点都直接问那一条，不绕这里）。
 *
 * 这里会出什么错：分成四次串行问的话，四次之间可能夹进另一处的写入，界面于是拿到的是自相矛盾的四份
 * —— 同一次拼一份配置，四条并发。
 */
export async function readConfig(api: ConfigApi): Promise<AppConfig> {
  const [endpoints, models, imageModels, { settings }] = await Promise.all([
    api["models.endpoints.list"].query(),
    api["models.text.list"].query(),
    api["models.image.list"].query(),
    api["settings.get"].query(),
  ]);
  // 三条各交自己那一份（`{ endpoints }` / `{ models }` / `{ imageModels }`），`parseConfigDocument`
  // 收的是那三份**摊平之后**的一份文档：拆包只在这一处（别处没人这么拼）
  return {
    ...parseConfigDocument({
      endpoints: endpoints.endpoints,
      models: models.models,
      imageModels: imageModels.imageModels,
    }),
    ...preferencesOf(settings),
  };
}

/**
 * `settings.get` 那张表 → 十一格偏好。
 *
 * `rows` 的形状就是 `settings.get` 的出参（`{ settings: SettingRow[] }` 那一条），调用方把它交进来。
 */
export function preferencesOf(rows: readonly SettingRow[]): Preferences {
  const at = new Map(rows.map((row) => [row.key, row] as const));
  const rowOf = (key: string): SettingRow => {
    const row = at.get(key);
    if (row === undefined) {
      throw new Error(`宿主交回的设置表里没有「${key}」这一格：它要么没人登记，要么这一版不认它`);
    }
    return row;
  };
  const text = (key: string): string => {
    const value = rowOf(key).value;
    if (typeof value !== "string") throw wrong(key, "一句话", value);
    return value;
  };
  /**
   * `viewMode` 是 2026-12-19 追加的第 11 格：**旧宿主（还没登记这一格的构建）交回的表里没有这一行**
   * —— 那是正常的滚动升级次序（客户端先更新、宿主进程还是旧的那一版），按出厂默认 `detailed` 读、
   * 不抛：为一个显示档位把整个启动打死，换来的是「新客户端连不上没重启的宿主」。
   *
   * 有这一格而值不是 detailed / brief 才是「这一版不认它」，仍点名抛。
   */
  const viewModeOf = (): ViewMode => {
    const row = at.get("viewMode");
    if (row === undefined) return "detailed";
    const value = row.value;
    if (value !== "detailed" && value !== "brief") {
      throw new TypeError(`设置「viewMode」回来的是「${String(value)}」，它该是 detailed 或 brief`);
    }
    return value;
  };
  /**
   * 那五格默认项的「没指」是 `null`（要指的那台得先有密钥、有模型）—— 它是一个正常状态，不是缺格。
   * 空串也按没指读：宿主那一侧同一句判据（`Settings.ts` 的 `idOf`），这一侧照它读。
   */
  const idOf = (key: string): string | null => {
    const value = rowOf(key).value;
    if (value === null) return null;
    if (typeof value !== "string") throw wrong(key, "一条 id 或 null", value);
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

/**
 * 启动时读一眼宿主上的显示档位（`viewMode`）。
 *
 * 旧宿主没这一格（正常滚动升级次序）→ 按出厂默认 `detailed` 开屏、不记话；请求失败 / 值不合
 * → 记一句并落回 `detailed` —— 不拦着启动，与 `syncLocaleToHost` 那一趟的容错同一个口径：
 * 宿主那一侧保持它自己的样子，界面照缺省开屏。
 */
export async function readViewMode(
  api: Pick<ConfigApi, "settings.get">,
  warn: (line: string) => void,
): Promise<ViewMode> {
  try {
    const { settings } = await api["settings.get"].query();
    const row = settings.find((one) => one.key === "viewMode");
    // 旧宿主没这一格：按出厂默认开屏，不记话（`preferencesOf` 同一个口径）
    if (row === undefined) return "detailed";
    const value = row.value;
    if (value === "detailed" || value === "brief") return value;
    throw new Error(`设置「viewMode」的值不是 detailed / brief（读到 ${String(value)}）`);
  } catch (error) {
    warn(`读不到宿主的显示模式设置：${failureLogText(error)}（按详细模式开屏）`);
    return "detailed";
  }
}

function bool(value: unknown, key: string): boolean {
  if (typeof value !== "boolean") throw wrong(key, "true 或 false", value);
  return value;
}

function numberOf(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw wrong("maxToolOutput", "一个数", value);
  return value;
}

/** 「某一格的值不是它该有的那种」那一句：点名是哪一格、它该是什么、回来的是哪一种 */
function wrong(key: string, wanted: string, value: unknown): TypeError {
  return new TypeError(`设置「${key}」回来的是 ${typeof value}，它该是${wanted}`);
}
