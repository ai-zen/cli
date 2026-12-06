import { join } from "node:path";
import { parseAddress } from "./server-client/index.js";
import { failureText } from "./failure.js";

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
    parseAddress(raw);
    return null;
  } catch (error) {
    return failureText(error);
  }
}

function nonBlank(value: string | undefined): string | undefined {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? undefined : trimmed;
}
