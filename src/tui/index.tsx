/**
 * 进界面那一档（`ai` 不带参数、`ai --tui`）：把整条启动链串起来，然后把终端交给主屏。
 *
 * 这一条链的次序是行为账里的（旧版 `runTui` 逐段列得很清楚），今天照同一个次序写，每一段的落点换了：
 *
 * 1. **认语言**（`initLocale`）与按键调试的钩子（`keyDebugStart`）先跑：界面上的每一句话都按语言渲染；
 * 2. **连上宿主**（`settleConnection`）—— 发现、拉起、读令牌、连上全在 `openHost` 里（`server-client/*`）。
 *    不成就是一句成品句子，写到 stderr 上退出：那一句是宿主那一句或者本机这一句，不是「连接失败」；
 * 3. **把语言同步给宿主**（`syncLocaleToHost`：方向只有客户端 → 宿主）；
 * 4. **会话登记表**（`SessionRegistry`）：一段会话一条流，「谁开着、谁没了」在那一层；
 * 5. **进项目**（`enterWorkspace`：本机这一台用当前目录，登记过就复用）与**两份记忆**里那一份
 *    （`last-workspace.json` 由 `enterWorkspace` 自己记）；
 * 6. **认助手**（`resolveTarget`：配置里的默认助手；一条都没有、或者没有默认，两句话不同）；
 * 7. **配没配好**（`ensureBootCredential`）：没有模型、或者这一条模型用的端点没有密钥，就摆出配置
 *    向导的上手那一屏；保存后重读配置再往下走，用户取消（没改动）就退出，不进界面。这一判据排在
 *    开会话之前 —— 模型是装配期解析的，排在它之后的话首启那一下先抛的是宿主那一句；
 * 8. **开那一段**（`sessions.open`：`session.open` 一次给整行 + 消息 + 排队区，不叫醒）；
 * 9. **上屏**（`runChat`）：一次 mount 一屏，退出值决定下一屏还是收摊。
 *
 * 三件旧版有、今天没有的东西：`readConnectPlan` / `saveConnectPlan` 那一份（`<数据根>/cli/connection.json`）
 * —— 远端那一条面整块没有，本机那一台由 `openHost` 自己发现；`connection-gate` 上那两块屏（连接屏、
 * 下载进度屏）；`logNotices`（`@ai-zen/agents-logger` 已经不在仓库里，行为账里也没有它对应的行）。
 * 于是本机那些话（`warn`）直接写 stderr：进界面之前它是唯一说得清的地方，进了界面之后它会划过一帧
 * —— 这一条记在答复里当开口项，不自己造一层「日志转通知」把旧行为糊回来。
 *
 * ## 退出码
 *
 * 这一档交回一个退出码（`app.ts` 把它原样交出去，不自己再判一次）：**连不上宿主、或者起不来（进不了项目、
 * 认不出助手）是 1**，其余是 0。为什么回码：这一档连不上时屏幕上只有一句 stderr，脚本看不到任何别的
 * 痕迹 —— 不给码，`ai` 连不上宿主的那一夜，外面看到的是一次成功退出。
 *
 * 不计入失败的两件：在配置向导里取消（那是用户的选择）、会话中途被宿主关门（那一句已经是成品句子，见下面
 * `host-closed`）。
 *
 * **`await import("./tui/index.js")` 必须留在动态 import 上**（在 `app.ts` 里）：`pnpm check:imports` 量的
 * 就是「入口的静态 import 图里不许出现 `ink` / `react` / `./tui/`」。这个文件自己就是那一条边之后的
 * 世界，它 import ink 是对的。
 */
import { render, type Instance } from "ink";

