import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

const SKIPPED_FILES = new Set(["src/i18n/zh.ts", "src/i18n/zh-wizard.ts"]);

const CJK = /[\u3400-\u9fff]/;

interface Occurrence {
  readonly file: string;
  readonly text: string;
}

// 写入用户 shell rc 的持久化标记：不可翻译或改名，卸载时按字面匹配
const ALLOWED_RAW_CHINESE: readonly Occurrence[] = [
  { file: "src/hook.ts", text: "# === ai hook (开始) ===" },
  { file: "src/hook.ts", text: "# === ai hook (结束) ===" },
];

interface ScannedString {
  readonly kind: "string" | "template";
  readonly raw: string;
}

function scanSource(code: string): { strings: ScannedString[]; codeCjk: string[] } {
  const strings: ScannedString[] = [];
  const codeCjk = new Set<string>();
  let i = 0;

  const isIdentChar = (c: string | undefined): boolean => c !== undefined && /[\w$]/.test(c);
  const prevSignificant = (pos: number): number => {
    let j = pos - 1;
    while (j >= 0 && /\s/.test(code[j]!)) j--;
    return j;
  };
  const regexAllowed = (pos: number): boolean => {
    const j = prevSignificant(pos);
    if (j < 0) return true;
    const ch = code[j]!;
    if ("(=:[,!&|?{};+*%^~-".includes(ch)) return true;
    if (!isIdentChar(ch)) return false;
    let k = j;
    while (k >= 0 && isIdentChar(code[k])) k--;
    return [
      "return",
      "case",
      "throw",
      "typeof",
      "void",
      "delete",
      "in",
      "of",
      "new",
      "else",
      "do",
      "yield",
      "await",
    ].includes(code.slice(k + 1, j + 1));
  };
  const record = (raw: string, kind: "string" | "template"): void => {
    if (CJK.test(raw)) strings.push({ kind, raw });
  };
  const recordCodeCjk = (): void => {
    const lineStart = code.lastIndexOf("\n", i) + 1;
    const lineEnd = code.indexOf("\n", i);
    codeCjk.add(code.slice(lineStart, lineEnd === -1 ? undefined : lineEnd).trim());
    i++;
  };
  const skipLineComment = (): void => {
    i += 2;
    while (i < code.length && code[i] !== "\n") i++;
  };
  const skipBlockComment = (): void => {
    i += 2;
    while (i < code.length && !(code[i] === "*" && code[i + 1] === "/")) i++;
    i += 2;
  };

  const scanString = (quote: string): void => {
    i++;
    let raw = "";
    while (i < code.length) {
      const ch = code[i]!;
      if (ch === "\\") {
        raw += ch + (code[i + 1] ?? "");
        i += 2;
        continue;
      }
      if (ch === quote) {
        i++;
        break;
      }
      raw += ch;
      i++;
    }
    record(raw, "string");
  };

  const scanRegex = (): boolean => {
    let j = i + 1;
    let inClass = false;
    while (j < code.length) {
      const ch = code[j]!;
      if (ch === "\n") return false;
      if (ch === "\\") {
        j += 2;
        continue;
      }
      if (ch === "[") inClass = true;
      else if (ch === "]") inClass = false;
      else if (ch === "/" && !inClass) {
        j++;
        while (j < code.length && /[a-z]/i.test(code[j]!)) j++;
        i = j;
        return true;
      }
      j++;
    }
    return false;
  };

  const scanUntilBrace = (): void => {
    let depth = 1;
    while (i < code.length && depth > 0) {
      const ch = code[i]!;
      if (ch === "/" && code[i + 1] === "/") {
        skipLineComment();
        continue;
      }
      if (ch === "/" && code[i + 1] === "*") {
        skipBlockComment();
        continue;
      }
      if (ch === "'" || ch === '"') {
        scanString(ch);
        continue;
      }
      if (ch === "`") {
        scanTemplate();
        continue;
      }
      if (ch === "/" && regexAllowed(i) && scanRegex()) continue;
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          i++;
          return;
        }
      } else if (CJK.test(ch)) {
        recordCodeCjk();
        continue;
      }
      i++;
    }
  };

  const scanTemplate = (): void => {
    i++;
    let raw = "";
    let literalText = "";
    while (i < code.length) {
      const ch = code[i]!;
      if (ch === "\\") {
        const escaped = ch + (code[i + 1] ?? "");
        raw += escaped;
        literalText += escaped;
        i += 2;
        continue;
      }
      if (ch === "`") {
        i++;
        break;
      }
      if (ch === "$" && code[i + 1] === "{") {
        const innerStart = i + 2;
        i += 2;
        scanUntilBrace();
        raw += "${" + code.slice(innerStart, i);
        continue;
      }
      raw += ch;
      literalText += ch;
      i++;
    }
    if (CJK.test(literalText)) strings.push({ kind: "template", raw });
  };

  while (i < code.length) {
    const ch = code[i]!;
    if (ch === "/" && code[i + 1] === "/") {
      skipLineComment();
      continue;
    }
    if (ch === "/" && code[i + 1] === "*") {
      skipBlockComment();
      continue;
    }
    if (ch === "'" || ch === '"') {
      scanString(ch);
      continue;
    }
    if (ch === "`") {
      scanTemplate();
      continue;
    }
    if (ch === "/" && regexAllowed(i) && scanRegex()) continue;
    if (CJK.test(ch)) {
      recordCodeCjk();
      continue;
    }
    i++;
  }

  return { strings, codeCjk: [...codeCjk] };
}

async function sourceFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (["node_modules", "dist", "docs", "test-support"].includes(entry.name)) continue;
      out.push(...(await sourceFiles(path)));
      continue;
    }
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
    const rel = relative(ROOT, path).split("\\").join("/");
    if (SKIPPED_FILES.has(rel)) continue;
    out.push(path);
  }
  return out;
}

async function scanAll(): Promise<Occurrence[]> {
  const raw: Occurrence[] = [];
  for (const file of await sourceFiles(join(ROOT, "src"))) {
    const rel = relative(ROOT, file).split("\\").join("/");
    const { strings, codeCjk } = scanSource(await readFile(file, "utf8"));
    for (const entry of strings) raw.push({ file: rel, text: entry.raw });
    for (const line of codeCjk) raw.push({ file: rel, text: `code:${line}` });
  }
  return raw;
}

function countsOf(items: readonly Occurrence[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = `${item.file}\u0000${item.text}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function diffCounts(
  expected: Map<string, number>,
  actual: Map<string, number>,
): { unexpected: string[]; stale: string[] } {
  const unexpected: string[] = [];
  const stale: string[] = [];
  for (const [key, count] of actual) {
    const want = expected.get(key) ?? 0;
    for (let n = 0; n < count - want; n++) unexpected.push(key.replace("\u0000", " :: "));
  }
  for (const [key, count] of expected) {
    const got = actual.get(key) ?? 0;
    for (let n = 0; n < count - got; n++) stale.push(key.replace("\u0000", " :: "));
  }
  return { unexpected: unexpected.sort(), stale: stale.sort() };
}

describe("i18n 守卫（生产源码只允许持久化的 hook 标记含中文）", () => {
  it("生产源码里的裸中文只出现在白名单的 hook 标记上", async () => {
    const diff = diffCounts(countsOf(ALLOWED_RAW_CHINESE), countsOf(await scanAll()));
    expect(diff).toEqual({ unexpected: [], stale: [] });
  });
});
