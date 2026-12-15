import { join } from "node:path";
import { addressProblem } from "./server-address.js";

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

/**
 * `--server` / `AI_ZEN_SERVER_URL` 那一格的早期校验：拼错了当场退 2，不进界面、不发一条请求。
 *
 * 判据不在这里：形状与归一化只在 `server-address.ts` 一处（它同时管连上去那一刻与记忆文件的键）。
 */
export function serverUrlError(env: CliEnv): string | null {
  const raw = env.serverUrl;
  if (raw === undefined) return null;
  return addressProblem(raw);
}

function nonBlank(value: string | undefined): string | undefined {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? undefined : trimmed;
}
