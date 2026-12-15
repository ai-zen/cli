/**
 * 「上次连的是哪一台」：一份连接记忆的读、写与三档来路（显式地址 > 记住的那一台 > 本机）。
 *
 * 落在 `<数据根>/cli/connection.json` —— 与 `last-session.json` / `last-workspace.json` 同一个目录、
 * 同一套写法（`local-memory.ts` 的读三档 + 合并写回，一处实现）。落在 `cli/` 下而不是数据根下：根下
 * （`config.json` / `agents/` / `run/` / 库）全是宿主的事实，客户端往里写东西会模糊那条边界。
 *
 * 记的是三样：`mode`（本机 / 远端）、远端的地址、以及**令牌要不要**
 * （`rememberToken`）。令牌落不落盘由用户答 —— 旧版 `settings.ts` 就是把它做成一个选择而不是默认，
 * 这里照旧：`rememberToken` 为「不记」时文件里一个令牌字符都没有（{@link saveConnection} 会把记着的
 * 那一格删掉，不是留着不管）。为什么这个选择必须问：那一串是这台宿主对外的唯一凭据，把它写进
 * 一个明文 json 是用户该知道的事，不该由客户端替他决定。
 *
 * 三条保证：
 *
 * 1. **显式来的压过记住的**：`--server` / `AI_ZEN_SERVER_URL` 给了地址就是那一台（地址与
 *    `AI_ZEN_SERVER_TOKEN` 成对覆盖），记住的那一份此时不参与 —— 否则「我这一趟指定了另一台」会被
 *    上一次的记忆改掉，而屏幕上什么都不会说；
 * 2. **没记过就是 `{ mode: "local" }`**：不给地址、也没有记住的那一份，就是本机那一台（发现文件 +
 *    `v2/run/token`），不需要先跑一遍连接屏。一次都没连过的人敲 `ai` 应当直接进本机，旧版那一格
 *    「首次启动先进连接屏」建在「本机也可能连不上」上，而本机那一台是拉起就能连的；
 * 3. **写不进去只说一句，不改行为**：记忆文件坏了 / 写不了，`warn` 上说一句，这一次连接照旧 ——
 *    记不住的后果只是「下次要再选一次」。
 *
 * 从不做什么：不读令牌文件（本机那一串由 `openHost` 读，它知道数据根）、不换地址、不把地址里的
 * 凭据写进日志（`userinfo` 那一格没人读，也不写回）。
 */
import { join } from "node:path";

import { pathsFor } from "@ai-zen/agents-sdk/host";

import type { CliEnv } from "./env.js";
import { patchMemoryFile, readMemoryFile } from "./local-memory.js";
import { normalizeAddress } from "./server-address.js";

/** 连哪儿：本机（发现文件 + 本机令牌）还是按地址连的那一台 */
export type ConnectMode = "local" | "remote";

/**
 * 这一趟要连的那一台。
 *
 * `remote` 时 `token` 可以缺：回环地址会回落到本机那一串（判据在 `openHost`），远端那一台缺了它
 * 连不上 —— 那句话说在 `openHost` 里，不在这里判，因为「缺令牌」与「连不上」在屏幕上不是同一件事。
 */
export type ConnectPlan =
  | { readonly mode: "local" }
  | { readonly mode: "remote"; readonly url: string; readonly token?: string };

/** 落盘的那一份：上次连的是哪一台，以及令牌要不要跟着记 */
export type StoredConnection =
  | { readonly mode: "local" }
  | {
      readonly mode: "remote";
      /** 归一化过的地址（`ws://…`）：它也是「上次进的是哪个项目」那份记忆里的键 */
      readonly url: string;
      /** 用户答过的那一句「记住密码」 */
      readonly rememberToken: boolean;
      /** 只有「记住」才有：那一串令牌本身 */
      readonly token?: string;
    };

/** 落点：`<数据根>/v2/cli/connection.json`（位置由 SDK 的 `pathsFor` 给，这一层不自己拼） */
export function connectionFile(env: CliEnv): string {
  return join(pathsFor(env.aiZenDir).cliDir, "connection.json");
}

/**
 * 读记住的那一份：文件不在 / 坏了 / 认不出来，都是 `null`（与「没记过」同一个处置）。
 *
 * `remote` 却没有地址、或者地址读不出形状，也算认不出来：那多半是手改坏了，照它去连只会得到一句
 * 「连不上」而不是「去看看那个文件」。
 */
