/**
 * 宿主地址那一件小事的**唯一**实现处：形状对不对、归一成什么、是不是回环、以及「远端那一台没带令牌」
 * 那一句。
 *
 * 为什么单列一份：同一条地址要经过四个地方 —— `--server` 的早期校验（`env.ts` 的 `serverUrlError`，
 * 拼错当场退 2）、连上去那一刻（`server-client/connection.ts` 的 `openHost`）、`--server-status` 的读数
 * （`host-status.ts`）、以及「上次进的是哪个项目」那份记忆的键（`workspace.ts` 的 `workspaceHost`）。
 * 各判一次的结果不是报错，是**四份判据慢慢不一样**：某天多认一种写法（`wss://host/ai-zen`、
 * 裸 `10.0.0.5:8790`），只有一处认它，症状是「地址明明对，客户端说没有这条路」。
 *
 * 归一化的判据只有三条，都是终端上真会敲出来的写法：
 * - 没写 scheme 的按 `ws://` 读（`--server 10.0.0.5:8790` 是最自然的写法）；
 * - `http` / `https` 换成 `ws` / `wss`（同一台宿主，两种写法都有人写）；
 * - 其余的 scheme（`ftp://`、`file://`）当场说不行 —— 那不是能连的地址。
 *
 * 从不做什么：不探活、不猜端口、不补路径（宿主听在 `/`，写不写尾斜杠是用户的事，这里只去首尾空白）。
 */
import { t } from "./i18n/index.js";

/** 一条能连的宿主地址：`ws:` / `wss:` 开头，交给 WebSocket 的就是这一串 */
export function normalizeAddress(raw: string): string {
  const text = raw.trim();
  // 这一句不进词典：它说的是命令行那一格（`--server`）该填什么，两种语言里都只能是这一句
  // （`env.test.ts` 逐字钉着它）
  if (text === "")
    throw new Error("--server 需要一个地址（例：--server wss://example.com/ai-zen）");
  const withScheme = text.includes("://") ? text : `ws://${text}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw badAddress(raw);
  }
  const scheme = parsed.protocol.replace(/:$/, "");
  if (scheme === "http" || scheme === "ws") return swapScheme(parsed, "ws:");
  if (scheme === "https" || scheme === "wss") return swapScheme(parsed, "wss:");
  throw badAddress(raw);
}

/**
 * 只换 scheme，其余原样：`URL` 会顺手做几件这里不需要的事（补尾斜杠、把 `%20` 再编一遍），而这一串
 * 要同时当记忆文件的键与 WebSocket 的地址，改一个字符就是「记着的那一台认不出来了」。
 *
 * 裸主机后面那个尾斜杠是 `URL` 补的（`wss://example.com` 与 `wss://example.com/` 是同一台）：去掉
 * 它，屏幕上那一行与记忆里的键才与敲进去的那一串一致。
 */
function swapScheme(parsed: URL, scheme: string): string {
  const rest = parsed.href.slice(parsed.protocol.length);
  const bare =
    rest.endsWith("/") && parsed.search === "" && parsed.hash === "" ? rest.slice(0, -1) : rest;
  return `${scheme}${bare}`;
}

/**
 * 「这一格能不能当成一条宿主地址」：能就是 `null`，不能就是一句成品句子。
 *
 * 句子走词典（键即中文原文，TRD 附录 A.3）：这一句会出现在 `ai: …` 那一行上，是终端上给人读的话。
 */
export function addressProblem(raw: string): string | null {
  try {
    normalizeAddress(raw);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * 这条地址是不是指向本机。
 *
 * 判据只为一件事：令牌从哪儿来 —— 本机那一串放在同一个数据根的 `run/token.v2`，远端那一串只能由人
 * 交进来。读不出来的地址一律算远端：判成本机等于把本机那一串令牌寄给一个没读懂的地方。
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
 * 三个调用处（`host-status.ts` 的 `readHostStatus`、`server-client/connection.ts` 的 `openHost`、
 * 进界面那一档的连接门）取同一份：同一件事两处各拼一次，下次改措辞就只会改到一边。
 */
export function remoteTokenReason(url: string, tokenFile: string): string {
  return t(
    "远端宿主「{url}」要一串访问令牌：用 AI_ZEN_SERVER_TOKEN 给，或者在连接屏上填（本机数据根里那一串（{tokenFile}）与它无关）",
    { url, tokenFile },
  );
}

function badAddress(raw: string): Error {
  return new Error(t("env.badServerUrl", { endpoint: JSON.stringify(raw) }));
}
