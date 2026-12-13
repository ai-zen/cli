#!/usr/bin/env node
/**
 * `ai` 的入口：参数分派。
 *
 * 今天只接了两档：stdio 那一档（`ai -p "…"`，实现全在 `stdio.ts`）与「打一行用法」。TUI 那一档在
 * 后面的笔里接在这个分派上 —— 现在敲一个不带参数的 `ai`，它明说一句「TUI 还没接」并以 0 退出，
 * 不假装已经进了界面：假装的那种兜底（进一个空白屏、或者悄悄跑一次空请求）会让人以为是自己敲错了。
 *
 * ## 为什么「不带参数」分两支
 *
 * `ai` 在终端上是「进界面」，在管道里是「把 stdin 当素材」（`cat 文件 | ai -p "看看这个"`；连 `-p`
 * 都没给时是「正文就是全部输入」）。两件事的判据是 stdin 是不是终端：是终端就没人能喂东西进去，
 * 那时唯一的进展是进界面（今天没有，所以打用法）；不是终端就按管道那一档跑，空管道是**错误**，
 * 不是一个可以忽略的情形 —— 忽略它就成了「敲了 `cat 文件 | ai` 却什么都没发生、还退出 0」。
 *
 * 退出码：0 成功（含 `--help` 与「TUI 还没接」这两条什么都不做的路），2 是用法/输入不对，1 是跑失败。
 */
import { pathToFileURL } from "node:url";

import { runStdio, writeStderr, writeStdout } from "./stdio.js";
import type { StdioIo } from "./stdio.js";

/**
 * 下游先走了（`ai -p "…" | head -1` 收下第一行就把管道关了）时，往 stdout 写的那一下是一个 `EPIPE`
 * 错误。没有人接的时候 Node 把它当成未捕获的错，整个进程以一段栈收场 —— 正文其实已经写完了，退出码
 * 却是 1，脚本里 `set -e` 那一条于是莫名其妙地失败。
 *
 * 这里只做一半：**不让它崩**，退出码按已经定下的那个算（没定过就是 0 —— 没人再看后面的输出了）。
 * 另一半在 `runStdio` 里那个只在一次运行期间挂着的监听上：「把正在跑的那一次停掉」得知道停的是哪
 * 一次，而那是进程级这一段不知道的。
 */
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") process.exitCode ??= 0;
});

/**
 * 连接层、镜像与会话动作层仍然从这个入口放出去（`check:imports` 那一类门要读产物、别的包也要能从这里
 * 拿到 `openHost` 与 `ChatSession`）。参数分派与它们放在同一个文件里是有意的：`package.json` 的 `bin`
 * 只指这一个产物，而「入口的静态 import 图里不许有 ink / react」那条门也只有从这里才看得到这几层。
 */
export * from "./server-client/index.js";
export * from "./session.js";

/** 用法那几行：`-p` 必须在里面（`ai --help` 是它唯一的出口） */
export const USAGE = `ai：一句话进去，一段正文出来
  ai -p "<指令>"        发一次请求，正文写到 stdout（进度与失败走 stderr）
  ai --print "<指令>"   同上
  ai --help             这一行

stdin 也接：cat 文件 | ai -p "看看这个"（正文接在那句指令后面发出去）
`;

/** 不带参数时那一句：说清今天没有界面，不让人对着一个空白屏猜 */
const TUI_NOT_WIRED = "TUI 还没接：今天不带参数时只打这一行，交互界面在后面的笔里接上。";

/** 分派要跟外面换的东西：stdio 那几样，外加「stdin 是不是终端」那一格 */
export interface LaunchDeps extends Partial<StdioIo> {
  /** 数据根，透给 `runStdio`（用例用它指临时目录） */
  readonly dataRoot?: string;
  /** 这一趟的 `cwd`，透给 `runStdio` */
  readonly cwd?: string;
  /**
   * 假装 stdin 是（不是）终端。不给就问 `process.stdin.isTTY`。
   *
   * 用例要给这一格：vitest 的 fork 里 stdin 既不是终端也没什么可读，照环境判就测不到「终端上不带
   * 参数」那一条。
   */
  readonly interactive?: boolean;
}

/** 命令行参数读出来之后的那三档 */
type Launch =
  | { readonly kind: "help" }
  | { readonly kind: "print"; readonly text: string }
  | { readonly kind: "none" }
  | { readonly kind: "unknown"; readonly argv: string };

/**
 * 读参数。认的只有 `-p` / `--print`（带一句），`-h` / `--help`；别的都不认。
 *
 * 别的写成「不认识的参数 → 一句说明 + 用法 + 2」，而不是当成指令发出去：把 `--serve` 这类东西当
 * 一句话交给模型，用户看到的是一个解释了半天的回答，而不是「这个参数不存在」。
 */
export function parseArgs(argv: readonly string[]): Launch {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "-h" || arg === "--help") return { kind: "help" };
    if (arg === "-p" || arg === "--print") {
      // `-p` 后面那一格就是指令本身，`-p` 后面没有东西时说清楚，不把空串当成「用户说了空话」
      const text = argv[index + 1];
      if (text === undefined) return { kind: "unknown", argv: arg };
      return { kind: "print", text };
    }
    return { kind: "unknown", argv: arg };
  }
  return { kind: "none" };
}

/**
 * 分派一次。交回退出码，调用处拿它当 `process.exitCode`。
 *
 * 不在这里 `process.exit()`：那样会把还没写完的 stdout 截掉（大段正文一次写不完），也会跳掉
 * `runStdio` 的收尾（关连接）。交回码、让事件循环自己空掉，是这两个出口都安全的写法。
 */
export async function main(argv: readonly string[], deps: LaunchDeps = {}): Promise<number> {
  const writeOut = deps.writeOut ?? writeStdout;
  const writeErr = deps.writeErr ?? writeStderr;
  const launch = parseArgs(argv);

  switch (launch.kind) {
    case "help":
      writeOut(USAGE);
      return 0;
    case "unknown":
      writeErr(`ai: 不认识的参数「${launch.argv}」。`);
      writeErr(USAGE);
      return 2;
    case "print":
      return runStdio(launch.text, deps);
    case "none": {
      const interactive = deps.interactive ?? process.stdin.isTTY === true;
      if (interactive) {
        writeOut(`${TUI_NOT_WIRED}\n\n${USAGE}`);
        return 0;
      }
      // 管道里来的：`-p` 没给，那正文就是全部输入；空管道由 `runStdio` 报成一句错误
      return runStdio("", deps);
    }
  }
}

/**
 * 这一次是不是「被当成命令跑起来」（`node dist/index.js …`、`ai …`）。
 *
 * 用例会 import 这个文件拿 `main`，那时 `argv[1]` 是 vitest 自己的工作脚本 —— 照原样跑到下面那一段
 * 就等于用例一 import 就开始解析参数。判据是「入口文件就是我」：`import.meta.url` 与 `argv[1]`
 * 指同一个文件。
 */
function runAsScript(): boolean {
  const script = process.argv[1];
  return script !== undefined && import.meta.url === pathToFileURL(script).href;
}

if (runAsScript()) {
  process.exitCode = await main(process.argv.slice(2));
}
