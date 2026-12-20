#!/usr/bin/env node

/**
 * 发布前置检查：`pnpm publish` 只替换 workspace:*，不会替换 link:/file:，
 * 消费者要装的三个运行期字段里带本地路径就会装不上。devDependencies 不进消费者的图，放行。
 */

import { readFileSync } from "node:fs";

let failed = false;

const execPath = process.env.npm_execpath || "";
const userAgent = process.env.npm_config_user_agent || "";
const isPnpm = execPath.includes("pnpm") || userAgent.includes("pnpm");

if (!isPnpm) {
  console.error("");
  console.error("  ❌ 发布失败：检测到使用 npm 发布！");
  console.error("");
  console.error("     本项目的依赖使用了 pnpm workspace 协议 (workspace:*)");
  console.error("     使用 npm publish 会导致 workspace:* 无法被正确替换为实际版本号");
  console.error("     从而导致用户安装时找不到依赖包而失败。");
  console.error("");
  console.error("  ✅ 请使用以下命令发布：");
  console.error("     pnpm publish");
  console.error("");
  failed = true;
} else {
  console.log("  ✅ 发布工具检测通过 (pnpm)");
}

const LOCAL_PATH_SPEC = /^(link:|file:|\.{1,2}\/)/;
const FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf-8"));
const offenders = [];
const allowedDevLinks = [];

for (const field of FIELDS) {
  for (const [name, spec] of Object.entries(pkg[field] ?? {})) {
    if (typeof spec === "string" && LOCAL_PATH_SPEC.test(spec)) {
      if (field === "devDependencies") {
        allowedDevLinks.push({ field, name, spec });
        continue;
      }
      offenders.push({ field, name, spec });
    }
  }
}

if (offenders.length > 0) {
  console.error("  ❌ 发布失败：依赖里有本地路径，发布出去的包会装不上");
  console.error("");
  for (const { field, name, spec } of offenders) {
    console.error(`     ${field}.${name} = ${JSON.stringify(spec)}`);
  }
  console.error("");
  console.error("     `pnpm publish` 只替换 workspace:*，不会替换 link:/file:/相对路径。");
  console.error("     请先把它们改成要发布出去的精确版本号，例如：");
  for (const { name } of offenders) {
    console.error(`       "${name}": "<published-version>"`);
  }
  console.error("");
  failed = true;
} else {
  console.log("  ✅ 依赖路径检测通过（无 link:/file:/相对路径）");
}

for (const { field, name, spec } of allowedDevLinks) {
  console.log(`  ℹ️  ${field}.${name} = ${JSON.stringify(spec)} —— devDependencies，不随包发出去`);
}

if (failed) process.exit(1);
