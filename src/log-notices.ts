import type { LogRecord } from "@ai-zen/agents-logger";

export type LogNoticeLevel = "warn" | "error";

export type LogNoticeSink = (level: LogNoticeLevel, message: string) => void;

export const MAX_LOG_NOTICES = 20;

export const MAX_PENDING_NOTICES = 5;

export interface LogNoticesOptions {
  logFile: string | null;
}

export class LogNotices {
  private readonly logFile: string | null;
  private sink: LogNoticeSink | null = null;
  private delivered = 0;
  private capReported = false;
  private readonly seen = new Set<string>();
  private readonly pending: Array<{ level: LogNoticeLevel; message: string }> = [];

  constructor(options: LogNoticesOptions) {
    this.logFile = options.logFile;
  }

  record(record: LogRecord): void {
    if (record.level === "info") return;
    this.deliver(record.level, record.message);
  }

  setSink(sink: LogNoticeSink | null): void {
    this.sink = sink;
    if (sink === null) return;
    for (const item of this.pending.splice(0)) this.deliver(item.level, item.message);
  }

  private deliver(level: LogNoticeLevel, message: string): void {
    if (!message) return;
    if (this.sink === null) {
      this.pending.push({ level, message });
      if (this.pending.length > MAX_PENDING_NOTICES) this.pending.shift();
      return;
    }
    if (this.seen.has(message)) return;
    if (this.delivered >= MAX_LOG_NOTICES) {
      if (!this.capReported) {
        this.capReported = true;
        this.sink("warn", `More log notices suppressed — see ${this.logFile ?? "the CLI log"}`);
      }
      return;
    }
    this.seen.add(message);
    this.delivered += 1;
    this.sink(level, message);
  }
}
