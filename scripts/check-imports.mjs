#!/usr/bin/env node
/**
 * 判据落在编译产物（dist）的 import 图上：按源码 grep 路径会在实现挪走或经 re-export 时假绿。
 */

import { readFileSync, existsSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

const argv = process.argv.slice(2);
const entries = [];
const forbidden = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--forbid") forbidden.push(argv[++i]);
  else entries.push(argv[i]);
}

if (entries.length === 0) {
  console.error("用法: node scripts/check-imports.mjs <dist/entry.js>... [--forbid <子串>]...");
  process.exit(2);
}

function specifiersOf(file) {
  const out = [];
  for (const rawLine of readFileSync(file, "utf-8").split("\n")) {
    const line = rawLine.trim();
    // 纯注释行整行丢掉：注释里的示例 import 是这类检查最常见的假阳性
    if (line === "" || line.startsWith("//") || line.startsWith("*") || line.startsWith("/*")) {
      continue;
    }
    for (const match of line.matchAll(/\bfrom\s+"([^"]+)"|\bimport\s+"([^"]+)"/g)) {
      out.push({ spec: match[1] ?? match[2], dynamic: false });
    }
    for (const match of line.matchAll(/\bimport\s*\(\s*"([^"]+)"\s*\)/g)) {
      out.push({ spec: match[1], dynamic: true });
    }
  }
  return out;
}

const seen = new Set();
const violations = [];
const allSpecifiers = new Set();
const boundaries = new Set();

function walk(file, chain) {
  const key = resolve(file);
  if (seen.has(key)) return;
  seen.add(key);
  for (const { spec, dynamic } of specifiersOf(file)) {
    allSpecifiers.add(spec);
    const resolved = spec.startsWith(".") ? resolve(dirname(file), spec) : null;
    const hit = forbidden.find(
      (needle) =>
        spec.includes(needle) ||
        (resolved !== null && relative(process.cwd(), resolved).includes(needle)),
    );
    if (hit !== undefined) {
      violations.push({ needle: hit, spec, dynamic, chain: [...chain, spec] });
      continue;
    }
    if (resolved === null) continue;
    if (dynamic) {
      boundaries.add(relative(process.cwd(), resolved));
      continue;
    }
    if (!existsSync(resolved)) continue;
    if (!statSync(resolved).isFile()) continue;
    walk(resolved, [...chain, spec]);
  }
}

for (const entry of entries) {
  if (!existsSync(entry)) {
    console.error(`入口不存在: ${entry}（先 npm run build）`);
    process.exit(2);
  }
  walk(entry, [entry]);
}

if (violations.length > 0) {
  for (const v of violations) {
    const kind = v.dynamic ? "动态" : "静态";
    console.error(`禁止的依赖 "${v.needle}"（${kind}边）：${v.spec}`);
    console.error(`  链路: ${v.chain.join(" → ")}`);
  }
  console.error(`\n✖ ${violations.length} 处命中（入口 ${entries.join(", ")}）`);
  process.exit(1);
}

console.log(
  `✔ ${entries.join(", ")}：静态图上 ${seen.size} 个文件` +
    (boundaries.size > 0 ? `，${boundaries.size} 条动态边界未跟进` : "") +
    `，未命中 ${forbidden.join(" / ") || "(无 --forbid)"}`,
);
if (process.env.CHECK_IMPORTS_VERBOSE) {
  console.log(["--- 说明符 ---", ...[...allSpecifiers].sort()].join("\n"));
  if (boundaries.size > 0) {
    console.log(["--- 动态边界（未跟进）---", ...[...boundaries].sort()].join("\n"));
  }
}
