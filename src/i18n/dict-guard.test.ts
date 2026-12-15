/**
 * 词典守卫 —— 两条机械检查，替代「靠人眼睛核对」。
 *
 * CLI 的词典是 `Record<string, string>`（没有 `MessageKey` 那种编译期枚举），`t()` 在缺词条时
 * 把 key 本身当文案返回。这个设计是刻意的（远端拼错时能一眼看出漏了哪条），代价是两类错误
 * 编译期发现不了：
 *
 *   1. `t("cmd.xyz.desc")` 打错一个字 → 用户屏幕上直接出现 `cmd.xyz.desc`；
 *   2. 词典里多写了一条没人取得到的词条（`effort.custom` 就是这样：`custom` 不在档位
 *      白名单里，那条「自定义」永远不会上屏，而读词典的人以为它在用）。
 *
 * 这两条都能被机械检查出来，所以放在这里：改动词典或加一处 `t()` 时，红的是用例，不是用户。
 */

import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { en } from "./en.js";
import { en as enWizard } from "./en-wizard.js";
import { KNOWN_EFFORT_LEVELS } from "../reasoning-effort.js";

/** 合并后的英文词典（英文是兜底语言，键集合与中文一一对应，另有 `index.test.ts` 钉住） */
const DICT: Record<string, string> = { ...en, ...enWizard };

/** 源码根（`src/`） */
const SRC_ROOT = fileURLToPath(new URL("../", import.meta.url));

/**
 * `effort.*` 里不是档位名的那几条。
 *
 * `effort.<档位名>` 是动态键（`effortLabel()` 里拼出来的），取值域就是
 * {@link KNOWN_EFFORT_LEVELS}；其余几条是按语义取用的固定键。
 */
const NON_LEVEL_EFFORT_KEYS = new Set([
  "effort.default",
  "effort.custom",
  "effort.unsupported",
  "effort.followDefault",
  "effort.quoted",
  "effort.summary",
  "effort.summarySession",
]);

/**
 * 三族动态键及其取值域。
 *
 * 这些键在源码里以 `t(`xxx.${var}`)` 的形式拼出来，字面量搜不到 —— 所以这里把「取值域」
 * 声明出来，由下面的用例把它们排除在「字面引用」检查之外（它们自己的白名单仍有各自的用例）。
 */
const DYNAMIC_KEY_FAMILIES: Array<{ prefix: string; values: readonly string[] }> = [
  { prefix: "effort.", values: KNOWN_EFFORT_LEVELS },
  // 模型作用域三档（`handlers.ts` 的 `cmd.model.scope.${scope}`）
  { prefix: "cmd.model.scope.", values: ["session", "agent", "global"] },
];

/** 属于动态家族的那些键 */
const DYNAMIC_KEYS = new Set(
  DYNAMIC_KEY_FAMILIES.flatMap(({ prefix, values }) => values.map((value) => `${prefix}${value}`)),
);

/**
 * 递归收集 `src/` 下的生产码文件。
 *
 * 不收测试文件（`*.test.ts` / `*.test.tsx`）：用例的读者是改代码的人，它引一个键不等于这个键会上屏
 * —— 把用例算进来，「只被用例当夹具引用」的词条就永远报不出来，而这一条的文档注释承诺的正是把它报出来。
 */
async function sourceFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      // 词典自己（含这个文件）不参与：它们本来就在定义键
      if (entry.name === "i18n") continue;
      out.push(...(await sourceFiles(path)));
      continue;
    }
    if (!/\.tsx?$/.test(entry.name)) continue;
    if (/\.test\.tsx?$/.test(entry.name)) continue;
    out.push(path);
  }
  return out;
}

/**
 * 键名字符：一个键的取值域（词典里的键全由这些字符组成）。一个键在源码里出现时，它前后不能还是
 * 这些字符 —— 否则它只是另一条更长键名的一段（`ws.title` 之于 `cmd.ws.title`），那不是取用。
 *
 * 字母要按 Unicode 算：键即原文，`这条路上看不到这一段了` 本身就是一条键，只写 ASCII 会把
 * 它整条切成没有、于是报成「没人取」。
 */
const KEY_CHAR_RUN = /[\p{L}\p{N}_.]+/gu;

/** 这一个字符算不算键名字符（与上面的 `KEY_CHAR_RUN` 同一张字表） */
function isKeyChar(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}_.]/u.test(char);
}