export async function readConnection(
  env: CliEnv,
  warn: (line: string) => void,
): Promise<StoredConnection | null> {
  const path = connectionFile(env);
  const read = await readMemoryFile(path, warn);
  if (read.kind !== "value") return null;
  // 文件在、也读成了一张表，但里面那几格认不出来（手改坏了、别的版本写的）：报一句，按没记过继续 ——
  // 不报的话症状是「上次连的那一台怎么没了」，而盘上那个文件看着好好的
  const unusable = (why: string): null => {
    warn(`读不了 ${path}：${why}（按「上次没连过」继续，文件原样不动）`);
    return null;
  };
  const mode = read.entries["mode"];
  if (mode !== "local" && mode !== "remote") return unusable("mode 那一格只能是 local 或 remote");
  if (mode === "local") return { mode: "local" };

  const url = textOf(read.entries["url"]);
  if (url === undefined) return unusable("选了远端却没记地址");
  let normalized: string;
  try {
    normalized = normalizeAddress(url);
  } catch {
    return unusable(`记着的地址不是一条能连的宿主地址：${url}`);
  }
  const token = textOf(read.entries["token"]);
  const rememberToken = read.entries["rememberToken"] === "yes";
  return {
    mode: "remote",
    url: normalized,
    rememberToken,
    ...(rememberToken && token !== undefined ? { token } : {}),
  };
}

/**
 * 写回那一份（合并写，不认识的键原样留着）。
 *
 * 「不记令牌」不是把 `rememberToken` 改成 `no` 就完事：记着的那一串必须从文件里**删掉** —— 只改旗标
 * 的话，明文还躺在那份文件里，而用户以为他说了不记。
 */
export async function saveConnection(
  env: CliEnv,
  plan: ConnectPlan,
  rememberToken: boolean,
  warn: (line: string) => void,
): Promise<void> {
  const patch: Record<string, string | undefined> =
    plan.mode === "local"
      ? { mode: "local", url: undefined, rememberToken: undefined, token: undefined }
      : {
          mode: "remote",
          url: plan.url,
          rememberToken: rememberToken ? "yes" : "no",
          token: rememberToken ? plan.token : undefined,
        };
  await patchMemoryFile(
    connectionFile(env),
    patch,
    warn,
    plan.mode === "remote" ? "下次连那一台时要再填一次地址与令牌" : "下次进来时要再选一次连哪一台",
  );
}

/**
 * 显式地址那一档（`--server` / `AI_ZEN_SERVER_URL`）。没有地址就是 `null` —— 那一趟的地址来自记住的
 * 那一份或者本机，不归这里管。
 *
 * 令牌只有 `AI_ZEN_SERVER_TOKEN` 给：那一串不写在命令行上（argv 会进 `ps` 与 shell 历史）。
 */
export function planFromAddress(
  serverUrl: string | undefined,
  serverToken: string | undefined,
): ConnectPlan | null {
  if (serverUrl === undefined) return null;
  return {
    mode: "remote",
    url: normalizeAddress(serverUrl),
    ...(serverToken === undefined ? {} : { token: serverToken }),
  };
}

/** 显式地址那一档，取自这一趟的事实（`planFromAddress` 的薄皮：`CliEnv` 上那两格就是它） */
export function planFromEnv(env: CliEnv): ConnectPlan | null {
  return planFromAddress(env.serverUrl, env.serverToken);
}

/**
 * 这一趟连哪儿：显式地址 → 记住的那一台 → 本机。
 *
 * 记住的是 `local` 时也走本机（那就是上次那一台，且本机不需要地址与令牌）。`saveConnection` 记下的
 * `local` 与没记过在本层是同一件事，区别只在下次还要不要给连接屏预填。
 */
export async function resolveConnectPlan(
  env: CliEnv,
  warn: (line: string) => void,
): Promise<ConnectPlan> {
  const explicit = planFromEnv(env);
  if (explicit !== null) return explicit;
  const stored = await readConnection(env, warn);
  if (stored === null || stored.mode === "local") return { mode: "local" };
  return {
    mode: "remote",
    url: stored.url,
    ...(stored.token === undefined ? {} : { token: stored.token }),
  };
}

/** 记忆文件里的一格：非空字符串才算有值，其余（缺、空串、别的类型）都算没有 */
function textOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text === "" ? undefined : text;
}
