import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { en } from "./en.js";
import { en as enWizard } from "./en-wizard.js";
import { zh } from "./zh.js";
import { zh as zhWizard } from "./zh-wizard.js";
import { KNOWN_EFFORT_LEVELS } from "../reasoning-effort.js";

const DICT: Record<string, string> = { ...en, ...enWizard };
const ZH_DICT: Record<string, string> = { ...zh, ...zhWizard };

const SRC_ROOT = fileURLToPath(new URL("../", import.meta.url));

const NON_LEVEL_EFFORT_KEYS = new Set([
  "effort.default",
  "effort.custom",
  "effort.unsupported",
  "effort.followDefault",
  "effort.quoted",
  "effort.summary",
  "effort.summarySession",
]);

const DYNAMIC_KEY_FAMILIES: Array<{ prefix: string; values: readonly string[] }> = [
  { prefix: "effort.", values: KNOWN_EFFORT_LEVELS },
  { prefix: "cmd.model.scope.", values: ["session", "agent", "global", "matching"] },
];

const DYNAMIC_KEYS = new Set(
  DYNAMIC_KEY_FAMILIES.flatMap(({ prefix, values }) => values.map((value) => `${prefix}${value}`)),
);

const DICT_FILES = new Set(["en.ts", "en-wizard.ts", "zh.ts", "zh-wizard.ts"]);

async function sourceFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await sourceFiles(path)));
      continue;
    }
    if (!/\.tsx?$/.test(entry.name)) continue;
    if (/\.test\.tsx?$/.test(entry.name)) continue;
    if (DICT_FILES.has(entry.name)) continue;
    out.push(path);
  }
  return out;
}

// 键名按边界认（不能是更长键名的一段）：ws.title 不能因为 cmd.ws.title 里出现过就算取用；字母按 Unicode 算
const KEY_CHAR_RUN = /[\p{L}\p{N}_.]+/gu;

function isKeyChar(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}_.]/u.test(char);
}

function takenKeys(production: string): Set<string> {
  return new Set(production.match(KEY_CHAR_RUN) ?? []);
}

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
  it('每个字面量 t("…") 的键都在中英词典里', async () => {
    const missing: string[] = [];
    for (const file of await sourceFiles(SRC_ROOT)) {
      const text = await readFile(file, "utf8");
      for (const match of text.matchAll(/\bt\(\s*"([A-Za-z][\w.]*)"/g)) {
        const key = match[1]!;
        if (!(key in DICT) || !(key in ZH_DICT))
          missing.push(`${file.slice(SRC_ROOT.length)} → ${key}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("中英词典的词条一一对应且占位符一致", () => {
    const placeholders = (template: string): string =>
      [...template.matchAll(/\{(\w+)\}/g)]
        .map((match) => match[1]!)
        .sort()
        .join(",");
    const mismatches = Object.keys(DICT)
      .filter(
        (key) =>
          !(key in ZH_DICT) ||
          DICT[key] === undefined ||
          ZH_DICT[key] === undefined ||
          placeholders(DICT[key]) !== placeholders(ZH_DICT[key]),
      )
      .sort();
    expect(mismatches).toEqual([]);
  });

  it("effort 词条与档位白名单一一对应（不许有取不到的死词条）", () => {
    const fromLevels = KNOWN_EFFORT_LEVELS.map((level) => `effort.${level}`).sort();
    const extra = Object.keys(DICT)
      .filter((key) => key.startsWith("effort.") && !NON_LEVEL_EFFORT_KEYS.has(key))
      .sort();
    expect(extra).toEqual(fromLevels);

    for (const key of fromLevels) expect(DICT[key], `缺词条：${key}`).toBeTruthy();
  });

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
