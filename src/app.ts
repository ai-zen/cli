import { applyCliEnv, resolveCliEnv, serverUrlError, type CliEnv } from "./env.js";
import { readHostStatus, type HostStatus } from "./host-status.js";
import { installHook, uninstallHook, type HookDeps } from "./hook.js";
import { t } from "./i18n/index.js";
import { initLocale } from "./i18n/preferences.js";
import { resolveInvocation, type Invocation, type TtyState } from "./mode.js";
import { runStdio, type StdioDeps } from "./stdio.js";
import type { RunTuiOptions } from "./tui/index.js";
import { CLI_VERSION } from "./version.js";

export interface CliAppDeps {
  argv?: string[];
  env?: NodeJS.ProcessEnv;
  tty?: TtyState;
  writeOut?: (text: string) => void;
  writeErr?: (text: string) => void;
  runStdio?: (instruction: string, deps: StdioDeps) => Promise<number>;
  runTui?: (options: RunTuiOptions) => Promise<number>;
  readStatus?: (env: CliEnv) => Promise<HostStatus>;
  installHook?: () => Promise<void>;
  uninstallHook?: () => Promise<void>;
  initLocale?: () => Promise<unknown>;
  version?: string;
  dataRoot?: string;
  cwd?: string;
  readStdin?: () => Promise<string>;
}

export class CliApp {
  readonly invocation: Invocation;
  readonly env: CliEnv;
  readonly tty: TtyState;

  private readonly writeOut: (text: string) => void;
  private readonly writeErr: (text: string) => void;
  private readonly runStdioImpl: (instruction: string, deps: StdioDeps) => Promise<number>;
  private readonly runTuiImpl: (options: RunTuiOptions) => Promise<number>;
  private readonly readStatusImpl: (env: CliEnv) => Promise<HostStatus>;
  private readonly installHookImpl: () => Promise<void>;
  private readonly uninstallHookImpl: () => Promise<void>;
  private readonly initLocaleImpl: () => Promise<unknown>;
  private readonly version: string;
  private readonly cwd: string | undefined;
  private readonly readStdin: (() => Promise<string>) | undefined;
  private readonly badServerUrl: string | null;

  constructor(deps: CliAppDeps = {}) {
    const env = deps.env ?? process.env;
    this.tty = deps.tty ?? {
      stdinIsTTY: Boolean(process.stdin.isTTY),
      stdoutIsTTY: Boolean(process.stdout.isTTY),
    };
    this.invocation = resolveInvocation(deps.argv ?? process.argv.slice(2), this.tty);
    const resolved = resolveCliEnv({ env, serverUrlFlag: serverUrlFlagOf(this.invocation) });
    this.env = deps.dataRoot === undefined ? resolved : { ...resolved, aiZenDir: deps.dataRoot };
    applyCliEnv(this.env);

    this.writeOut = deps.writeOut ?? ((text) => void process.stdout.write(text));
    this.writeErr = deps.writeErr ?? ((text) => void process.stderr.write(text));
    this.runStdioImpl = deps.runStdio ?? runStdio;
    this.runTuiImpl =
      deps.runTui ??
      (async (options) => {
        process.env.NODE_ENV ||= "production";
        // 必须是动态 import：入口的静态 import 图里不能出现 ink / react（check:imports 会红）
        const { runTui } = await import("./tui/index.js");
        return runTui(options);
      });
    this.readStatusImpl = deps.readStatus ?? readHostStatus;
    this.installHookImpl = deps.installHook ?? (() => installHook(this.hookDeps()));
    this.uninstallHookImpl = deps.uninstallHook ?? (() => uninstallHook(this.hookDeps()));
    this.initLocaleImpl = deps.initLocale ?? (() => initLocale(this.writeErr));
    this.version = deps.version ?? CLI_VERSION;
    this.cwd = deps.cwd;
    this.readStdin = deps.readStdin;

    this.badServerUrl = addressProblemOf(this.invocation, this.env);
  }

  async run(): Promise<number> {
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
        await this.initLocaleImpl();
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
        await this.initLocaleImpl();
        return this.runStdioImpl(invocation.instruction, {
          ...this.stdioDeps(),
          save: invocation.save,
        });

      case "tui":
        return this.runTuiImpl({
          initialPrompt: invocation.initialPrompt,
          newSession: invocation.newSession,
          env: this.env,
        });

      case "tui-rejected":
        await this.initLocaleImpl();
        this.writeErr(`${t("cli.tuiRequiresTty")}\n`);
        return 2;
    }
  }

  private hookDeps(): HookDeps {
    return {
      log: (line) => this.writeOut(`${line}\n`),
      error: (line) => this.writeErr(`${line}\n`),
      exit: (code): never => process.exit(code),
    };
  }

  private stdioDeps(): StdioDeps {
    return {
      writeOut: this.writeOut,
      writeErr: (line) => this.writeErr(line.endsWith("\n") ? line : `${line}\n`),
      dataRoot: this.env.aiZenDir,
      cwd: this.cwd,
      readStdin: this.readStdin,
      env: this.env,
    };
  }
}

function needsHost(invocation: Invocation): boolean {
  return (
    invocation.kind === "stdio" || invocation.kind === "tui" || invocation.kind === "server-status"
  );
}

// `--server` 没跟值：命令本身写错了，哪一档都当场说；地址不合法是宿主那边的事，
// 只有把地址当必需品的管道那一档拦，进界面那一档交给连接屏
function addressProblemOf(invocation: Invocation, env: CliEnv): string | null {
  if (needsHost(invocation) && env.serverUrl === "") return serverUrlError(env);
  return invocation.kind === "stdio" ? serverUrlError(env) : null;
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
