/**
 * `ai` 的命令面：认参数、把这一趟的事实钉下来、七个分支各落一个出口。
 *
 * 这一个类是那个唯一的路由表（`mode.ts` 认参数、这里认动作）。参数怎么拼、终端怎么判、退出码怎么算，
 * 只有这里有一份：`0` 是成功，`1` 是跑起来之后的失败，`2` 是调用方式用错（强制进界面而终端不是 TTY、
 * `--server` 地址拼错、纯 stdio 既没有参数也没有管道输入）。`hook` 给了不认识的子命令落在 `1` ——
 * 那一步已经跑起来了，只是没成。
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
import { pathsFor } from "@ai-zen/agents-sdk/host";
import {
  connectHostApi,
  localToken,
  readHostFile,
  type ConnectedHostApi,
} from "@ai-zen/agents-sdk/server-client";

import { applyCliEnv, resolveCliEnv, serverUrlError, type CliEnv } from "./env.js";
import { installHook, uninstallHook } from "./hook.js";
import { t } from "./i18n/index.js";
import { initLocale } from "./i18n/preferences.js";
import { resolveInvocation, type Invocation, type TtyState } from "./mode.js";
import { runStdio, type StdioDeps } from "./stdio.js";
import type { RunTuiOptions } from "./tui/index.js";
import { CLI_VERSION } from "./version.js";

/**
 * 宿主状态：在跑就是它的地址与它自报的版本，不在跑就是一句原因。
 *
 * 打印出去的是这一份本身（JSON），所以它只放脚本能据以分支的格，不放句子以外的修饰。
 */
export type HostStatus =
  | {
      readonly running: true;
      readonly endpoint: string;
      readonly host: { readonly version: string };
    }
  | { readonly running: false; readonly reason: string };

/**
 * 问一次宿主状态：只打印状态，不拉起宿主、不进界面（没在跑由调用处用退出码 1 说话）。
 *
 * 这一格住在这个文件里，不在 `server-client/connection.ts`：那一份只管「连上这一台」，连不上就抛；
 * 而这一档要的是「问一句在不在」，问不到也是一个答复（`running: false` 加一句原因）。
 *
 * 三条路各说各的：
 *
 * 1. **地址**：给了 `--server` 就是那一台（本机的发现文件与它无关）；没给就读本机的发现文件。这里不
 *    走 `ensureHost`：那一趟在找不到的时候会拉起一台宿主，而这一档的判据正是不拉起它。
 * 2. **令牌**：`connectHostApi` 的 `options.token` 必给。本机那一串由 SDK 从同一个数据根的
 *    `run/token.v2` 读出来（`localToken`），远端那一串由人经 `AI_ZEN_SERVER_TOKEN` 交进来。两处都拿
 *    不到时明说拿不到：空串交给连接层是拿一串一定被拒的令牌去敲门，宿主那一侧回的是「令牌不对」，
 *    把人指到一个不存在的问题上。
 * 3. **在不在跑**：探活是 `host.initialize`（旧版那一格 `host.version` 已经不在过程表上）。它回的那
 *    一帧里 `version` 与旧的一格同值，所以「在跑的那一台是哪一版」读的还是这一格。
 */
export async function readHostStatus(env: CliEnv): Promise<HostStatus> {
  const paths = pathsFor(env.aiZenDir);
  const url = env.serverUrl ?? readHostFile(paths.hostFile)?.url;
  if (url === undefined) return { running: false, reason: `没有发现文件：${paths.hostFile}` };

  const token = env.serverToken ?? localToken(paths.tokenFile);
  if (token === "") {
    return {
      running: false,
      reason: `读不到令牌：${paths.tokenFile}（这个数据根上还没有谁交付过本机令牌）`,
    };
  }

  let connected: ConnectedHostApi;
  try {
    connected = await connectHostApi(url, { token });
  } catch (error) {
    return { running: false, reason: sentenceOf(error) };
  }
  try {
    const handshake = await connected.api["host.initialize"].query();
    return { running: true, endpoint: url, host: { version: handshake.version } };
  } catch (error) {
    return { running: false, reason: sentenceOf(error) };
  } finally {
    await connected.close();
  }
}

export interface CliAppDeps {
  argv?: string[];
  env?: NodeJS.ProcessEnv;
  tty?: TtyState;
  writeOut?: (text: string) => void;
  writeErr?: (text: string) => void;
  runStdio?: (instruction: string, deps: StdioDeps) => Promise<number>;
  runTui?: (options: RunTuiOptions) => Promise<void>;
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
  private readonly runTuiImpl: (options: RunTuiOptions) => Promise<void>;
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
        // 这一句必须留在动态 import 上：入口的静态 import 图里不许出现 ink / react（`check:imports`
        // 那一门看的正是 `dist/index.js` 的静态边），改成静态 import 就等于把整个界面拖进入口的求值
        const { runTui } = await import("./tui/index.js");
        await runTui(options);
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
        if (invocation.save) {
          this.writeErr(`${SAVE_NOT_WIRED}\n`);
          return 1;
        }
        return this.runStdioImpl(invocation.instruction, this.stdioDeps());

      case "tui":
        await this.runTuiImpl({
          initialPrompt: invocation.initialPrompt,
          newSession: invocation.newSession,
          env: this.env,
        });
        return 0;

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
      writeErr: this.writeErr,
      dataRoot: this.env.aiZenDir,
      cwd: this.cwd,
      readStdin: this.readStdin,
    };
  }
}

/**
 * `--save` 那一档今天没有落点：把一次性调用存成一段会话，那一趟的实现住在 `stdio.ts`（行为账 10.7），
 * 而那一份今天只做「一句话进去、一段正文出来」。这里明说没接上，并且不把这一趟发出去：用户要的是
 * 一段存下来的会话，只给正文而存档悄悄没成，比拒绝更坏。
 */
const SAVE_NOT_WIRED =
  "ai: --save 今天还没有落点：一次性调用存成会话那一路还没接进 stdio，这一次没有发出去，也没有存档。";

function needsHost(invocation: Invocation): boolean {
  return (
    invocation.kind === "stdio" || invocation.kind === "tui" || invocation.kind === "server-status"
  );
}

function serverUrlFlagOf(invocation: Invocation): string | undefined {
  return needsHost(invocation) && "serverUrl" in invocation ? invocation.serverUrl : undefined;
}

/** 失败那一句：`Error` 取原话，别的来路（抛了个字符串）也说得出来 */
function sentenceOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * `-p` 那一行。新版的参数面用 `-p` / `--print` 点名那一句指令，而 `cli.help.options` 那两册文案按旧
 * 命令行（只有位置参数）写成，还没有这一格。它属于那一册：补进去之后删掉这一行。
 */
const PRINT_OPTION =
  "  -p, --print <prompt>            Ask one question in pure stdio mode; the answer goes to stdout";

function helpText(version: string): string {
  return (
    [
      t("cli.help.title", { version }),
      t("cli.help.usage"),
      t("cli.help.options"),
      PRINT_OPTION,
      t("cli.help.notes"),
    ].join("\n") + "\n"
  );
}
