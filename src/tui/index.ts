/**
 * 临时替身：进界面那一档今天的落点（`ai` 不带参数、`--tui`）。
 *
 * 真正的入口是 `tui/index.tsx`（工包 E 正在写），它不在这一版里。这里先占住 `runTui` 与它要的那一格
 * 类型，好让 `app.ts` 里那句动态 import 有东西可接，同时把「今天进不去界面」说清楚。
 *
 * 行为只有一句「还没接」：说明交互界面在后面的笔里接上，以 0 退出。假装进了界面（起一个空白屏，或者
 * 悄悄跑一次空请求）会让人以为是自己敲错了命令行。
 *
 * 工包 E 落地时删掉这一个文件 —— 删的是替身，`tui/` 那一层本身接着长。
 */
import type { CliEnv } from "../env.js";

/** 进界面那一档要交进去的三样：首条消息（shell 钩子那条路给的）、是否开新会话、这一次的事实 */
export interface RunTuiOptions {
  /** 首条消息：`ai --tui --new -- git psu` 里那一条敲错的命令 */
  readonly initialPrompt?: string;
  /** 开新会话，不续接上一次 */
  readonly newSession?: boolean;
  /** 这一次的事实：数据根与地址来自它 */
  readonly env: CliEnv;
}

/** 今天这一句。说清没有界面，并指到这一版真能做的事上 */
export const TUI_NOT_WIRED =
  "TUI 还没接：交互界面在后面的笔里接上，今天这一版能做的事情（一次性提问、钩子、宿主状态）见 `ai --help`。";

/** 进界面那一档：今天只打上面那一句，以 0 退出 */
export async function runTui(_options: RunTuiOptions): Promise<void> {
  process.stdout.write(`${TUI_NOT_WIRED}\n`);
}
