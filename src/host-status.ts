/**
 * 宿主状态的一次读数：这一台在不在跑、跑的是哪一台、它自报的那三层版本。
 *
 * 这一格是**叶子**：只接 SDK 的发现文件、`host.initialize` 与本机令牌，不 import `app.ts` / `index.ts` /
 * `stdio.ts`，也不知道界面。依赖只有一个方向 —— 命令面（`--server-status`）与将来命令层里的 `/version`
 * 都从这里取同一份读数：两处各自探一次活，就会出现「状态栏说在跑、`/version` 说未知」这种自相矛盾。
 *
 * 三条路各说各的：
 *
 * 1. **地址**：给了 `--server` 就是那一台（本机的发现文件与它无关）；没给就读本机的发现文件。这里不走
 *    `ensureHost`：那一趟在找不到的时候会拉起一台宿主，而这一档的判据正是不拉起它。
 * 2. **令牌**：`connectHostApi` 的 `options.token` 必给。给了 `AI_ZEN_SERVER_TOKEN` 就是它；没给时分
 *    两种，两句不同的话 —— 非回环地址（远端那一台）没有本机那一串可用，要人去设环境变量；回环地址
 *    （本机另一端口）读同一个数据根里的 `v2/run/token`，读不到说明这台机器上还没有谁交付过令牌。两件
 *    事的下一步不一样，压成一句「令牌不对」会把人指到不存在的问题上。
 * 3. **在不在跑**：探活是 `host.initialize`（旧版那一格 `host.version` 已经不在过程表上）。它回的那
 *    一帧里 `version` 与旧的一格同值，另外两格是宿主那一侧的两层库 —— 命令层的 `/version` 要的四格
 *    里，客户端那一格在本机，其余三格就是这一帧。
 *
 * ## 那三句原因走词典
 *
 * 三句都是**用户读的成品句**（TRD 附录 A.3），所以包一次 `t(...)`：键即那句中文原文，变量留在词条里。
 * `--server-status` 打出去的是一份 JSON，但 `reason` 那一格不是纯供脚本分支的码 —— 它是人读的话（界面里
 * `/upgrade` 就把它原样推给人），所以不按「命令行输出一律英文」办，按当前语言渲染：默认那一档英文，中文
 * 环境中文。认语言是调用方的事（`app.ts` 那一档进这一支之前先 `initLocale`，界面那一档已经认过）。
 *
 * 地址的两条判据（是不是回环、远端没带令牌那一句）都不在这里：`server-address.ts` 一处，
 * `openHost` 与连接屏读的是同一份。
 */
import { pathsFor } from "@ai-zen/agents-sdk/host";
import {
  connectHostApi,
  localToken,
  readHostFile,
  type ConnectedHostApi,
} from "@ai-zen/agents-sdk/server-client";

import type { CliEnv } from "./env.js";
import { t } from "./i18n/index.js";
import { isLoopbackHost, remoteTokenReason } from "./server-address.js";

/**
 * 宿主状态：在跑就是它的地址、它自报的版本与那两层库，不在跑就是一句原因。
 *
 * 打印出去的是这一份本身（JSON），所以它只放脚本能据以分支的格。
 */
export type HostStatus =
  | {
      readonly running: true;
      readonly endpoint: string;
      readonly host: { readonly version: string; readonly sdk: string; readonly core: string };
    }
  | { readonly running: false; readonly reason: string };

/**
 * 问一次宿主状态：只打印状态，不拉起宿主、不进界面（没在跑由调用处用退出码 1 说话）。
 *
 * 问不到也是一个答复（`running: false` 加一句原因），不抛：这一档是给脚本判「在不在跑」的，一条
 * 抛出去的失败与「不在跑」在脚本那一侧长得一样，而它们要做的事不同。
 */
