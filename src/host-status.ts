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
 *    （本机另一端口）读同一个数据根里的 `run/token.v2`，读不到说明这台机器上还没有谁交付过令牌。两件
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
 * 这条地址是不是指向本机。
 *
 * 判据只为一件事：令牌从哪儿来 —— 本机那一串放在同一个数据根的 `run/token.v2`，远端那一串只能由人
 * 交进来。**只此一处**：判据散在两处，某天多认一种写法就只剩一边认它。
 *
 * 没写 scheme 的地址按 `ws://` 读（`--server 127.0.0.1:8790` 是终端里最自然的写法）。读不出来的地址
 * 一律算远端：判成本机等于把本机那一串令牌寄给一个没读懂的地方。
 */
export function isLoopbackHost(address: string): boolean {
  const text = address.trim();
  let hostname: string;
  try {
    hostname = new URL(text.includes("://") ? text : `ws://${text}`).hostname;
  } catch {
    return false;
  }
  const host = hostname.replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "::1" || host.startsWith("127.");
}

/**
 * 「远端那一台、这一趟没带令牌」那一句。
 *
 * 两个调用处（这一册的 `readHostStatus` 与进界面那一档的连接门 `tui/connection-gate.ts`）取同一份：
 * 同一件事两个地方各拼一次，下次改措辞就只会改到一边 —— 而屏幕上两处说的本来是同一件事。词条也只有
 * 一条（键即中文原文，那句里带标点与变量，两处各写一遍字面量时改一边漏一边不会报错）。
 */
export function remoteTokenReason(url: string, tokenFile: string): string {
  return t(
    "远端宿主「{url}」的令牌要从 AI_ZEN_SERVER_TOKEN 给：它不在本机，本机数据根里那一串（{tokenFile}）与它无关",
    { url, tokenFile },
  );
}

/** 失败那一句：`Error` 取原话，别的来路（抛了个字符串）也说得出来 */
function sentenceOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
