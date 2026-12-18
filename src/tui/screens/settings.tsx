/**
 * 设置那一屏：**行从 `settings.get` 那张登记表长出来**（`TRD.md` §18.4 与 `prd/14-settings.md` 的
 * 「一行设置长什么样」）。这一份文件里**不出现任何一个设置的键名** —— 它只认每一行的那四处：
 *
 * - `type` 决定画成什么：`boolean` → 开 / 关；`number` → 一个数；`string` → 一列里挑一个（有 `values`）
 *   或一段文本（没有 `values`）；
 * - `values` 就是那一列；
 * - `range` 是数字那一类的界（**交给宿主判**，这一屏只判「输入框里那一串是不是个数」）；
 * - `label` 是旁边那句人话，`default` 是「恢复默认」要回去的那一档。
 *
 * **加一格设置不该改客户端一行**：宿主那一侧多登记一行，这一屏自己就多一行。所以这里既没有格名，
 * 也没有按格名分的 case —— 有那一处，这条判据就白立了。
 *
 * 写下去之后照旧规则重读：`settings.set` 交回**整份**，屏上用的就是它（不自己把一格叠到旧表上 ——
 * 叠法一旦漏掉一格，屏上就安静地留着旧值）。
 *
 * 「恢复默认」送 `null`（那一格从用户的文件里**删掉**、回落到产品发的那一份），不是往文件里写一个
 * 默认值 —— 两件事在界面上长得一样，差别在用户手上那一份文件里。
 *
 * 没有 `values` 的那几行（指着某个实体的那几格）今天只能打字（`type: "string"` 无 `values`）：候选
 * 从哪儿来这件事线上没给（见那一笔的回报），所以这里不编一份候选出来 —— 写错了由宿主那一侧按引用
 * 校验拒，句子点名缺的是哪一个。
 *
 * 这里会出什么错：把 `range` 在客户端再判一遍（那是宿主按登记校验的事 —— 两份判据会出现「客户端
 * 说行、宿主说不行」，而用户不知道该信哪一种说法）。
 */
import { useState } from "react";
import { Box, Text, useCursor, useInput } from "ink";
import type { SettingRowWithLayer } from "@ai-zen/agents-sdk";

import { theme } from "../theme.js";
import { KeyHints, SelectList, type SelectItem } from "../components.js";
import { usableFrameRows } from "../text.js";
import { Header, Row, WizardFrame, textRows } from "../config-wizard/frame.js";
import { PromptScreen } from "../config-wizard/prompt.js";
import { t } from "../../i18n/index.js";

declare type SettingChoices = NonNullable<SettingRowWithLayer["choices"]>;

export interface SettingsScreenProps {
  columns: number;
  rows: number;
  /** `settings.get` 交回的那张表；改完之后换成 `settings.set` 交回的那张 */
  settings: readonly SettingRowWithLayer[];
  /**
   * 「这一格的候选从哪一张清单来」→ 这一台宿主上此刻真有的那几样（名字 + id）。
   *
   * 那一格（`SettingRowWithLayer.choices`）说的是**哪一张**（`agents` / `models` / `imageModels`），候选是这个
   * 数据的当下快照 —— 由外面交给这一屏（这一屏自己不问过程，也不认识那三张表里的任何一张）。
   *
   * 这一层**照 `choices` 那个值查表**，不照键名：加一格带候选的设置时，只要宿主那一侧说它用哪张清单，
   * 这一屏自己就画成一列。
   */
  choiceLists?: Partial<Record<SettingChoices, readonly SelectItem<string>[]>>;
  /** 写一格：`value` 给 `null` 就是恢复默认 */
  onSet: (key: string, value: unknown) => Promise<string | null>;
  onBack: () => void;
  /** 外面要上屏的一句（例如那张表没读成）；没有就不说 */
  notice?: string | null;
}

/**
 * 这一行在界面上是哪一种控件。**只看线上给的那三格**（`type` / `values` / `choices`）：那是「一个格名
 * 都不写」的全部内容 —— 认键名就是把这一屏变回手写的那一套。
 *
 * `choices` 与 `values` 是同一档控件的两种候选来路（一个是静态那一列、一个是指向一张清单）：两者都
 * 画成「一列里挑一个」，差的只是候选项从哪儿来。
 */
type Control = "switch" | "choice" | "number" | "text";