import { agentListOf } from "../agents-store.js";
import { preferencesOf, readConfig as readSettingsConfig, readViewMode } from "../settings.js";
import type { CliEnv } from "../env.js";
import { failureText } from "../failure.js";
import { initLocale, syncLocaleToHost } from "../i18n/preferences.js";
import { t } from "../i18n/index.js";
import { SessionRegistry } from "../sessions-registry.js";
import { enterWorkspace, rememberWorkspace, workspaceHost } from "../workspace.js";
import type { WorkspaceHost, WorkspaceSnapshot } from "../workspace.js";
import type { HostHandles } from "../server-client/index.js";
import type { AgentNS } from "@ai-zen/agents-core";
import { ensureBootCredential, type BootCredential } from "./boot-credential.js";
import { settleConnection } from "./connection-gate.js";
import { keyDebugStart } from "./key-debug.js";
import { disableMouseTracking, enableMouseTracking } from "./mouse.js";
import { quietCursor } from "./cursor-quiet.js";
import { queryTerminalBackground } from "./terminal-background.js";
import { applyTerminalBackground } from "./theme.js";
import { disableBracketedPaste, enableBracketedPaste } from "./paste.js";
import { Chat, RENDER_OPTIONS } from "./screens/index.js";
import type { ChatExitValue } from "./screens/chat.js";
import type { MessageViewMode } from "./screens/index.js";
import { ConnectScreen } from "./screens/connect.js";
import type { ConnectScreenResult } from "./screens/connect.js";
import { HostDownloadScreen } from "./screens/host-download.js";
import type { HostDownloadScreenResult } from "./screens/host-download.js";
import { WorkspacePickScreen } from "./screens/workspace-pick.js";
import type { WorkspacePickResult } from "./screens/workspace-pick.js";
import type { CommandApi } from "../commands/types.js";

export { RENDER_OPTIONS };

/** 进界面那一档要交进去的三样：首条消息（shell 钩子那条路给的）、是否开新会话、这一次的事实 */
export interface RunTuiOptions {
  /** 首条消息：`ai --tui --new -- git psu` 里那一条敲错的命令 */
  readonly initialPrompt?: string;
  /** 开新会话，不续接上一次 */
  readonly newSession?: boolean;
  /** 这一次的事实：数据根与地址来自它 */
  readonly env: CliEnv;
}

const CLEAR_SCREEN = "\x1b[2J\x1b[H\x1b[?25h";

function farewell(): void {
  try {
    disableMouseTracking();
  } catch {}
  try {
    disableBracketedPaste();
  } catch {}
  try {
    (process.stdin as { setRawMode?: (v: boolean) => void }).setRawMode?.(false);
  } catch {}
  process.stdin.pause();
  const finish = () => process.exit(0);
  process.stdout.write(`\x1b[?25h${t("app.goodbye")}`, finish);
  setTimeout(finish, 250);
}

let activeInstance: Instance | null = null;

function mount(
  node: Parameters<typeof render>[0],
  options: { clear?: boolean } = {},
): Promise<unknown> {
  if (options.clear !== false) process.stdout.write(CLEAR_SCREEN);
  enableMouseTracking();
  enableBracketedPaste();
  const instance = render(node, { ...RENDER_OPTIONS, stdout: quietCursor(process.stdout) });
  activeInstance = instance;
  return instance.waitUntilExit().finally(() => {
    disableMouseTracking();
    disableBracketedPaste();
    if (activeInstance === instance) activeInstance = null;
  });
}

interface ChatTarget {
  agentId?: string;
  workspaceId: string;
  messages?: readonly AgentNS.Message[];
  sessionId?: string;
  resume?: boolean;
}

/**
 * 这一段跑哪一条助手定义：配置里的默认助手（`config.defaultAgent`）。
 *
 * 两条都没有时两句不同的话：一条助手定义都没有（`app.noAgents`）与有定义但没有默认（`app.noDefaultAgent`）
 * 的下一步不一样 —— 前者要新建，后者只要挑一条。旧版是从定义清单那一侧算的，这里照旧。
 */
