import { spawn } from "node:child_process";

const NPM_TIMEOUT_MS = 120_000;

const WINDOWS = process.platform === "win32";

export type NpmCli = "npm" | "npx";

export interface NpmResult {
  code: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

export type RunNpm = (cli: NpmCli, args: string[]) => Promise<NpmResult>;

export function runNpm(cli: NpmCli, args: string[]): Promise<NpmResult> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const child = spawn(WINDOWS ? `${cli}.cmd` : cli, args, {
      stdio: ["ignore", "pipe", "pipe"],
      ...(WINDOWS ? { shell: true } : {}),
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
      done({ code: null, stdout, stderr, error: `${cli} 超时（${NPM_TIMEOUT_MS}ms 没有返回）` });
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