/**
 * 键名字符的最长连续段。
 *
 * 这是边界判据的快路径：一次出现的前后都不是键名字符时，它自己就是一个最长的连续段，一趟就扫完
 * 所有词条。它只认得出**整条都是键名字符**的键 —— 键即原文那一条（TRD 附录 A.3）下这不够：原文里
 * 本来就有「」：（ ）与空格，切碎不等于没人取，剩下的那些由 `appearsAsWholeKey` 按边界判。
 */
function takenKeys(production: string): Set<string> {
  return new Set(production.match(KEY_CHAR_RUN) ?? []);
}

/**
 * 一条键在源码里是不是**作为一个完整的键**出现过：出现的那一处前后都不是键名字符。
 *
 * 只对 `takenKeys` 那一趟没认出来的键跑，条数少，逐条扫一遍不值钱。为什么不能只看连续段：键即原文
 * 的键里带标点与空格，它在源码里以字面量出现（`t("没有发现文件：{hostFile}")`）时会被切成好几段，那
 * 是「它不是一个连续段」，不是「没人取」。
 */
function appearsAsWholeKey(production: string, key: string): boolean {
  let from = 0;
  for (;;) {
    const at = production.indexOf(key, from);
    if (at === -1) return false;
    if (!isKeyChar(production[at - 1]) && !isKeyChar(production[at + key.length])) return true;
    from = at + 1;
  }
}