async function resolveTarget(host: HostHandles, workspaceId: string): Promise<ChatTarget> {
  const [config, definitions] = await Promise.all([
    readSettingsConfig(host.api),
    host.api["config.agents.list"].query(),
  ]);
  const list = agentListOf(definitions, config);
  const agentId = list.defaultAgentId;
  if (agentId === null) {
    throw new Error(list.agents.length === 0 ? t("app.noAgents") : t("app.noDefaultAgent"));
  }
  return { agentId, workspaceId };
}

async function openTargetSession(
  sessions: SessionRegistry,
  target: ChatTarget,
): Promise<{ session: Awaited<ReturnType<SessionRegistry["open"]>> } | { bootError: string }> {
  try {
    const session = await sessions.open({
      ...(target.agentId === undefined ? {} : { agentId: target.agentId }),
      workspaceId: target.workspaceId,
      ...(target.resume === undefined ? {} : { resume: target.resume }),
    });
    return { session };
  } catch (error: unknown) {
    return { bootError: failureText(error) };
  }
}

type ChatRunOptions = Pick<RunTuiOptions, "initialPrompt"> & {
  /** 启动时从宿主设置读到的显示档位（读不到就是 detailed） */
  readonly initialViewMode?: MessageViewMode;
};

type ChatOutcome = { kind: "done" } | { kind: "host-closed"; reason: string };

/**
 * 一屏一屏地跑，直到退出值为「结束」（或者那一段没了、又没别处可去）。
 *
 * 退出值的四种形状就是命令层与配置向导交回来的那四种（`CommandExitValue`）：换一段（`load`）、
 * 重挂同一段（`restart`，配置改了、撤回之后回填那一趟）、回不去（`backToConnect`）、以及别的都算结束。
 */
async function runChat(
  host: HostHandles,
  commandApi: CommandApi,
  sessions: SessionRegistry,
  target: ChatTarget,
  options: ChatRunOptions,
  warn: (line: string) => void,
  bootError?: string,
): Promise<ChatOutcome> {
  let current = target;
  let messages = target.messages;
  let initialInput: string | undefined;
  let initialAssetIds: string[] | undefined;
  let initialNotice: string | undefined;
  let initialPrompt = options.initialPrompt;
  let resume = target.resume;
  let initialViewMode: MessageViewMode = options.initialViewMode ?? "detailed";

  while (true) {
    const result = await mount(
      <Chat
        agentId={current.agentId}
        workspaceId={current.workspaceId}
        messages={messages}
        sessionId={current.sessionId}
        resume={resume}
        bootError={bootError}
        deps={{ connection: host, commandApi, sessions, logger: warn }}
        initialInput={initialInput}
        initialAssetIds={initialAssetIds}
        initialNotice={initialNotice}
        initialPrompt={initialPrompt}
        initialViewMode={initialViewMode}
      />,
    );
    initialPrompt = undefined;
    resume = false;
    bootError = undefined;

    const value = (result ?? null) as ChatExitValue | "done" | null;
    if (value === null || value === "done" || typeof value !== "object") {
      return { kind: "done" };
    }
    if (value.backToConnect !== undefined)
      return { kind: "host-closed", reason: value.backToConnect };
    if (value.load !== undefined) {
      current = {
        ...current,
        ...(value.load.sessionId === undefined ? {} : { sessionId: value.load.sessionId }),
      };
      messages = value.messages;
      initialInput = undefined;
      initialAssetIds = undefined;
      initialNotice = value.notice;
      if (value.viewMode !== undefined) initialViewMode = value.viewMode;
      continue;
    }
    if (value.restart === true) {
      messages = value.messages ?? messages;
      initialInput = value.initialInput;
      initialAssetIds = value.initialAssetIds;
      initialNotice = value.notice;
      if (value.sessionId !== undefined) {
        current = { ...current, sessionId: value.sessionId };
      }
      if (value.viewMode !== undefined) initialViewMode = value.viewMode;
      continue;
    }
    return { kind: "done" };
  }
}

