/**
 * `ai` 的命令面：认参数、把这一趟的事实钉下来、七个分支各落一个出口。
 *
 * 这一个类是那个唯一的路由表（`mode.ts` 认参数、这里认动作）。参数怎么拼、终端怎么判、退出码怎么算，
 * 只有这里有一份：`0` 是成功，`1` 是跑起来之后的失败，`2` 是调用方式用错（强制进界面而终端不是 TTY、
 * `--server` 地址拼错、纯 stdio 既没有参数也没有管道输入）。`hook` 给了不认识的子命令落在 `1` ——
 * 那一步已经跑起来了，只是没成。
 *
 * 进界面那一支的码由 `runTui` 交回来（连不上宿主、起不来就是 1）：判两处就会有两处不一样 —— 屏幕
 * 上已经说完一句，退出码又换成另一个数。
 *
 * 对 `CliEnv` 只有一个主人：构造时把这一趟的 `aiZenDir` / `serverUrl` / `serverToken` 定下来，一边
 * `applyCliEnv()` 交给 `env.ts`，一边自己拿着它往下传（`cliEnv()` 与 `this.env` 是同一个对象）。接口、
 * 钩子、语言初始化、状态查询、进界面那一档都是构造参数，所以那一册用例既不必起进程，也不必抢终端。
 *
 * 没有日志层：旧版这一层造一个日志实例（`cli-log.ts`）再把它的 warn / error 转成本地通知
 * （`log-notices.ts`），那两份建在已经删掉的 `@ai-zen/agents-logger` 上，行为账里也没有对应的行。这一笔
 * 整条去掉，不留一个没人用的日志参数，也不自己造一条通知顶上：失败说在 stderr 上，成败由退出码说。
 *
 * 不在这里的事：stdio 那一档的实现（`stdio.ts`）、界面（`tui/`，且只许动态 import，见 `runTuiImpl`）。
 */
import { applyCliEnv, resolveCliEnv, serverUrlError, type CliEnv } from "./env.js";
import { readHostStatus, type HostStatus } from "./host-status.js";
import { installHook, uninstallHook } from "./hook.js";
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
  /**
   * 数据根。给了就钉成这一趟的数据根（用例与「换一份数据根看看」那类命令用，不必改进程环境变量），
   * 不给就看 `AI_ZEN_DIR`。
   */
  dataRoot?: string;
  /** 这一次在哪个目录上装配：透给 stdio 那一档的 `cwd`，不给就是进程的 `cwd()` */
  cwd?: string;
  /** stdio 那一档读 stdin 的写法：用例拿它喂一份假管道进来 */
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
    // 数据根只有一个主人：用例把它指到临时目录时钉的也是 `CliEnv` 那一格，不是另存一份
    this.env = deps.dataRoot === undefined ? resolved : { ...resolved, aiZenDir: deps.dataRoot };
    applyCliEnv(this.env);

    this.writeOut = deps.writeOut ?? ((text) => void process.stdout.write(text));
    this.writeErr = deps.writeErr ?? ((text) => void process.stderr.write(text));
    this.runStdioImpl = deps.runStdio ?? runStdio;
    this.runTuiImpl =
      deps.runTui ??
      (async (options) => {
        // React 按 `process.env.NODE_ENV` 在**运行期**选 dev / prod 构建 —— 它在产物里是外链，打包
        // 时选不了。dev 那一份在 ink 每帧渲染处漏内存：同条件实测 1400 帧 16.0 → 21.4 MB（gc 之后
        // 还在涨），prod 那一份 14.4 → 14.9 MB 持平；一屏开久了就是 1 GB 的堆被吃干净、V8 OOM。
        // `||=` 而不是 `=`：外面显式设了就听外面的。
        process.env.NODE_ENV ||= "production";
        // 这一句必须留在动态 import 上：入口的静态 import 图里不许出现 ink / react（`check:imports`
        // 那一门看的正是 `dist/index.js` 的静态边），改成静态 import 就等于把整个界面拖进入口的求值
        const { runTui } = await import("./tui/index.js");
        return runTui(options);
      });
    this.readStatusImpl = deps.readStatus ?? readHostStatus;
    this.installHookImpl = deps.installHook ?? installHook;
    this.uninstallHookImpl = deps.uninstallHook ?? uninstallHook;
    this.initLocaleImpl = deps.initLocale ?? (() => initLocale(this.writeErr));
    this.version = deps.version ?? CLI_VERSION;
    this.cwd = deps.cwd;
    this.readStdin = deps.readStdin;

    this.badServerUrl = needsHost(this.invocation) ? serverUrlError(this.env) : null;
  }

  /**
   * 走一趟，交回退出码（调用处拿它当 `process.exitCode`）。
   *
   * 不在这里 `process.exit()`：那样会把还没写完的 stdout 截掉，也会跳掉 stdio 那一档的收尾（关连接）。
   * 交回码、让事件循环自己空掉，两个出口都安全。
   */
  async run(): Promise<number> {
    if (this.badServerUrl) {
      this.writeErr(`ai: ${this.badServerUrl}\n`);
      return 2;
    }

    const invocation = this.invocation;
    switch (invocation.kind) {
      case "help":
        // 帮助是终端上给人读的文案，所以先认语言；`--version` 不认（那一行没有文案要翻译）
        await this.initLocaleImpl();
        this.writeOut(helpText(this.version));
        return 0;

      case "version":
        this.writeOut(`${this.version}\n`);
        return 0;

      case "server-status": {
        // `reason` 那一格是人读的句子（`host-status.ts` 那三句走词典），所以与帮助那一支一样先认语言：
        // 不认的话它永远落在默认那一档（英文），中文环境里也打英文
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
        this.writeErr(
          "ai: --tui requires an interactive terminal (stdin and stdout must be TTYs)\n",
        );
        return 2;
    }
  }

  /** stdio 那一档要的那几样：两处出口、数据根、装配目录、stdin 的读法 */
  private stdioDeps(): StdioDeps {
    return {
      writeOut: this.writeOut,
      // stdio 那一档交上来的是「一行」（它自带的写口会补换行，见 `stdio.ts` 的 `writeStderr`），而这一层
      // 这个写口接的是整句（本文件每一处都自己带 `\n`）：不补的话相邻两行会粘成一行
      writeErr: (line) => this.writeErr(line.endsWith("\n") ? line : `${line}\n`),
      dataRoot: this.env.aiZenDir,
      cwd: this.cwd,
      readStdin: this.readStdin,
      // `--server` / `AI_ZEN_SERVER_TOKEN` 与「记住的那一台」都在这一份上：一次性那条路也连得上远端
      env: this.env,
    };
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