export async function readHostStatus(env: CliEnv): Promise<HostStatus> {
  const paths = pathsFor(env.aiZenDir);
  const url = env.serverUrl ?? readHostFile(paths.hostFile)?.url;
  if (url === undefined) {
    return { running: false, reason: t("没有发现文件：{hostFile}", { hostFile: paths.hostFile }) };
  }

  let token = env.serverToken;
  if (token === undefined) {
    if (!isLoopbackHost(url)) {
      return { running: false, reason: remoteTokenReason(url, paths.tokenFile) };
    }
    const local = localToken(paths.tokenFile);
    if (local === "") {
      return {
        running: false,
        reason: t("读不到本机令牌：{tokenFile}（这个数据根上还没有谁交付过令牌）", {
          tokenFile: paths.tokenFile,
        }),
      };
    }
    token = local;
  }

  let connected: ConnectedHostApi;
  try {
    connected = await connectHostApi(url, { token });
  } catch (error) {
    return { running: false, reason: sentenceOf(error) };
  }
  try {
    const handshake = await connected.api["host.initialize"].query();
    return {
      running: true,
      endpoint: url,
      host: {
        version: handshake.version,
        sdk: handshake.versions.sdk,
        core: handshake.versions.core,
      },
    };
  } catch (error) {
    return { running: false, reason: sentenceOf(error) };
  } finally {
    await connected.close();
  }
}

/**
 * 「宿主退出之后等它按新那一版回来」的结果，三档各对应一句不同的话。
 *
 * - `returned`：那一版回来了（`version` 就是它报的那一格）；
 * - `wrong-version`：它先不在过、之后又在了，但报的是另一版 —— 那一台的启动方式拉起的是别的；
 * - `never-returned`：等满上界也没看到目标那一版（没回来，或者一直还是旧那一版没退）。
 */
export type HostReturn =
  | { readonly kind: "returned"; readonly version: string }
  | { readonly kind: "wrong-version"; readonly version: string }
  | { readonly kind: "never-returned"; readonly waitedMs: number };

/** 等它回来的缺省上界：`npx` 首次要下包，慢网几分钟（与 `npm.ts` 那条 120s 是同量级的下一格） */
export const HOST_RETURN_TIMEOUT_MS = 180_000;
/** 隔多久问一次：一次探活就是一条 ws 连接，密了会把那一台淹在握手帧里 */
const HOST_RETURN_POLL_MS = 500;

export interface HostReturnOptions {
  /** 多久没等到算「没起来」。缺省 {@link HOST_RETURN_TIMEOUT_MS} */
  readonly timeoutMs?: number;
  /** 隔多久问一次。缺省 500ms */
  readonly pollMs?: number;
}

/**
 * 等宿主按目标版本回来：一遍遍问 {@link readHostStatus}，直到三档里的一档成立。
 *
 * 读的是同一个读数（`--server-status` 与 `/version` 也是它）：另写一份探活，就会出现「状态那边说
 * 在跑、这里说没回来」。
 *
 * `host.upgrade` 的退出排在答复之后（`host/lifecycle.ts` 的 `setImmediate`），所以刚拿到回执那一拍
 * 旧宿主还在、报的正是旧版本 —— 「连得上但版本不对」在它真的下去过之前不算「回来了但版本不对」，
 * 否则一次正常的升级会被报成拉起了另一版。
 */
export async function waitForHostReturn(
  env: CliEnv,
  target: string,
  options: HostReturnOptions = {},
): Promise<HostReturn> {
  const timeoutMs = options.timeoutMs ?? HOST_RETURN_TIMEOUT_MS;
  const pollMs = options.pollMs ?? HOST_RETURN_POLL_MS;
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  let sawDown = false;
  for (;;) {
    const status = await readHostStatus(env);
    if (status.running) {
      if (status.host.version === target) return { kind: "returned", version: status.host.version };
      if (sawDown) return { kind: "wrong-version", version: status.host.version };
    } else {
      sawDown = true;
    }
    const now = Date.now();
    if (now >= deadline) return { kind: "never-returned", waitedMs: now - startedAt };
    await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, deadline - now)));
  }
}

/** 失败那一句：`Error` 取原话，别的来路（抛了个字符串）也说得出来 */
function sentenceOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
