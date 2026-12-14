/**
 * 进界面之前那一步「连上宿主」：走一趟 `openHost`，不成就交回一句说得清的句子。
 *
 * 旧版这一层是「先试上次那台，不行才摆屏」—— 一块连接屏加一块下载进度屏，两条路（本机 / 远端）各自
 * 兜着。今天那两块屏都不在（`screens/connect.tsx` 与 `screens/host-download.tsx` 判「不建」，
 * 见 `dev-docs/ledger/SESSION-SURFACE.md` §7.5）：远端那一面整块没有落点，`--server` 等一轮；
 * 本机那一台由 `openHost` 一手包完（`ensureHost` 不在就拉起 + `localToken` 读令牌 + 连上）。所以这一
 * 层只剩两件事：**把没落的那些路明说**，以及**把失败原话带上来**。
 *
 * 保证三件：
 *
 * 1. **不糊成「连接失败」**：交出去的是成品句子 —— `ClientError` 那一句（宿主那一侧折好的）或者
 *    `openHost` 自己抛的原话（例如「这个数据根上还没有那一串令牌」）。调用方拿它直接上屏，不再包一层；
 * 2. **给了地址就一次调用都不发**：`--server` / `AI_ZEN_SERVER_URL` 指的那一台今天连不上
 *    （`server-client/connection.ts` 只连发现文件里那一台）。悄悄改连本机是这一层最坏的失败方式 ——
 *    屏幕上什么错都没有，人却在别人的项目里说话；
 * 3. **不重试、不降级**：一次就是一次。重连那一件事在连接层（断满 `HOST_GONE_AFTER_MS` 之后按同一个
 *    地址重来），这一层重试第二次只会把「宿主起不来」拖成十几秒的无反应。
 *
 * 从不：自己探活（`readHostStatus` 是 `--server-status` 那一路的读数，它**不拉起**宿主；这一层要的正
 * 是拉起来）、自己拼令牌（`localToken` 与 `ensureHost` 都在 `openHost` 里，读早了读到的还是空）、
 * 自己写连接令牌那一串文件名。
 *
 * ## 两个明说的地方（都不是新行为，是「今天没有那条路」）
 *
 * `--server` 指了一台别人那台、却没给 `AI_ZEN_SERVER_TOKEN`：那一台的令牌不在本机数据根里，本机那一
 * 串与它无关（这一句与 `host-status.ts` 的 `readHostStatus` 同一处判据 `isLoopbackHost`）。给了令牌也
 * 连不上 —— 那是上面第 2 条那一句。两句都是**客户端这一侧的诊断**，不是宿主答回来的一帧。
 */
import { createRequire } from "node:module";

import { pathsFor } from "@ai-zen/agents-sdk/host";

import type { CliEnv } from "../env.js";
import { failureText } from "../failure.js";
import { isLoopbackHost } from "../host-status.js";
import { openHost, type HostHandles, type OpenHostOptions } from "../server-client/index.js";

export type ConnectionGateResult =
  | { readonly ok: true; readonly host: HostHandles }
  /** 连不上：`reason` 是一句成品句子（宿主那一句或者本机这一句），调用方直接说给用户 */
  | { readonly ok: false; readonly reason: string };

export interface ConnectionGateDeps {
  env: CliEnv;
  /**
   * 怎么开那一条连接。缺省是 `openHost`（发现 / 拉起 / 连上三步都在它里面）。
   *
   * 用例换掉它：不打桩的话这一层会真的去起一个宿主子进程。
   */
  open?: (options: OpenHostOptions) => Promise<HostHandles>;
}

export async function settleConnection(deps: ConnectionGateDeps): Promise<ConnectionGateResult> {
  const unreachable = unreachableReason(deps.env);
  if (unreachable !== null) return { ok: false, reason: unreachable };

  try {
    return { ok: true, host: await (deps.open ?? openHost)(openOptionsOf(deps.env)) };
  } catch (error) {
    // `openHost` 的两种失败都在这一句里原样带上来：`ClientError`（宿主那一帧 / 连接没了）与那句
    // 「这个数据根上还没有那一串令牌」。折成第二句「连接失败」就是把「去要令牌」与「先起一次宿主」
    // 两件不一样的事压成同一件
    return { ok: false, reason: failureText(error) };
  }
}

/**
 * 给 `openHost` 的那两格：数据根来自这一趟的事实（`--data-root` / `AI_ZEN_DIR` 由 `CliApp` 定下来，
 * 不在这里重新读环境），宿主入口按包自己的 `exports` 解析。
 *
 * 令牌那一格不传：本机那一串由 `openHost` 自己 `localToken` 读（`run/token.v2` 是拉起宿主那一刻才写
 * 下的，传早了传的是空）。
 */
function openOptionsOf(env: CliEnv): OpenHostOptions {
  const entry = hostEntryOf();
  return { dataRoot: env.aiZenDir, ...(entry === undefined ? {} : { entry }) };
}

/**
 * 宿主那一份可执行入口：`ensureHost` 拉起宿主时跑的就是它（`node <入口> serve …`）。
 *
 * 不靠 `process.argv[1]`：在命令行里那是**命令行自己**（`dist/index.js`），照它去拉会得到一个
 * 「在 `serve` 底下又去连宿主」的进程 —— 真正的宿主一台都没起，现象只是发现文件一直不出现。
 *
 * 这一段与 `src/stdio.ts` 的 `hostEntry()` 是同一件事的两处写法（那一份是私有的，不在这一包的路径
 * 上）：解析的是同一个包名、同一张 `exports`。两处迟早要合成一处 —— 待它导出之后这一份删掉。
 */
function hostEntryOf(): string | undefined {
  try {
    return createRequire(import.meta.url).resolve("@ai-zen/agents-host");
  } catch {
    // 正式发布的包里不装宿主（`package.json` 的 `files` 只有 `dist`）：那一档的宿主由升级 pin 走 `npx`
    // 拉下来，而 `ensureHost` 那一趟用不到 `entry`。硬塞一个猜出来的路径会让它去跑一个不存在的脚本
    return undefined;
  }
}

/**
 * 这一趟连不到哪儿 —— 给了地址就明说，不给就是本机那一台（`null`）。
 *
 * 判据只有 `isLoopbackHost` 一处（`host-status.ts`）：某天多认一种写法，两处各判一次就只剩一边认它。
 * 那一格只决定**说哪一句**（远端缺令牌 vs 给了地址但这一版连不上），两句话的下一步不一样。
 */
function unreachableReason(env: CliEnv): string | null {
  const url = env.serverUrl;
  if (url === undefined) return null;
  if (!isLoopbackHost(url) && env.serverToken === undefined) {
    const tokenFile = pathsFor(env.aiZenDir).tokenFile;
    return (
      `远端宿主「${url}」的令牌要从 AI_ZEN_SERVER_TOKEN 给：它不在本机，` +
      `本机数据根里那一串（${tokenFile}）与它无关`
    );
  }
  return `这一版只连接本机那一台宿主：--server、AI_ZEN_SERVER_URL 指定的地址（${url}）还没有连它的路`;
}