/**
 * 摆出「选一个项目」那一屏（只在远端那一台上用得到）。
 *
 * 选完了就把「这一台上次进的是哪个项目」记下（`last-workspace.json`，键是那一台的地址）；
 * 用户在那一屏上退出就是 `null` —— 那一次没有失败，也进不了界面。
 */
async function pickWorkspace(
  host: HostHandles,
  hostKey: WorkspaceHost,
  warn: (line: string) => void,
): Promise<WorkspaceSnapshot | null> {
  const result = (await mount(<WorkspacePickScreen connection={host} />)) as
    WorkspacePickResult | undefined;
  if (result === undefined || result.kind !== "chosen") return null;
  await rememberWorkspace(hostKey, result.workspace.id, warn);
  return result.workspace;
}

export async function runTui(options: RunTuiOptions): Promise<number> {
  const uninstallSignals = installSignalSafety();
  // 本机那些话的出口：没有日志层（旧版那一个建在已经删掉的包上），失败与「记不住」直接说在 stderr 上
  const warn = (line: string): void => void process.stderr.write(`${line}\n`);
  await initLocale(warn);
  keyDebugStart();
  // 界面里那两层「块」的底色跟着终端走：问一次终端底色（OSC 11），拿它推灰阶；问不到就用兜底的中性灰。
  // 问在 `mount` 之前 —— 一旦交给 ink，stdin 就归它了。
  applyTerminalBackground(await queryTerminalBackground());

  let closeConnection: (() => void) | null = null;

  try {
    const gate = await settleConnection({
      env: options.env,
      warn,
      showConnect: (input) =>
        mount(
          <ConnectScreen
            initial={input.initial}
            {...(input.reason === undefined ? {} : { reason: input.reason })}
            connect={input.connect}
          />,
        ).then((result) => (result as ConnectScreenResult | undefined) ?? { kind: "exit" }),
      showHostDownload: (input) =>
        mount(<HostDownloadScreen connect={input.connect} />, { clear: false }).then(
          (result) =>
            (result as HostDownloadScreenResult | undefined) ?? {
              kind: "fallback",
              reason: t("download.cancelled"),
            },
        ),
    });
    if (gate.kind === "exited") {
      // 用户在连接屏上选了退出：不是失败（不进界面、也不打一句错），把终端还回去就收摊
      farewell();
      return 0;
    }
    if (gate.kind === "failed") {
      // 连不上且不再问（没有屏可摆）：那一句成品句子原样写出来（不糊成「连接失败」），也不进界面。
      // 回 1 —— 这一档的失败就只看得见这句 stderr 与这个码
      process.stderr.write(`ai: ${gate.reason}\n`);
      return 1;
    }
    const host = gate.host;
    closeConnection = () => void host.close();

    await syncLocaleToHost(
      {
        read: async () => preferencesOf((await host.api["settings.get"].query()).settings).language,
        write: async (locale) => {
          await host.api["settings.set"].mutate({ key: "language", value: locale });
        },
      },
      warn,
    );
    const initialViewMode = await readViewMode(host.api, warn);

    const sessions = new SessionRegistry(host, warn);
    try {
      const hostKey = workspaceHost(host);
      let workspace: WorkspaceSnapshot | null = null;
      try {
        workspace = await enterWorkspace({
          host,
          workspaceHost: hostKey,
          cwd: process.cwd(),
          warn,
        });
      } catch (error) {
        process.stderr.write(`\n${t("app.bootFailed", { error: failureText(error) })}\n`);
      }
      if (workspace === null) {
        // 远端那一台 + 从没在这台上记过项目（或者记着的那个已经不在了）：摆选择那一屏。
        // 本机那一台走不到这里 —— 它拿当前目录换项目，换不出就是上面那句真失败
        workspace = await pickWorkspace(host, hostKey, warn);
        if (workspace === null) {
          farewell();
          return 0;
        }
      }

      let target: ChatTarget | null = null;
      try {
        target = await resolveTarget(host, workspace.id);
      } catch (error) {
        process.stderr.write(`\n${t("app.bootFailed", { error: failureText(error) })}\n`);
      }
      if (target === null) return 1;
      // 不给 `--new` 就续接这个项目上次那一段（`last-session.json`）；续接不上登记表会另开一段并说一句
      if (options.newSession !== true) target = { ...target, resume: true };

      // 「还没配好」不是失败，也不该等到 open 才说：模型是装配期解析的，空数据根首启那一下
      // 开会话必抛，判据排在它之后就永远轮不到上手那一屏（`boot-credential.tsx`）。读配置读不出来
      // 仍是真失败：与 `resolveTarget` 那一句同一条路（stderr 一句 + 回 1）
      let credential: BootCredential;
      try {
        credential = await ensureBootCredential({
          host,
          workspaceId: workspace.id,
          ...(target.agentId === undefined ? {} : { agentId: target.agentId }),
          mount,
        });
      } catch (error) {
        process.stderr.write(`\n${t("app.bootFailed", { error: failureText(error) })}\n`);
        return 1;
      }
      if (credential.kind === "cancelled") {
        // 用户在向导里放弃了：不进界面，但那不是失败
        farewell();
        return 0;
      }

      const opened = await openTargetSession(sessions, target);
      let bootError: string | undefined;
      if ("bootError" in opened) {
        bootError = opened.bootError;
      } else {
        const onboarded = credential.kind === "onboarded" ? credential.modelId : undefined;
        if (onboarded !== undefined && onboarded !== opened.session.modelId) {
          // 向导里选的那一台压过三级解析：这个助手定义可能还绑着另一台（它的端点也许没有密钥）
          try {
            await opened.session.setModel({ modelId: onboarded });
          } catch (error) {
            process.stderr.write(
              `\n${t("app.modelSwitchFailed", { error: failureText(error) })}\n`,
            );
          }
        }
        target = { ...target, sessionId: opened.session.sessionId, resume: undefined };
      }

      const outcome = await runChat(
        host,
        // 命令层那张调用口就是 `host.api` 本身：连接层那一格今天是「核心表 + 这一版认得的每一张模块表」
        // 静态全传（`connection.ts` 的 `HOST_ROUTES`），所以这里不派生第二张
        host.api,
        sessions,
        target,
        {
          ...(options.initialPrompt === undefined ? {} : { initialPrompt: options.initialPrompt }),
          initialViewMode,
        },
        warn,
        bootError,
      );
      if (outcome.kind === "host-closed") {
        // 那一句已经是成品句子（`cmd.shutdown.done` 那一类）：说清为什么停下来，然后收摊
        process.stderr.write(`\n${outcome.reason}\n`);
      }
    } finally {
      sessions.disposeAll();
    }
    farewell();
  } finally {
    uninstallSignals();
    activeInstance = null;
    closeConnection?.();
  }

  // 走到这里就是「进去了、也出来了」；`farewell` 自己会在写完那一句后 exit(0)，这一行只是把码交回
  return 0;
}

function installSignalSafety(): () => void {
  const restore = () => {
    try {
      activeInstance?.unmount();
    } catch {}
    try {
      disableMouseTracking();
    } catch {}
    try {
      disableBracketedPaste();
    } catch {}
    try {
      process.stdout.write("\x1b[?25h");
    } catch {}
    activeInstance = null;
  };
  const onSigint = () => {
    restore();
    process.exit(130);
  };
  const onSigterm = () => {
    restore();
    process.exit(143);
  };
  const onFatal = (error: unknown) => {
    restore();
    process.stderr.write(`\n${t("app.unexpected", { error: failureText(error) })}\n`);
    process.exit(1);
  };

  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
  process.on("uncaughtException", onFatal);
  process.on("unhandledRejection", onFatal);

  return () => {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
    process.off("uncaughtException", onFatal);
    process.off("unhandledRejection", onFatal);
  };
}