function controlOf(row: SettingRowWithLayer): Control {
  if (row.type === "boolean") return "switch";
  if (row.values !== undefined && row.values.length > 0) return "choice";
  if (row.choices !== undefined) return "choice";
  if (row.type === "number") return "number";
  return "text";
}

/** 一行此刻的值怎么印在那行右边 */
function shownValue(row: SettingRowWithLayer): string {
  const value = row.value;
  if (value === null || value === undefined || value === "") return t("settings.unset");
  if (typeof value === "boolean") return value ? t("settings.on") : t("settings.off");
  return String(value);
}

/** 一个候选怎么印：开关那两格按开关念，别的照原样（它们是机器档名或实体 id，翻不成人话） */
function optionLabel(row: SettingRowWithLayer, value: string): string {
  if (row.type === "boolean") return value === "true" ? t("settings.on") : t("settings.off");
  return value === "" ? t("settings.unset") : value;
}

/**
 * 这一格右边除了值还要不要挂那一句：**只有项目那一份压着这一格才说**（`layer === "workspace"`）。
 *
 * `user` 与 `default` 是常态，每行都挂标签只是噪声；`workspace` 不一样 —— 这时在设置屏上改一格写的是
 * 用户那一份，生效的仍是项目那一份，不说用户会以为改了没用。
 */
function layerNote(row: SettingRowWithLayer): string | null {
  return row.layer === "workspace" ? t("settings.fromWorkspace") : null;
}

/** 一行右侧那一串：此刻的值，`workspace` 的行再跟一句它来自项目那一份 */
function rowNote(row: SettingRowWithLayer): string {
  const note = layerNote(row);
  return note === null ? shownValue(row) : `${shownValue(row)} · ${note}`;
}

/** 数字那一行的界：`range` 给了才说（没给就不编一个数出来） */
function rangeText(row: SettingRowWithLayer): string | null {
  const min = row.range?.min;
  const max = row.range?.max;
  if (min !== undefined && max !== undefined) return t("settings.range.both", { min, max });
  if (min !== undefined) return t("settings.range.min", { min });
  if (max !== undefined) return t("settings.range.max", { max });
  return null;
}

/**
 * 输入框里那一串 → 交给 `settings.set` 的那个值；`undefined` = 这一串不是这一格收的那种值。
 *
 * **只判「是不是一个数」**：值域（`range`）不判 —— 那一条界按登记在宿主那一侧（`settings.set` 会拒），
 * 这一层再判一遍就是第二份判据。空串一律当「清掉这一格」（`null` = 恢复默认）。
 *
 * 布尔那一档不经过这里（它是列表里一下就是另一档），所以只会来 `number` 与 `string` 两种。
 */
function parseInput(row: SettingRowWithLayer, raw: string): unknown {
  const text = raw.trim();
  if (text === "") return null;
  if (row.type !== "number") return text;
  const n = Number(text);
  return Number.isFinite(n) ? n : undefined;
}

