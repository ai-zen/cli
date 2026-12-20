#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { CliApp, type CliAppDeps } from "./app.js";
import type { TtyState } from "./mode.js";

process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") process.exitCode ??= 0;
});

interface LaunchDeps extends CliAppDeps {
  readonly interactive?: boolean;
}

export async function main(argv: readonly string[], deps: LaunchDeps = {}): Promise<number> {
  const { interactive, ...rest } = deps;
  const tty: TtyState =
    rest.tty ??
    (interactive === undefined
      ? { stdinIsTTY: process.stdin.isTTY === true, stdoutIsTTY: process.stdout.isTTY === true }
      : { stdinIsTTY: interactive, stdoutIsTTY: interactive });

  return new CliApp({ ...rest, argv: [...argv], tty }).run();
}

function runAsScript(): boolean {
  const script = process.argv[1];
  if (script === undefined) return false;
  try {
    return realpathSync(script) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (runAsScript()) {
  process.exitCode = await main(process.argv.slice(2));
}