describe("词典守卫", () => {
  /**
   * 字面量键必须存在。
   *
   * 只扫字面量（`t("cmd.load.desc")`）：动态键（`effort.${level}`、`wiz.reload.${key}`、
   * `cmd.model.scope.${scope}`）各自的白名单由下面的用例与各自的单元用例钉住 —— 这条守卫
   * 不假装能验证它们。（状态栏块名已不再拼词条：三块的身份标签写在 `status.agent` /
   * `status.effort` 两条字面量里，见 `status-blocks.ts`。）
   */
  it('每个字面量 t("…") 的键都在词典里', async () => {
    const missing: string[] = [];
    for (const file of await sourceFiles(SRC_ROOT)) {
      const text = await readFile(file, "utf8");
      for (const match of text.matchAll(/\bt\(\s*"([A-Za-z][\w.]*)"/g)) {
        const key = match[1]!;
        if (!(key in DICT)) missing.push(`${file.slice(SRC_ROOT.length)} → ${key}`);
      }
    }
    expect(missing).toEqual([]);
  });

  /**
   * `effort.*` 的键集合必须恰好是「档位白名单 ∪ 那几条非档位的固定键」。
   *
   * 反过来漏一条（白名单里有、词典里没有）会显示英文原文；正过来多一条（词典里有、白名单
   * 里没有）就是永远上不了屏的死词条 —— `effort.custom` 就是这样长期留了下来。
   */
  it("effort 词条与档位白名单一一对应（不许有取不到的死词条）", () => {
    const fromLevels = KNOWN_EFFORT_LEVELS.map((level) => `effort.${level}`).sort();
    const extra = Object.keys(DICT)
      .filter((key) => key.startsWith("effort.") && !NON_LEVEL_EFFORT_KEYS.has(key))
      .sort();
    expect(extra).toEqual(fromLevels);

    // 白名单里的每一档都必须真的有词条
    for (const key of fromLevels) expect(DICT[key], `缺词条：${key}`).toBeTruthy();
  });

  /**
   * 每个词条都真的有人取 —— 要么在生产码里以**一个完整的键**出现（`t("…")`、`descriptionKey`
   * 里的键名），要么属于上面声明过的动态家族。
   *
   * 这是「不留垃圾」的机械版：词条跟着功能一起死掉时（规则搬到宿主了、屏改版了、
   * 只被用例当夹具引用），这条会红。`handoff.path` / `effort.err.*` / `ws.empty` 那批就是
   * 靠它发现并删掉的。
   *
   * 「出现」判的是边界，不是子串：`t("cmd.ws.title")` 里那段 `ws.title` 不构成 `ws.title`
   * 有人取 —— 这条判据要对齐的正是「什么算取了一条键」这件事，用 `includes()` 会把
   * 「某条键名恰好是另一条键名的一段」算成有消费者，那两条就永远报不出来。什么算键名字符
   * 见上面的 `takenKeys`，带标点与空格的原文键（`没有发现文件：{hostFile}`）走 `appearsAsWholeKey`。
   */
  it("每个词条要么被生产码字面引用，要么属声明的动态家族", async () => {
    const production = (
      await Promise.all((await sourceFiles(SRC_ROOT)).map((file) => readFile(file, "utf8")))
    ).join("\n");
    const taken = takenKeys(production);

    const orphans = Object.keys(DICT).filter(
      (key) => !DYNAMIC_KEYS.has(key) && !taken.has(key) && !appearsAsWholeKey(production, key),
    );
    expect(orphans).toEqual([]);
  });
});

/**
 * 文案口径的第二道机械守卫：禁用词与绕过词典的硬编码。
 *
 * 「用词专业」这条口径是人写的、靠人守的：上一轮通读时发现 `zh.ts` 里还留着
 * 「不收话」「不取件」「没能叫起来」「拿不回来」「死的」这类引擎侧行话，用户读不懂，读懂了
 * 也不像产品。口径一旦只写在注释里，就一定会退回去。
 *
 * 于是把两件事变成用例：
 *   1. 禁用词：词典里不许出现那批内部行话（下面这张表就是黑名单原文）；
 *   2. 硬编码：会在界面上说一句话的那几个出口（`onNotice(` / `push(`）不许直接写中文字面量，
 *      必须走 `t("…")` —— 上一轮就是这么漏掉两句的（`读挂着的表单失败`、`补看通知失败`）。
 */
describe("文案口径：禁用词与硬编码", () => {
  /**
   * 内部行话黑名单。
   *
   * 每一条都是真的上过屏的：左边是禁用词，右边是它当初的落点（改成什么，便于下次有人想写回来
   * 时知道该写什么）。
   */
  const BANNED: Array<[string, string]> = [
    ["不收话", "已停止接收（`status.inputPaused`）"],
    ["不取件", "已暂停处理（`status.outputPaused`）"],
    ["叫起来", "启动（`notice.startFailed`：会话启动失败）"],
    ["这一批", "本轮（`cmd.needsIdle`）"],
    ["换家", "本轮请求的模型与思考档不一致（`cmd.needsIdle`）"],
    ["拿不回来", "无法恢复（`cmd.delete.title` / `cmd.ws.deleteTitle`）"],
    ["白跑", "无谓的往返（内部注释里说，不上屏）"],
    ["顺手", "删除「顺手」，直接说这一步做什么"],
    ["撑爆", "溢出（`settings.range.min` 那一带的说明：避免上下文溢出）"],
    ["撤不回来", "不可撤销（`wiz.irreversible`）"],
    ["死的", "未运行 / 已终止（`cmd.kill.alreadyDead`）"],
    ["没找到", "未找到（`notice.clipboardUnavailable`）"],
    ["没有安装", "未安装（`hook.notInstalled`）"],
    ["不知道多大", "未知（`msg.imageSizeUnknown`）"],
    ["一个字都不动", "目录内容不受影响（`cmd.ws.deleteTitle`）"],
  ];

  it("中文词典里没有内部行话", async () => {
    const { zh } = await import("./zh.js");
    const { zh: zhWizard } = await import("./zh-wizard.js");
    const merged: Record<string, string> = { ...zh, ...zhWizard };

    const offenders: string[] = [];
    for (const [word, replacement] of BANNED) {
      for (const [key, value] of Object.entries(merged)) {
        if (value.includes(word))
          offenders.push(`「${word}」出现在 ${key}：${value}（改为：${replacement}）`);
      }
    }
    expect(offenders).toEqual([]);
  });

  /**
   * 「这不是给用户看的中文」只该有两个去处：词典，或者代码注释。
   *
   * 检查面刻意很窄 —— 只看那几个会直接把字符串说给用户听的调用（`onNotice(` / `.push(`
   * 的第一个参数）。注释、文档与测试夹具不在范围内（它们的读者是改代码的人）。
   */
  it('通知出口不许硬编码中文：一律走 t("…")', async () => {
    const files = (await sourceFiles(SRC_ROOT)).filter(
      (file) => !file.includes("/i18n/") && !/\.test\.tsx?$/.test(file),
    );

    const offenders: string[] = [];
    for (const file of files) {
      const text = (await readFile(file, "utf8")).split("\n");
      text.forEach((line, index) => {
        // 注释行不算（那里的读者是改代码的人）
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
        // `onNotice(` / `push(` 后面紧跟中文（含模板串）就是硬编码
        if (/(onNotice|\.push)\(\s*[`"'][^`"']*[\u4e00-\u9fff]/.test(line)) {
          offenders.push(`${file.replace(SRC_ROOT, "src/")}:${index + 1}：${line.trim()}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
