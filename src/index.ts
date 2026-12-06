#!/usr/bin/env node

process.env.NODE_ENV ||= "production";

process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") process.exit(0);
});

import { CliApp } from "./app.js";
import { failureText } from "./failure.js";

void new CliApp()
  .run()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    const message = failureText(error);
    process.stderr.write(`\n❌ Unexpected error: ${message}\n`);
    process.exitCode = 1;
  });
