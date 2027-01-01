import { spawn } from "node:child_process";

import { t } from "./i18n/index.js";

const NPM_TIMEOUT_MS = 120_000;

const WINDOWS = process.platform === "win32";

export type NpmCli = "npm" | "npx";

interface NpmResult {
  code: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

export type RunNpm = (cli: NpmCli, args: string[]) => Promise<NpmResult>;

interface SpawnPlan {
  readonly command: string;
  readonly args: readonly string[];
  readonly shell: boolean;
}

const CMD_SPECIAL = /[\s"&|<>^()]/;

function quoteCmdArg(arg: string): string {
  if (arg === "") return '""';
  if (!CMD_SPECIAL.test(arg)) return arg;
  let out = '"';
  let backslashes = 0;
  for (const ch of arg) {
    if (ch === "\\") {
      backslashes += 1;
      continue;
    }
    if (ch === '"') {
      out += "\\".repeat(backslashes * 2 + 1) + '"';
      backslashes = 0;
      continue;
    }
    out += "\\".repeat(backslashes) + ch;
    backslashes = 0;
  }
  return out + "\\".repeat(backslashes * 2) + '"';
}

// Windows 的 shell:true 只把 command 与 args 用空格拼起来，不补引号：含空格的参数会断成两截，这里自己拼好再交给 shell。
export function spawnPlanOf(cli: NpmCli, args: readonly string[], windows: boolean): SpawnPlan {
  if (!windows) return { command: cli, args, shell: false };
  const command = [`${cli}.cmd`, ...args].map(quoteCmdArg).join(" ");
  return { command, args: [], shell: true };
}

export function runNpm(cli: NpmCli, args: string[]): Promise<NpmResult> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const plan = spawnPlanOf(cli, args, WINDOWS);
    const child = spawn(plan.command, plan.args, {
      stdio: ["ignore", "pipe", "pipe"],
      ...(plan.shell ? { shell: true } : {}),
    });
    let stdout = "";
    let stderr = "";
    const done = (value: NpmResult): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve(value);
    };
    child.stdout?.on("data", (chunk: Buffer | string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr += chunk;
    });
    child.on("error", (error: Error) => done({ code: null, stdout, stderr, error: error.message }));
    child.on("close", (code) => done({ code, stdout, stderr }));
    timer = setTimeout(() => {
      child.kill("SIGKILL");
      done({
        code: null,
        stdout,
        stderr,
        error: t("npm.timeout", { cli, ms: NPM_TIMEOUT_MS }),
      });
    }, NPM_TIMEOUT_MS);
  });
}

export async function readDistTags(
  npm: RunNpm,
  pkg: string,
): Promise<Record<string, string> | undefined> {
  const result = await npm("npm", ["view", pkg, "dist-tags", "--json", "--prefer-online"]);
  if (result.code !== 0) return undefined;
  try {
    const parsed: unknown = JSON.parse(result.stdout);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const tags: Record<string, string> = {};
    for (const [tag, version] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof version === "string") tags[tag] = version;
    }
    return tags;
  } catch {
    return undefined;
  }
}