export function SettingsScreen(props: SettingsScreenProps) {
  const { columns, rows, settings, choiceLists, onSet, onBack, notice } = props;

  /** 这一屏此刻在哪一步：看表 / 一列里挑一个 / 填一个数或一段字 */
  const [step, setStep] = useState<
    | { kind: "list" }
    | { kind: "pick"; row: SettingRowWithLayer }
    | { kind: "type"; row: SettingRowWithLayer }
  >({ kind: "list" });
  /** 写成功之后那一句（与外面给的 `notice` 分开放：那一句说读，这一句说写） */
  const [said, setSaid] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  /** 写一格：写成回表并说一句；失败把宿主那句原话留在屏上（不换屏） */
  const write = async (row: SettingRowWithLayer, value: unknown): Promise<void> => {
    setFailure(null);
    const failed = await onSet(row.key, value);
    if (failed !== null) {
      setFailure(failed);
      return;
    }
    setSaid(t("settings.updated", { label: row.label, value: shownValue({ ...row, value }) }));
    setStep({ kind: "list" });
  };

  if (step.kind === "pick") {
    const row = step.row;
    return (
      <SettingsList
        columns={columns}
        rows={rows}
        title={row.label}
        warning={failure}
        items={[
          ...candidatesOf(row, choiceLists),
          // 末尾那一项是「恢复默认」：送 null（把那一格从用户文件里删掉），不是写一个默认值
          { label: t("settings.reset"), value: RESET },
        ]}
        onPick={(value) => {
          void write(row, value === RESET ? null : value);
        }}
        onCancel={() => {
          setFailure(null);
          setStep({ kind: "list" });
        }}
      />
    );
  }

  if (step.kind === "type") {
    const row = step.row;
    const range = rangeText(row);
    return (
      <PromptScreen
        key={row.key}
        columns={columns}
        rows={rows}
        title={row.label}
        details={range === null ? undefined : [range]}
        initialValue={row.value === null || row.value === undefined ? "" : String(row.value)}
        error={failure}
        hints={[
          ["Enter", t("ui.save")],
          ["Esc", t("ui.back")],
        ]}
        onSubmit={(raw) => {
          const parsed = parseInput(row, raw);
          if (parsed === undefined) {
            setFailure(t("settings.notANumber"));
            return;
          }
          void write(row, parsed);
        }}
        onCancel={() => {
          setFailure(null);
          setStep({ kind: "list" });
        }}
      />
    );
  }

  return (
    <SettingsList
      columns={columns}
      rows={rows}
      title={t("settings.title")}
      notice={notice}
      said={said}
      warning={failure}
      items={settings.map((row) => ({
        label: row.label,
        value: row.key,
        hint: rowNote(row),
      }))}
      onPick={(key) => {
        const row = settings.find((one) => one.key === key);
        if (row === undefined) return;
        setFailure(null);
        setSaid(null);
        const control = controlOf(row);
        // 开关：一下就是另一档（进一层屏再按一次只是多一次按键）
        if (control === "switch") {
          void write(row, row.value !== true);
          return;
        }
        setStep(control === "choice" ? { kind: "pick", row } : { kind: "type", row });
      }}
      onCancel={onBack}
    />
  );
}

/**
 * 这一行那一列里能挑的全部候选 —— 两种来路各一条：
 * - `values`：登记里那一列静态选项（语言、两条策略、刷新的时机）—— 逐项照原样印（加一个空串那一档
 *   的说法，它是「没指」）；
 * - `choices`：指向一张清单（默认项那五格）—— 候选项是这一台宿主上此刻真有的那几样，`label` 用
 *   那一行的名字（没有名字就用 id），`value` 是它的 id。
 */
function candidatesOf(
  row: SettingRowWithLayer,
  choiceLists: Partial<Record<SettingChoices, readonly SelectItem<string>[]>> | undefined,
): readonly SelectItem<string>[] {
  if (row.values !== undefined && row.values.length > 0) {
    return row.values.map((value) => ({ label: optionLabel(row, value), value }));
  }
  if (row.choices === undefined) return [];
  return choiceLists?.[row.choices] ?? [];
}

/** 「恢复默认」那一项在列表里的哨兵值（不是任何一格的值：一格的值只有字面量 / 数 / 开关） */
const RESET = "\u0000settings-reset";

/**
 * 一屏「一列里挑一个」：看表与挑一个共用这一份（同一个标题、同一组提示键、同一条「Esc 退回去」）——
 * 两处各画一份的话，「挑的那一层怎么退」会在两处各说各话。
 */
function SettingsList(props: {
  columns: number;
  rows: number;
  title: string;
  items: SelectItem<string>[];
  notice?: string | null;
  said?: string | null;
  warning?: string | null;
  onPick: (value: string) => void;
  onCancel: () => void;
}) {
  const { columns, rows, title, items, notice, said, warning, onPick, onCancel } = props;
  const { setCursorPosition } = useCursor();
  setCursorPosition(undefined);
  useInput((char, key) => {
    if (key.escape || (key.ctrl && char === "c")) onCancel();
  });

  const headerRows: Row[] = [
    ...textRows(title, columns, theme.highlight, true),
    ...(notice ? textRows(notice, columns, theme.dim) : []),
    ...(said ? textRows(`✔ ${said}`, columns, theme.ok) : []),
    ...(warning ? textRows(`✖ ${warning}`, columns, theme.error) : []),
  ];
  const maxItems = Math.max(1, usableFrameRows(rows) - (headerRows.length + 3));
  const contentLines = headerRows.length + 1 + Math.max(Math.min(items.length, maxItems), 1) + 1;

  return (
    <WizardFrame columns={columns} rows={rows} contentLines={contentLines}>
      <Header rows={headerRows} />
      <Box marginTop={1} flexDirection="column">
        {items.length > 0 ? (
          <SelectList
            key={title}
            items={items}
            onSelect={onPick}
            columns={columns}
            maxRows={maxItems}
          />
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
