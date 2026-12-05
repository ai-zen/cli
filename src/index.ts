#!/usr/bin/env node

process.env.NODE_ENV ||= "production";

process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") process.exit(0);
});

import { CliApp } from "./app.js";

void new CliApp()
  .run()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`\n❌ Unexpected error: ${message}\n`);
    process.exitCode = 1;
  });
