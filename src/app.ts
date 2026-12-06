import { createCliLog, cliLogFile, type CliLog, type CliLogOptions } from "./cli-log.js";
import { readHostStatus, type HostStatus } from "./connection.js";
import { applyCliEnv, resolveCliEnv, serverUrlError, type CliEnv } from "./env.js";
import { installHook, uninstallHook } from "./hook.js";
import { t } from "./i18n/index.js";
import { initLocale } from "./i18n/preferences.js";
import { LogNotices } from "./log-notices.js";
import { resolveInvocation, type Invocation, type TtyState } from "./mode.js";
import { runStdio, type StdioRunOptions } from "./stdio.js";
import type { RunTuiOptions } from "./tui/index.js";
import { CLI_VERSION } from "./version.js";

export interface CliAppDeps {
  argv?: string[];
  env?: NodeJS.ProcessEnv;
  tty?: TtyState;
  writeOut?: (text: string) => void;
  writeErr?: (text: string) => void;
  runStdio?: (options: StdioRunOptions) => Promise<number>;
  runTui?: (options: RunTuiOptions) => Promise<void>;
  readStatus?: (env: CliEnv) => Promise<HostStatus>;
  installHook?: () => Promise<void>;
  uninstallHook?: () => Promise<void>;
  initLocale?: () => Promise<unknown>;
  createLog?: (options: CliLogOptions) => CliLog;
  version?: string;
}

export class CliApp {
  readonly invocation: Invocation;
  readonly env: CliEnv;
  readonly tty: TtyState;

  private readonly writeOut: (text: string) => void;
  private readonly writeErr: (text: string) => void;
  private readonly runStdioImpl: (options: StdioRunOptions) => Promise<number>;
  private readonly runTuiImpl: (options: RunTuiOptions) => Promise<void>;
  private readonly readStatusImpl: (env: CliEnv) => Promise<HostStatus>;
  private readonly installHookImpl: () => Promise<void>;
  private readonly uninstallHookImpl: () => Promise<void>;
  private readonly initLocaleImpl: () => Promise<unknown>;
  private readonly createLog: (options: CliLogOptions) => CliLog;
  private readonly version: string;
  private cliLog: CliLog | null = null;
  private noticeRelay: LogNotices | null = null;
  private readonly badServerUrl: string | null;

  constructor(deps: CliAppDeps = {}) {
    const env = deps.env ?? process.env;
    this.tty = deps.tty ?? {
      stdinIsTTY: Boolean(process.stdin.isTTY),
      stdoutIsTTY: Boolean(process.stdout.isTTY),
    };
    this.invocation = resolveInvocation(deps.argv ?? process.argv.slice(2), this.tty);
    this.env = resolveCliEnv({ env, serverUrlFlag: serverUrlFlagOf(this.invocation) });
    applyCliEnv(this.env);

    this.writeOut = deps.writeOut ?? ((text) => void process.stdout.write(text));
    this.writeErr = deps.writeErr ?? ((text) => void process.stderr.write(text));
    this.runStdioImpl = deps.runStdio ?? runStdio;
    this.runTuiImpl =
      deps.runTui ??
      (async (options) => {
        const { runTui } = await import("./tui/index.js");
        await runTui(options);
      });
    this.readStatusImpl = deps.readStatus ?? readHostStatus;
    this.installHookImpl = deps.installHook ?? installHook;
    this.uninstallHookImpl = deps.uninstallHook ?? uninstallHook;
    this.initLocaleImpl = deps.initLocale ?? (() => initLocale(this.log.logger));
    this.createLog = deps.createLog ?? createCliLog;
    this.version = deps.version ?? CLI_VERSION;

    this.badServerUrl = needsHost(this.invocation) ? serverUrlError(this.env) : null;
  }

  private get log(): CliLog {
    if (this.cliLog === null) {
      throw new Error("`cliLog` 尚未创建：由 CliApp.run() 在开头创建（见 cli-log.ts）");
    }
    return this.cliLog;
  }

  private openLog(): CliLog {
    if (this.cliLog === null) {
      const persist = this.invocation.kind !== "stdio";
      const relay = new LogNotices({
        logFile: persist ? cliLogFile(this.env.aiZenDir) : null,
      });
      this.cliLog = this.createLog({
        dataRoot: this.env.aiZenDir,
        persist,
        writeErr: this.writeErr,
        onRecord: (record) => relay.record(record),
      });
      this.noticeRelay = relay;
    }
    return this.cliLog;
  }

  async closeLog(): Promise<void> {
    if (this.cliLog === null) return;
    await this.log.close();
  }

  get logNotices(): LogNotices {
    if (this.noticeRelay === null) {
      throw new Error("`noticeRelay` 尚未创建：由 CliApp.run() 在开头与日志一起创建（见 app.ts）");
    }
    return this.noticeRelay;
  }

  async run(): Promise<number> {
    this.openLog();
    try {
      return await this.route();
    } finally {
      await this.closeLog();
    }
  }

  private async route(): Promise<number> {
    if (this.badServerUrl) {
      this.writeErr(`ai: ${this.badServerUrl}\n`);
      return 2;
    }

    const invocation = this.invocation;
    switch (invocation.kind) {
      case "help":
        await this.initLocaleImpl();
        this.writeOut(helpText(this.version));
        return 0;

      case "version":
        this.writeOut(`${this.version}\n`);
        return 0;

      case "server-status": {
        const status = await this.readStatusImpl(this.env);
        this.writeOut(`${JSON.stringify(status, null, 2)}\n`);
        return status.running ? 0 : 1;
      }

      case "hook":
        await this.initLocaleImpl();
        if (invocation.action === "install") {
          await this.installHookImpl();
          return 0;
        }
        if (invocation.action === "uninstall") {
          await this.uninstallHookImpl();
          return 0;
        }
        if (invocation.invalidAction) {
          this.writeErr(`${t("cli.hookUnknownAction", { action: invocation.invalidAction })}\n`);
          this.writeErr(`${t("cli.hookUsage")}\n`);
          return 1;
        }
        this.writeOut(`${t("cli.hookUsage")}\n`);
        return 0;

      case "stdio":
        return this.runStdioImpl({
          instruction: invocation.instruction,
          save: invocation.save,
          env: this.env,
          logger: this.log.logger,
        });

      case "tui":
        await this.runTuiImpl({
          initialPrompt: invocation.initialPrompt,
          newSession: invocation.newSession,
          env: this.env,
          logger: this.log.logger,
          logNotices: this.logNotices,
        });
        return 0;

      case "tui-rejected":
        this.writeErr(
          "ai: --tui requires an interactive terminal (stdin and stdout must be TTYs)\n",
        );
        return 2;
    }
  }
}

function needsHost(invocation: Invocation): boolean {
  return (
    invocation.kind === "stdio" || invocation.kind === "tui" || invocation.kind === "server-status"
  );
}

function serverUrlFlagOf(invocation: Invocation): string | undefined {
  return needsHost(invocation) && "serverUrl" in invocation ? invocation.serverUrl : undefined;
}

function helpText(version: string): string {
  return (
    [
      t("cli.help.title", { version }),
      t("cli.help.usage"),
      t("cli.help.options"),
      t("cli.help.notes"),
    ].join("\n") + "\n"
  );
}
