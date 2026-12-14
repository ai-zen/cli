#!/usr/bin/env node
/**
 * `ai` 的入口：把这一趟交给 `CliApp`，再把交回来的退出码落到 `process.exitCode` 上。
 *
 * 这个文件只做进程级的三件事，参数面与七个分支都在 `app.ts`（`mode.ts` 认参数）：
 *
 * 1. **下游先走了不崩**。`ai -p "…" | head -1` 收下第一行就把管道关了，往 stdout 写的那一下于是是一个
 *    `EPIPE` 错误；没人接的时候 Node 把它当成未捕获的错，整个进程以一段栈收场 —— 正文其实已经写完了，
 *    退出码却是 1，脚本里 `set -e` 那一条于是莫名其妙地失败。这里只做一半：不让它崩，退出码按已经定下
 *    的那个算（没定过就是 0，没人再看后面的输出了）。另一半在 `runStdio` 里那个只在一次运行期间挂着的
 *    监听上 —— 「把正在跑的那一次停掉」得知道停的是哪一次，那是进程级这一段不知道的。
 * 2. **`main()` 交回退出码，由这里写进 `process.exitCode`**。不在这里 `process.exit()`：那样会截掉还
 *    没写完的 stdout，也会跳掉 stdio 那一档的收尾（关连接）。
 * 3. **连接层、镜像与会话动作层仍然从这个入口放出去**：`check:imports` 那一类门要读产物，别的包也要能
 *    从这里拿到 `openHost` 与 `ChatSession`。它们与参数分派放在同一个文件里是有意的 —— `package.json`
 *    的 `bin` 只指这一个产物，而「入口的静态 import 图里不许有 ink / react」那条门也只有从这里才看得到
 *    那几条边。
 *
 * 用例会 import 这个文件拿 `main`，那时 `argv[1]` 是 vitest 自己的工作脚本 —— 照原样跑到最后那一段就
 * 等于用例一 import 就开始解析参数。判据是「入口文件就是我」：`import.meta.url` 与 `argv[1]` 指同一个
 * 文件。
 */
import { pathToFileURL } from "node:url";

import { CliApp, type CliAppDeps } from "./app.js";
import type { TtyState } from "./mode.js";

process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") process.exitCode ??= 0;
});

export * from "./server-client/index.js";
export * from "./session.js";

/**
 * 分派要跟外面换的东西：`CliAppDeps` 那一份，外加一条 `interactive`。
 *
 * `interactive` 是「把 stdin 与 stdout 当成终端（或不当成终端）」。用例要给这一格：vitest 的 fork 里
 * stdin 既不是终端也没什么可读，照环境判就测不到「终端上不带参数」那一条。
 */
export interface LaunchDeps extends CliAppDeps {
  readonly interactive?: boolean;
}

/**
 * 分派一次，交回退出码。
 *
 * `argv` 是这一次的命令行（不含解释器与脚本自己那两格）。`deps` 里没给的格子由 `CliApp` 用进程的事实
 * 填上：`process.env`、`process.stdin.isTTY`、`CLI_VERSION`。
 */
export async function main(argv: readonly string[], deps: LaunchDeps = {}): Promise<number> {
  const { interactive, ...rest } = deps;
  const tty: TtyState =
    rest.tty ??
    (interactive === undefined
      ? { stdinIsTTY: process.stdin.isTTY === true, stdoutIsTTY: process.stdout.isTTY === true }
      : { stdinIsTTY: interactive, stdoutIsTTY: interactive });

  return new CliApp({ ...rest, argv: [...argv], tty }).run();
}

/** 这一次是不是「被当成命令跑起来」（`node dist/index.js …`、`ai …`） */
function runAsScript(): boolean {
  const script = process.argv[1];
  return script !== undefined && import.meta.url === pathToFileURL(script).href;
}

if (runAsScript()) {
  process.exitCode = await main(process.argv.slice(2));
}
