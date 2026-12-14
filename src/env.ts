import { join } from "node:path";
import { failureText } from "./failure.js";
import { t } from "./i18n/index.js";

export interface CliEnv {
  aiZenDir: string;
  serverUrl?: string;
  serverToken?: string;
}

export function resolveCliEnv(input: { env: NodeJS.ProcessEnv; serverUrlFlag?: string }): CliEnv {
  const { env, serverUrlFlag } = input;
  const aiZenDir = env.AI_ZEN_DIR || join(env.HOME || env.USERPROFILE || "", ".ai-zen");
  return {
    aiZenDir,
    serverUrl: serverUrlFlag !== undefined ? serverUrlFlag : nonBlank(env.AI_ZEN_SERVER_URL),
    serverToken: nonBlank(env.AI_ZEN_SERVER_TOKEN),
  };
}

let current: CliEnv | undefined;

export function applyCliEnv(env: CliEnv): void {
  current = env;
}

export function cliEnv(): CliEnv {
  if (!current) {
    throw new Error(
      "CliEnv 尚未设置：生产侧由 CliApp 在启动时设置，用例请使用 src/test-support/temp-dir.ts" +
        "（或直接调用 applyCliEnv()）。",
    );
  }
  return current;
}

export function serverUrlError(env: CliEnv): string | null {
  const raw = env.serverUrl;
  if (raw === undefined) return null;
  if (raw.trim() === "") {
    return "--server 需要一个地址（例：--server wss://example.com/ai-zen）";
  }
  try {
    assertHostAddress(raw);
    return null;
  } catch (error) {
    return failureText(error);
  }
}

/**
 * 这一格只判「能不能当成一条宿主地址」，不解析出 host 与 port。
 *
 * 为什么不 `new URL` 一次就算数：`URL` 认 `ftp://…`，而这一格要的是能连的那四种；没写
 * scheme 的 `10.0.0.5:8790` 是终端里最自然的写法，而 `URL` 会把它读成另一个 scheme。
 *
 * 原来这一步是连接层那个包里的 `parseAddress`（地址形状的唯一实现处），那个包已经删除，而
 * `--server` 这条路在今天的客户端里还没有落点（连接层只连本机那一台）。所以这里保留的只是
 * 「敲错了当场说」那一步，`--server` 有了落点之后，形状的判据应当收回连接层，只剩一处实现。
 */
function assertHostAddress(raw: string): void {
  const text = raw.trim();
  const withScheme = text.includes("://") ? text : `ws://${text}`;
  let scheme: string;
  try {
    scheme = new URL(withScheme).protocol.replace(/:$/, "");
  } catch {
    throw badAddress(raw);
  }
  if (scheme !== "ws" && scheme !== "wss" && scheme !== "http" && scheme !== "https") {
    throw badAddress(raw);
  }
}

function badAddress(raw: string): Error {
  return new Error(t("env.badServerUrl", { endpoint: JSON.stringify(raw) }));
}

function nonBlank(value: string | undefined): string | undefined {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? undefined : trimmed;
}
