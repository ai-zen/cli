import { resolveDataRoot } from "@ai-zen/agents-sdk";
import { addressProblem } from "./server-address.js";

export interface CliEnv {
  aiZenDir: string;
  serverUrl?: string;
  serverToken?: string;
}

export function resolveCliEnv(input: { env: NodeJS.ProcessEnv; serverUrlFlag?: string }): CliEnv {
  const { env, serverUrlFlag } = input;
  const aiZenDir = resolveDataRoot(env);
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
      "CliEnv is not set: production code sets it from CliApp at startup; tests should use src/test-support/temp-dir.ts (or call applyCliEnv() directly)",
    );
  }
  return current;
}

export function serverUrlError(env: CliEnv): string | null {
  const raw = env.serverUrl;
  if (raw === undefined) return null;
  return addressProblem(raw);
}

function nonBlank(value: string | undefined): string | undefined {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? undefined : trimmed;
}
