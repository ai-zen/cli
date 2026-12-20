import { t } from "./i18n/index.js";

export function normalizeAddress(raw: string): string {
  const text = raw.trim();
  if (text === "")
    throw new Error("--server 需要一个地址（示例：--server wss://example.com/ai-zen）");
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

// 只换 scheme，其余原样：别用 URL 重排（补尾斜杠、重编码）—— 这串同时是记忆文件的键
function swapScheme(parsed: URL, scheme: string): string {
  const rest = parsed.href.slice(parsed.protocol.length);
  const bare =
    rest.endsWith("/") && parsed.search === "" && parsed.hash === "" ? rest.slice(0, -1) : rest;
  return `${scheme}${bare}`;
}

export function addressProblem(raw: string): string | null {
  try {
    normalizeAddress(raw);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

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

export function remoteTokenReason(url: string, tokenFile: string): string {
  return t(
    "远端宿主「{url}」需要访问令牌：请设置 AI_ZEN_SERVER_TOKEN，或在连接屏中输入（本机数据根中的令牌（{tokenFile}）与该宿主无关）",
    { url, tokenFile },
  );
}

function badAddress(raw: string): Error {
  return new Error(t("env.badServerUrl", { endpoint: JSON.stringify(raw) }));
}
