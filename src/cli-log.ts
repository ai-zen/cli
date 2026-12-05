import {
  FileLogger,
  formatLine,
  type LogLevel,
  type LogRecord,
  type LogSink,
} from "@ai-zen/agents-logger";
import { join } from "node:path";

export const CLI_LOG_MAX_BYTES = 2 * 1024 * 1024;

export const CLI_LOG_MAX_FILES = 2;

export const CLI_LOG_SOURCE = "cli";

export function cliLogFile(dataRoot: string): string {
  return join(dataRoot, "logs", "cli", "cli.log");
}

export interface CliLogOptions {
  dataRoot: string;
  persist: boolean;
  writeErr: (text: string) => void;
  onRecord?: (record: LogRecord) => void;
}

export interface CliLog {
  readonly logger: LogSink;
  readonly filePath: string | null;
  close(): Promise<void>;
}

export function createCliLog(options: CliLogOptions): CliLog {
  if (!options.persist) {
    const write =
      (level: LogLevel) =>
      (message: string, detail?: unknown): void =>
        options.writeErr(
          formatLine(new Date().toISOString(), level, CLI_LOG_SOURCE, message, detail),
        );
    return {
      logger: { info: write("info"), warn: write("warn"), error: write("error") },
      filePath: null,
      close: async () => {},
    };
  }

  const file = cliLogFile(options.dataRoot);
  const logger = new FileLogger({
    file,
    maxBytes: CLI_LOG_MAX_BYTES,
    maxFiles: CLI_LOG_MAX_FILES,
    source: CLI_LOG_SOURCE,
    ...(options.onRecord === undefined ? {} : { onRecord: options.onRecord }),
  });
  return { logger, filePath: file, close: () => logger.close() };
}
