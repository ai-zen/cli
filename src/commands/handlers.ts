/**
 * 斜杠命令的处理器，以及那把唯一的入口 `runCommand`（命令表在 `registry.ts`：32 条规范名，
 * 加 5 个别名共 37 个入口）。
 *
 * 为什么存在：斜杠菜单出来的每一条命令都落在这一处 —— 命令名归命令名（`registry.ts`），一条命令
 * 要动什么归处理器。要动的东西只有两样：这一段会话的动作（`ChatSession`：`pin` / `rename` /
 * `retitle` / `rewind` / `setModel` / `reload` / `clearInbox` / `handoffStart` / `cost` / `remove` /
 * `send`），
 * 与宿主那几条过程（这段会话之外的：`session.list` / `session.open` / `session.close` / `workspace.*`
 * / `config.*` / `host.*`）。两样都从过程表与 `ChatSession` 那一面上取名字，这一层不抄任何一个。
 *
 * 保证三件：
 *
 * 1. **失败只有一个出口**：`runCommand` 接住处理器抛出来的每一样东西，折成一句 `t("cmd.failed")` 上屏。
 *    处理器自己 `try` 住的只有一处 —— `/upgrade` 递版本那一刻，因为宿主拒绝要说的句子与「命令失败」
 *    不是一句（它要说的是「宿主没动，仍在跑 v几」）。
 * 2. **不预判宿主的判据**：`/back` / `/handoff` / `/migrate` 在忙时不可用是这张命令表的事
 *    （`needsIdle`），而「活物在不在」「队列里压着几条」这类事实一律读会话那一面现折出来的格。
 * 3. **回执里的数就是上屏的数**：删了几条、清了几条、刷新了什么，一律用过程回执里交回来的那一份，
 *    不在这边自己数一遍 —— 数出来的那一份与宿主删掉的那一份迟早不是同一批。
 *
 * 从不做什么：不存状态（这一段此刻长什么样是镜像的事，列表是宿主排好的），不替用户确认（三个不可
 * 逆动作 `/delete` / `/kill` / `/shutdown` 各自先摆代价再问一次，拒答就一个字节都不写），不把一次
 * 失败画成一条「已生效」的通知。
 *
 * 这里没有一处按名字读宿主的事实（`TRD.md` §9：核心过程里不出现模块名）：`/reload` 的回执里就
 * 只剩核心自己那两份的账（`reread` / `errors`），某个模块自己的事归它自己说。
 */
import { AgentNS } from "@ai-zen/agents-core";
import { ClientError } from "@ai-zen/agents-sdk";
import type { SessionView, TitleOutcome } from "@ai-zen/agents-sdk";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentListOf, toDefinition } from "../agents-store.js";
import { checkAgentSwitch, listAgentChoices } from "../agent-switch.js";
import { type AgentDefinition, type AppConfig, type ModelDefinition } from "../config.js";
import { resolveCredential } from "../config-editor.js";
import { cliEnv } from "../env.js";
import { failureLines, failureText } from "../failure.js";
import { recentFailures } from "../failure-ledger.js";
import { readHostStatus, waitForHostReturn, type HostReturn } from "../host-status.js";
import { SUPPORTED_LOCALES, getLocale, normalizeLocale, t } from "../i18n/index.js";
import { persistLocale } from "../i18n/preferences.js";
import { parseMcpScope, pickStartScope } from "../mcp-command.js";
import { readDistTags, runNpm as defaultRunNpm, type RunNpm } from "../npm.js";
import {
  agentThinkingOf,
  effortLabel,
  effortLabelText,
  isAdjustable,
  modelParamsWithLevel,
  thinkingView,
} from "../reasoning-effort.js";
import type { ChatSession, WorkspaceReload } from "../session.js";
import { openInSystemEditor, systemEditorCommand } from "../system-editor.js";
import { readConfig as readSettingsConfig, preferencesOf } from "../settings.js";
import { truncate } from "../text.js";
import type { FormAnswerView, FormSchemaView, NoticeTone, ThinkingState } from "../types/index.js";
import { compareVersions, pickNewest } from "../version-compare.js";
import { CLI_VERSION } from "../version.js";
import {
  canonicalCommandName,
  commandNeedsIdle,
  getCommandHints,
  parseCommandArgs,
  type CommandName,
} from "./registry.js";
import type {
  CommandApi,
  CommandLiveSession,
  PickOptions,
  SelectItem,
  WizardEntryStep,
} from "./types.js";
import type { MessageViewMode } from "../tui/screens/messages-view.js";

export interface ChatCommandHost {
  /** 当前这一段会话：读口与动作都在这一面上 */
  session: ChatSession;
  /** 按过程表派生的调用口（这一段那几格之外的一切）：核心表 + 这一版认得的四张模块表 */
  api: CommandApi;
  /** 本机的那些话往哪儿写（`/lang` 写失败那一句）；它不上屏 */
  logger: (line: string) => void;
  notice: (text: string, tone?: NoticeTone) => void;
  clearTranscript: () => void;
  /** 翻一下简洁 / 详细模式，返回翻完之后是哪一档（`/brief` 用；档位归屏自己的状态） */
  toggleViewMode: () => MessageViewMode;

  exit: (value?: CommandExitValue) => void;
  suspendTerminal: (fn: () => void | Promise<void>) => Promise<void>;
  openWizard: (step: WizardEntryStep) => Promise<void>;
  openKeyEditor: () => Promise<unknown>;
  ensureKey: (endpointId: string) => Promise<boolean>;
  doExit: () => void;
  /**
   * 弹一屏选择器，交回选中的那一个 `value`（取消就是 `null`）。
   *
   * 第三格是附加项（{@link PickOptions}）：今天只有一格 `initialValue` —— 光标先停在哪一行
   * （按 `value` 认，`/sessions` 与 `/load` 拿它把光标先放到当前会话那一段上）。不传就是第 0 行，
   * 别的选择器（`/ws` / `/model` / `/agent` / `/think` …）就是那样。
   */
  pick: (
    title: string,
    items: SelectItem<string>[],
    options?: PickOptions,
  ) => Promise<string | null>;
  askForm: (title: string, schema: FormSchemaView) => Promise<FormAnswerView | null>;
  runNpm?: RunNpm;
  newSession: () => Promise<string>;
  dropSession: (sessionId: string) => void;
  /** 本进程挂着的全部会话（当前那一段也在里面） */
  liveSessions: readonly CommandLiveSession[];
  setInputText: (text: string) => void;
  refreshLocale: () => void;
  showDetail: (title: string, lines: readonly string[]) => Promise<void>;
  /** 这一条连接连的是本机那一台吗：只有本机能拿本进程的目录去登记项目 */
  localHost: boolean;
  /**
   * 这一条连接是怎么连上的：本机那一台（发现文件 + 拉起）还是按地址连的那一台。
   *
   * 命令层用它判一件具体的事：**这一台有没有「替它装包再拉起」的路**。本机那一台一定有（`ensureHost`
   * 就在那条路上）；按地址连的那一台要看它自报的那一格（{@link ChatCommandHost.hostLauncher}）——
   * 装包只能发生在它那台机器上。
   */
  hostMode: "local" | "remote";
  /**
   * 那一台自报的「这台机器上有没有人能在装完包之后把它重新拉起来」（`host.initialize.launcher`）。
   *
   * 只有 `true` 时远端那一台也走得完一趟真升级（挑版本 → `host.upgrade` → 等它按新版本回来）；
   * `false` 与缺省（旧宿主没这一格，不知道）都按「没有」收场。本机那一台不读它。
   */
  hostLauncher?: boolean;
  /**
   * 「宿主退出之后等它按新那一版回来」那一步。缺省是 `host-status.ts` 的 `waitForHostReturn`：
   * 拿 `cliEnv()` 一遍遍问宿主在不在、是哪一版。用例换掉它 —— 一条等满上界的失败要真等三分钟，
   * 而这里只需要验「三种结果各上哪一句」。
   */
  waitHost?: (target: string) => Promise<HostReturn>;
  /**
   * 把「下一段会话开在哪个项目」交给上层（本机那一份记忆 + 新会话那一条的 `workspaceId`）。
   *
   * 为什么它不是这一层的事：项目是会话那一行上的事实（建行之后不改），而这一段会话自己挪不到
   * 另一个项目上去 —— 那一格属于开新会话那一层，不属于这一段。
   */
  enterWorkspace: (workspaceId: string) => Promise<void>;
  /**
   * 这一台宿主装了哪几颗模块（`host.initialize` 那份快照，`HostHandles.modules`）：斜杠菜单与
   * `/help` 按它决定露不露那几条归模块的命令（`registry.ts` 的 `MODULE_OF`）。
   *
   * 不给就是全露（与 `getCommandHints()` 同一口径）：菜单与 `/help` 得是同一份，两个入口一个给了
   * 快照、另一个没给，就会出现「菜单里没有、`/help` 里写着」这种自相矛盾。
   */
  modules?: readonly string[];
}

/**
 * 一条命令要交回去的东西：换到哪一段、换屏还是回连接屏、输入框里要预填什么。
 *
 * 里面**没有**消息表。换屏之后那一段的消息归新屏自己从镜像读（它本来就是订着 `session.update` 的那
 * 一个）；命令层手上那一份是调用那一刻的镜像，而「撤回」的摘除是随后一片 `_message_removed` 才落到
 * 镜像上的 —— 把那一份交过去，新屏会先照它画一遍要撤回的那几条，再自己擦。谁的事实归谁。
 */
export interface CommandExitValue {
  restart?: boolean;
  load?: { sessionId?: string };
  sessionId?: string;
  initialInput?: string;
  initialAssetIds?: string[];
  notice?: string;
  backToConnect?: string;
}

export interface CommandContext extends ChatCommandHost {
  name: CommandName;
  raw: string;
  args: string[];
  push: (text: string, tone?: NoticeTone) => void;
}

type CommandHandler = (ctx: CommandContext) => Promise<void>;

function textOf(content: AgentNS.MessageContent | undefined): string {
  if (content === undefined) return "";
  if (typeof content === "string") return content;
  const parts: string[] = [];
  for (const section of content) if (section.type === "text") parts.push(section.text);
  return parts.join("\n");
}

/**
 * 这一段的整行。
 *
 * 行没了（宿主发过 `_session { session: null }`，也就是 `session.delete` 那一片到过了）之后，会话那一面
 * 一整排读口全是 `null`。那些读法各自判一次，判出来的都是同一句「这一段已经没了」—— 所以这里判一次、
 * 说一次。对着一条已经删掉的会话按命令是一次说不清的调用，`runCommand` 会把它收成一句失败。
 */
function rowOf(session: ChatSession): SessionView {
  const view = session.view;
  if (view === null) {
    throw new ClientError(
      "not-found",
      "session-missing",
      `会话「${session.sessionId}」已经没有这一行了（它被删掉了）`,
    );
  }
  return view;
}

/** 整份配置：清单那一半（`config.get`）与偏好那一半（`settings.get`）两条并发问，拼一份。
 *
 * 拼的口只有一处（`settings.ts` 的 `readConfig`）：这一层不自己把两张表拼一遍。 */
async function readConfig(api: CommandApi): Promise<AppConfig> {
  return await readSettingsConfig(api);
}

const cmdNew: CommandHandler = async ({ newSession, exit }) => {
  const sessionId = await newSession();
  exit({ load: { sessionId }, notice: t("cmd.new.started") });
};

interface SessionWithWorkspace {
  session: SessionView;
  workspaceName: string;
}

/**
 * 全库列会话（`/load --all`、`/sessions --all`、`moveAfterGone` 的跨项目那一支）。
 *
 * 不给 `workspaceId` 就是全仓，而且宿主那一条已经按「置顶优先 + 最后动过的时刻倒序」排好
 * （`Sessions.list`）—— 这里不再排第二遍：两处各排一次，某天次序改了就只有一处认新口径，而症状是
 * 列表上一行悄悄换了位置。
 *
 * 项目名要另问一次 `workspace.list`：行上只有 `workspaceId`，列表里那一行要印得出人认得的名字。
 */
async function sessionsWithWorkspace(api: CommandApi): Promise<SessionWithWorkspace[]> {
  const [{ sessions }, workspaces] = await Promise.all([
    api["session.list"].query({}),
    api["workspace.list"].query(),
  ]);
  const nameOf = new Map(workspaces.map((workspace) => [workspace.id, workspace.name]));
  return sessions.map((session) => ({
    session,
    // 项目行没了（`workspace.remove` 连带的）时印 id：列表上那一行总要说得清它属于哪儿
    workspaceName: nameOf.get(session.workspaceId) ?? session.workspaceId,
  }));
}

async function listSessionsEverywhere(api: CommandApi): Promise<SessionView[]> {
  // 不给 `workspaceId` 就是全仓（`Sessions.list`）：列表里要项目名的那些处自己另问一次
  return (await api["session.list"].query({})).sessions;
}

export type GoneHost = Pick<ChatCommandHost, "api" | "notice" | "exit">;

export interface AfterGone {
  gone: readonly string[];
  scope: { workspaceId: string } | "anywhere";
  notice: string;
  emptyHint: string;
  whenEmpty: "connect" | "stay";
}

export async function moveAfterGone(host: GoneHost, after: AfterGone): Promise<void> {
  const rows =
    after.scope === "anywhere"
      ? await listSessionsEverywhere(host.api)
      : (await host.api["session.list"].query({ workspaceId: after.scope.workspaceId })).sessions;
  const gone = new Set(after.gone);
  const next = rows.find((row) => !gone.has(row.id));

  if (next === undefined) {
    if (after.whenEmpty === "stay") {
      host.notice(after.notice);
      host.notice(after.emptyHint);
      return;
    }
    host.exit({ backToConnect: `${after.notice}\n${after.emptyHint}` });
    return;
  }
  host.exit({
    load: { sessionId: next.id },
    notice: `${after.notice}\n${t("cmd.delete.switched", { name: sessionLabel(next) })}`,
  });
}

const cmdLoad: CommandHandler = async ({ session, api, push, args, exit, pick }) => {
  const allWorkspaces = args.some((arg) => arg === "--all" || arg === "-a");
  const sessions = allWorkspaces
    ? await listSessionsEverywhere(api)
    : (await api["session.list"].query({ workspaceId: rowOf(session).workspaceId })).sessions;
  if (sessions.length === 0) {
    push(t("cmd.load.none"), "error");
    return;
  }
  const allItems: SelectItem<string>[] = sessions.map((item) => ({
    label: `${sessionLabel(item)}${item.id === session.sessionId ? t("common.current") : ""}`,
    value: item.id,
    hint: allWorkspaces
      ? t("cmd.load.hintAll", { workspace: item.workspaceId, id: item.id })
      : item.id,
  }));
  const title = allWorkspaces ? t("cmd.load.titleAll") : t("cmd.load.titleReplacing");
  // 光标先落在当前这一段上（那行标着「（当前）」）：回车即落在它自己身上。它不在这一份列表里
  // （跨项目没搜到、被删了）时由选择器退回第一行
  const choice = await pick(title, allItems, { initialValue: session.sessionId });
  if (choice == null) {
    push(t("cmd.load.cancelled"));
    return;
  }
  exit({ load: { sessionId: choice } });
};

interface SessionListRow {
  session: SessionView;
  workspaceName: string | null;
  live: CommandLiveSession | null;
}

const cmdSessions: CommandHandler = async ({
  session,
  api,
  liveSessions,
  push,
  pick,
  exit,
  args,
}) => {
  const currentId = session.sessionId;
  const currentWorkspaceId = rowOf(session).workspaceId;
  const allWorkspaces = args.some((arg) => arg === "--all" || arg === "-a");
  const live = new Map(liveSessions.map((item) => [item.sessionId, item]));
  const listed: SessionListRow[] = allWorkspaces
    ? (await sessionsWithWorkspace(api)).map((item) => ({
        session: item.session,
        workspaceName: item.workspaceName,
        live: live.get(item.session.id) ?? null,
      }))
    : (await api["session.list"].query({ workspaceId: currentWorkspaceId })).sessions.map(
        (row) => ({
          session: row,
          workspaceName: null,
          live: live.get(row.id) ?? null,
        }),
      );

  if (listed.length === 0) {
    push(t(allWorkspaces ? "cmd.sessions.noneAll" : "cmd.sessions.none"));
    return;
  }
  if (listed.length === 1 && listed[0]!.session.id === currentId) {
    push(t("cmd.sessions.onlyOne"));
    return;
  }

  const items: SelectItem<string>[] = listed.map((row) => ({
    label: `${sessionLabel(row.session)}${row.session.id === currentId ? t("common.current") : ""}`,
    value: row.session.id,
    hint: sessionHint(row),
  }));
  // 光标先落在当前这一段上（`--all` 那一档它排在哪儿都不一定）：回车即落在它自己身上，
  // 走「已是当前会话」那条分支。它不在列表里时由选择器退回第一行
  const choice = await pick(t("cmd.sessions.title"), items, { initialValue: currentId });
  if (choice == null) {
    push(t("cmd.sessions.cancelled"));
    return;
  }
  if (choice === currentId) {
    push(t("cmd.sessions.already"));
    return;
  }
  exit({ load: { sessionId: choice } });
};

function sessionHint(row: SessionListRow): string {
  const parts: string[] = [];
  if (row.session.pinned) parts.push(t("cmd.sessions.pinned"));
  parts.push(...activityHint(row));
  parts.push(shortId(row.session.id));
  parts.push(
    row.session.modelId === null
      ? t("cmd.sessions.noModel")
      : t("cmd.sessions.model", { id: row.session.modelId }),
  );
  parts.push(t("cmd.sessions.updated", { time: clockOf(row.session.updatedAt) }));
  if (row.workspaceName !== null) {
    parts.push(t("cmd.sessions.workspace", { name: row.workspaceName }));
  }
  return parts.join(" · ");
}

/**
 * 这一段此刻在干什么，人话那一句。
 *
 * 事实读的是**行上那几格**（`session.list` 打开这一屏那一刻问回来的快照）：`alive` / `state` /
 * `queued` 是宿主按活在的那一段现算的（`records.ts` 的 `sessionViewOf`），所以表上**每一段**都说得出
 * 自己此刻在干什么 —— 不再只限本进程 enter 过的那几段（`row.live` 是本进程挂着的，切走的那一段
 * 照旧开着，但没切过去过的那些行在它里面根本没有）。
 *
 * 三档读的是 `state`（`working` / `pending` / `idle`），不是 `status`：`status` 是流上那一片
 * （`running` / `idle` / `unknown`），它的 `unknown` 不是第三档运行态 —— 把它画成一个状态灯，界面上
 * 就会出现一句「这一段不知道在干什么」，而真相是这条路上看不见它了。所以没有活物（`state` 那一格
 * 不出现）时这一句什么都不说，与 `alive: true` 的「在，但看不出在干什么」不是一回事。
 *
 * 本地那一段（`row.live !== null`）仍多知道两件行上说不出的：
 * - 正在跑的那一步的**具体句子**（`phaseText`：「调用工具…」）；行上只给得出通用的「处理中」，
 *   所以有它就优先用那一句 —— 它只在行上说的是 `working` 时才有意义（行上不忙，那句话就是旧的）。
 * - 压着的条数：`inboxPending` 比行上的 `queued` 更贴近此刻（本地这一份是流上来的，行上是快照），
 *   它大于 0 就报它，否则才退回行上的 `queued`。
 */
function activityHint(row: SessionListRow): string[] {
  const parts: string[] = [];
  const { session, live } = row;
  if (!session.alive) parts.push(t("cmd.sessions.dead"));
  else if (session.state === "working") {
    parts.push(live?.phaseText ?? t("cmd.sessions.working"));
  } else if (session.state === "pending") parts.push(t("cmd.sessions.queued"));
  else if (session.state === "idle") parts.push(t("cmd.sessions.idle"));
  // 正在交接那一段：借用现成的那一句（`phase.handoff`），不另造一条词
  if (session.handingOff) parts.push(t("phase.handoff"));
  const pending = live !== null && live.inboxPending > 0 ? live.inboxPending : session.queued;
  if (pending > 0) parts.push(t("cmd.sessions.inboxPending", { n: pending }));
  return parts;
}

function sessionLabel(session: Pick<SessionView, "name" | "nameSource" | "createdAt">): string {
  if (session.nameSource === "default") {
    return t("cmd.sessions.untitled", { time: clockOf(session.createdAt) });
  }
  if (session.nameSource === "handoff") {
    return t("cmd.sessions.archived", { name: session.name });
  }
  return session.name;
}

function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}

function clockOf(at: number): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "-";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function enterWorkspaceBy(
  host: {
    enterWorkspace: ChatCommandHost["enterWorkspace"];
    push: CommandContext["push"];
  },
  workspace: { id: string; name: string; cwd: string },
): Promise<void> {
  await host.enterWorkspace(workspace.id);
  host.push(t("cmd.ws.switched", { name: workspace.name, path: workspace.cwd }));
}

async function cmdWsDelete(
  ctx: Pick<ChatCommandHost, "api" | "session" | "notice" | "pick" | "exit" | "dropSession"> & {
    typed: string;
  },
): Promise<void> {
  const { api, session, notice, pick, exit, dropSession, typed } = ctx;

  if (typed === "") {
    notice(t("cmd.ws.deleteUsage"), "error");
    return;
  }
  const workspaces = await api["workspace.list"].query();
  const target =
    workspaces.find((workspace) => workspace.id === typed) ??
    workspaces.find((workspace) => workspace.name === typed);
  if (target === undefined) {
    notice(t("cmd.ws.deleteUnknown", { arg: typed }), "error");
    return;
  }

  const sessions = (await api["session.list"].query({ workspaceId: target.id })).sessions;

  const choice = await pick(
    t("cmd.ws.deleteTitle", {
      name: target.name,
      path: target.cwd,
      sessions: sessions.length,
    }),
    [
      { label: t("cmd.ws.deleteConfirm"), value: "yes" },
      { label: t("cmd.ws.deleteCancel"), value: "no" },
    ],
  );
  if (choice !== "yes") {
    notice(t("cmd.ws.deleteCancelled"));
    return;
  }

  const removed = await api["workspace.remove"].mutate({ workspaceId: target.id });

  for (const sessionId of removed.sessions) dropSession(sessionId);

  const done = t("cmd.ws.deleteDone", {
    name: target.name,
    sessions: removed.sessions.length,
    path: target.cwd,
  });

  if (rowOf(session).workspaceId !== target.id) {
    notice(done);
    return;
  }
  await moveAfterGone(
    { api, notice, exit },
    {
      gone: removed.sessions,
      scope: "anywhere",
      notice: done,
      emptyHint: t("cmd.ws.deleteNoSessionLeft"),
      whenEmpty: "connect",
    },
  );
}

const cmdWs: CommandHandler = async ({
  session,
  api,
  args,
  push,
  pick,
  exit,
  dropSession,
  localHost,
  enterWorkspace,
}) => {
  const sub = args[0]?.toLowerCase();

  if (sub === "delete") {
    await cmdWsDelete({
      api,
      session,
      notice: push,
      pick,
      exit,
      dropSession,
      typed: args.slice(1).join(" ").trim(),
    });
    return;
  }

  if (sub === "new") {
    const typed = args.slice(1).join(" ").trim();
    if (typed === "" && !localHost) {
      push(t("cmd.ws.newNeedsPath"), "error");
      return;
    }
    // 认目录一次往返就够：`workspace.ensure` 按 cwd 认（有就复用、没有就登记），这一侧不必先列一遍
    const { workspace } = await api["workspace.ensure"].mutate({
      cwd: typed === "" ? process.cwd() : typed,
    });
    await enterWorkspaceBy({ enterWorkspace, push }, workspace);
    return;
  }

  if (sub !== undefined) {
    push(t("cmd.ws.unknownArg", { arg: args[0]! }), "error");
    return;
  }

  const current = rowOf(session).workspaceId;
  const workspaces = await api["workspace.list"].query();
  if (workspaces.length === 0) {
    push(t("cmd.ws.none"), "error");
    push(t(localHost ? "cmd.ws.newHintLocal" : "cmd.ws.newHintRemote"));
    return;
  }
  const items: SelectItem<string>[] = workspaces.map((workspace) => ({
    label: `${workspace.name}${workspace.id === current ? t("common.current") : ""}`,
    value: workspace.id,
    hint: workspace.cwd,
  }));
  const title = t("cmd.ws.title");
  const choice = await pick(title, items);
  if (choice == null) {
    push(t("cmd.ws.cancelled"));
    return;
  }
  const chosen = workspaces.find((workspace) => workspace.id === choice);
  if (!chosen) return;
  await enterWorkspaceBy({ enterWorkspace, push }, chosen);
};

const cmdPin: CommandHandler = async ({ session, push, args }) => {
  const raw = args[0]?.toLowerCase();
  if (raw !== undefined && raw !== "on" && raw !== "off") {
    push(t("cmd.pin.unknown", { value: raw }), "error");
    return;
  }
  // 不给参数就是翻转：那是宿主那一条的口径，所以不必先读一遍当前行再传反值
  await session.pin(raw === undefined ? undefined : raw === "on");
  push(
    t(session.pinned === true ? "cmd.pin.done" : "cmd.pin.undone", { name: rowOf(session).name }),
  );
};

const cmdBack: CommandHandler = async ({ session, push, exit, pick }) => {
  // 行没了就没有可撤回的东西：这一句会说清是哪一段没了，而不是「还没有可撤回的消息」
  rowOf(session);
  const users = session.messages.filter((message) => message.role === AgentNS.Role.User);
  if (users.length === 0) {
    push(t("cmd.back.empty"), "error");
    return;
  }
  const allItems: SelectItem<string>[] = users
    .map((message) => ({
      label: truncate(textOf(message.content), 60) || message.id,
      value: message.id,
    }))
    .reverse();
  const choice = await pick(t("cmd.back.title"), allItems);
  if (choice == null) {
    push(t("cmd.back.cancelled"));
    return;
  }
  const restored = await session.rewind(choice);
  exit({
    restart: true,
    sessionId: session.sessionId,
    // 不递消息表：新屏自己从镜像读（它订着 `session.update`），而这几条的摘除是宿主随后那一片
    // `_message_removed` 落到镜像上的事 —— 递一份这一句调用那一刻的镜像，新屏就会先照它画一遍
    // 要撤回的那几条、再自己擦一遍
    initialInput: textOf(restored.content),
    initialAssetIds: [...restored.assetIds],
    notice: t("cmd.back.done", { n: restored.removed }),
  });
};

const cmdRename: CommandHandler = async ({ session, args, push }) => {
  const name = args.join(" ").trim();
  if (!name) {
    push(t("cmd.rename.usage", { name: sessionLabel(rowOf(session)) }));
    return;
  }
  await session.rename(name);
  push(t("cmd.rename.done", { name }));
};

const cmdTitle: CommandHandler = async ({ session, push }) => {
  const outcome: TitleOutcome = await session.retitle();
  if (outcome.name !== null) {
    push(t("cmd.title.done", { name: outcome.name }));
    return;
  }
  // 没起成不是一次失败：名字原样留着。两种没起成要分开说 —— 模型没给出能用的名字，与写回之前行
  // 被谁改过了（那几秒里用户自己改了名）
  push(t(outcome.why === "row-changed" ? "cmd.title.rowChanged" : "cmd.title.unchanged"));
};

const cmdForm: CommandHandler = async ({ askForm, push }) => {
  const schema: FormSchemaView = {
    type: "object",
    properties: {
      title: {
        type: "string",
        title: t("cmd.form.fieldText"),
        description: t("cmd.form.fieldTextHint"),
        maxLength: 40,
      },
      mail: { type: "string", title: t("cmd.form.fieldEmail"), format: "email" },
      mode: {
        type: "string",
        title: t("cmd.form.fieldEnum"),
        enum: ["self", "summary", "no"],
        enumNames: [t("cmd.form.enumSelf"), t("cmd.form.enumSummary"), t("cmd.form.enumNo")],
      },
      count: { type: "number", title: t("cmd.form.fieldNumber"), minimum: 1, maximum: 10 },
      whole: { type: "integer", title: t("cmd.form.fieldInteger") },
      flag: { type: "boolean", title: t("cmd.form.fieldBoolean") },
      tags: {
        type: "array",
        title: t("cmd.form.fieldMulti"),
        items: { type: "string", enum: ["a", "b", "c"], enumNames: ["甲", "乙", "丙"] },
        maxItems: 2,
      },
    },
    required: ["title", "mode"],
  };

  const answer = await askForm(t("cmd.form.title"), schema);
  if (answer === null || answer.action !== "accept") {
    push(t("cmd.form.skipped"));
    return;
  }

  const content = answer.content ?? {};
  const parts = Object.keys(schema.properties)
    .filter((name) => name in content)
    .map((name) => {
      const value = content[name];
      const label = schema.properties[name]?.title ?? name;
      const shown = Array.isArray(value) ? value.join("/") : String(value);
      return `${label}=${shown === "" ? t("cmd.form.empty") : shown}`;
    });
  push(t("cmd.form.done", { fields: parts.join(" · ") }));
};

const cmdEditor: CommandHandler = async ({ suspendTerminal, setInputText }) => {
  const file = join(tmpdir(), `aizen-input-${Date.now()}.md`);
  try {
    await writeFile(file, "", "utf-8");
    await suspendTerminal(() => openInSystemEditor(systemEditorCommand(), file));
    const text = (await readFile(file, "utf-8")).trim();
    if (text) setInputText(text);
  } finally {
    await unlink(file).catch(() => {});
  }
};

const cmdClear: CommandHandler = async ({ clearTranscript }) => {
  clearTranscript();
};

const cmdBrief: CommandHandler = async ({ toggleViewMode, push, api }) => {
  const next = toggleViewMode();
  const mode = next === "brief" ? t("cmd.brief.brief") : t("cmd.brief.detailed");
  try {
    await api["settings.set"].mutate({ key: "viewMode", value: next });
  } catch (error: unknown) {
    // 本地档位已经翻过去了；写宿主失败照实说，不把这一次写成「已生效并落盘」
    push(t("cmd.brief.saveFailed", { mode, error: failureText(error) }), "error");
    return;
  }
  push(mode);
};

const cmdFree: CommandHandler = async ({ session, push }) => {
  const cleared = await session.clearInbox();
  if (cleared > 0) push(t("cmd.free.inboxCleared", { n: cleared }));
};

/**
 * `/low <正文>`：把后面那串按**低优先级**投出去（`SendOptions.priority`：等手上这一轮跑完再取）。
 *
 * 只做一件事：把正文递到 `session.send`（回执、镜像、`baseline` 都在那一层，与普通发送同一套）。
 * 不按忙闲拦：排队区就是忙时用的。发送失败不在这里接 —— 交给 `runCommand` 那道兜底（`cmd.failed`）。
 */
const cmdLow: CommandHandler = async ({ session, push, args }) => {
  // 正文就是 `/low` 后面那串（与 `/rename` 同一把尺子：`args` 已经按空白切好，拼回来）
  const body = args.join(" ").trim();
  if (!body) {
    // 空正文不发任何东西，也不退回普通发送 —— 那等于把一条空消息按缺省那一档投出去
    push(t("cmd.low.empty"));
    return;
  }
  await session.send(body, { priority: "low" });
};

const cmdConfig: CommandHandler = async ({ openWizard }) => {
  await openWizard({ kind: "menu" });
};

export type ModelScope = "session" | "agent" | "global";

export interface ModelSelection {
  scope: ModelScope;
  modelId: string | undefined;
}

const MODEL_SCOPE_FLAGS: Record<string, ModelScope> = {
  "-a": "agent",
  "--agent": "agent",
  "-g": "global",
  "--global": "global",
};

/**
 * 一条模型挂在哪个端点上。
 *
 * 手写的配置文件里那一格可以缺：宿主读盘时把它折成空串（`Config.readModel` 的 `textOf(...) ?? ""`），
 * 这一侧照同一句折 —— 不折的话，缺那一格的几模型各落一个 `undefined` 键，而「一个端点也没给」那一档
 * 在分组里就成了谁也对不上的散条目。
 */
function endpointIdOf(model: ModelDefinition): string {
  return model.endpointId ?? "";
}

function parseModelSelection(args: readonly string[]): ModelSelection {
  const flag = args[0]?.toLowerCase();
  const scope = flag ? MODEL_SCOPE_FLAGS[flag] : undefined;
  if (!scope) return { scope: "session", modelId: args[0] };
  return { scope, modelId: args[1] };
}

/**
 * 这一段此刻那个模型是哪来的：`agent`（跟随助手定义）还是 `session`（这一段自己覆盖过）。
 *
 * 旧版这一格是会话那一面算好的（`model.source`）。今天那一面不再交它：`name` / `vision` / `source`
 * 三格都要配置，而那一面的铁律是读口只读镜像（`dev-docs/ledger/SESSION-SURFACE.md` 第四节写着它
 * 归谁）。判据本身照旧版：行上那一格指不到模型、或者它与定义上那一格不是同一个，就是这一段自己覆盖的。
 */
async function modelSourceOf(api: CommandApi, session: ChatSession): Promise<ModelScope> {
  const view = rowOf(session);
  const { definition } = await api["config.agents.get"].query({ agentId: view.agentId });
  const definitionModelId = toDefinition(definition).modelId ?? null;
  return session.modelId !== null && session.modelId === definitionModelId ? "agent" : "session";
}

const cmdModel: CommandHandler = async ({ session, api, push, args, pick, ensureKey }) => {
  const config = await readConfig(api);
  const models = config.models;
  if (models.length === 0) {
    push(t("cmd.model.noModels"), "error");
    return;
  }

  const view = rowOf(session);
  const selection = parseModelSelection(args);
  const scopeName = t(`cmd.model.scope.${selection.scope}`);
  let chosen = selection.modelId;
  if (chosen !== undefined && !models.some((model) => model.id === chosen)) {
    push(
      t("cmd.model.unknown", { id: chosen, options: models.map((model) => model.id).join(" / ") }),
      "error",
    );
    return;
  }
  if (chosen === undefined) {
    const level = t(`cmd.model.scope.${await modelSourceOf(api, session)}`);

    const current = models.find((model) => model.id === session.modelId);
    const byEndpoint = new Map<string, ModelDefinition[]>();
    for (const model of models) {
      const key = endpointIdOf(model);
      const bucket = byEndpoint.get(key);
      if (bucket === undefined) byEndpoint.set(key, [model]);
      else bucket.push(model);
    }
    const endpointIds = [
      ...config.endpoints.map((endpoint) => endpoint.id).filter((id) => byEndpoint.has(id)),
      ...[...byEndpoint.keys()].filter((id) => !config.endpoints.some((e) => e.id === id)),
    ];
    const endpointName = new Map(
      config.endpoints.map((endpoint) => [endpoint.id, endpoint.name ?? endpoint.id] as const),
    );

    const endpointItems: SelectItem<string>[] = endpointIds.map((id) => ({
      label:
        id === current?.endpointId
          ? `${endpointName.get(id) ?? id}${t("common.current")}`
          : (endpointName.get(id) ?? id),
      value: id,
      hint: t("cmd.model.endpointHint", { count: byEndpoint.get(id)?.length ?? 0 }),
    }));
    const pickedEndpoint = await pick(
      t("cmd.model.endpointTitle", { scope: scopeName, level }),
      endpointItems,
    );
    if (pickedEndpoint == null) {
      push(t("cmd.model.cancelled"));
      return;
    }

    const items: SelectItem<string>[] = (byEndpoint.get(pickedEndpoint) ?? []).map((model) => {
      // 模型名那一格手写的文件里可以缺（宿主按 `?? id` 补，这一侧照同一句读）
      const label = model.name || model.id;
      return {
        label: model.id === session.modelId ? `${label}${t("common.current")}` : label,
        value: model.id,
        hint: model.id,
      };
    });
    const picked = await pick(
      t("cmd.model.title", {
        scope: scopeName,
        level,
        endpoint: endpointName.get(pickedEndpoint) ?? pickedEndpoint,
      }),
      items,
    );
    if (picked == null) {
      push(t("cmd.model.cancelled"));
      return;
    }
    chosen = picked;
  }

  const currentOfScope = async (): Promise<string | null | undefined> => {
    if (selection.scope === "session") return session.modelId;
    if (selection.scope === "global") return config.defaultModel;
    const { definition } = await api["config.agents.get"].query({ agentId: view.agentId });
    return toDefinition(definition).modelId;
  };
  if (chosen === (await currentOfScope())) {
    const alreadyScope =
      selection.scope === "session"
        ? t(`cmd.model.scope.${await modelSourceOf(api, session)}`)
        : scopeName;
    push(t("cmd.model.already", { scope: alreadyScope, id: chosen }));
    return;
  }

  const target = models.find((model) => model.id === chosen)!;
  const credential = resolveCredential(config, target.id);
  if (credential && !credential.configured) {
    push(t("cmd.model.keyMissing", { endpoint: credential.endpointName }));
    const ready = await ensureKey(credential.endpointId);
    if (!ready) {
      push(
        t("cmd.model.keyCancelled", {
          model: target.name || target.id,
          endpoint: credential.endpointName,
        }),
        "error",
      );
      return;
    }
  }
  const targetName = target.name || target.id;
  if (selection.scope === "session") {
    // 两件事今天是一条过程（`session.setModel`），只给模型那一格：档位那一格不动
    await session.setModel({ modelId: chosen });
    push(t("cmd.model.done", { scope: scopeName, name: targetName, id: chosen }));
    return;
  }
  if (selection.scope === "agent") {
    // 写完之后宿主自己把用着这条定义的活会话重装一遍（`reloadDefinition`）：这一侧不必再刷新什么
    await api["config.agents.update"].mutate({
      agentId: view.agentId,
      change: { modelId: chosen },
    });
    push(
      t("modelSwitch.summary", {
        name: targetName,
        id: chosen,
        agent: view.agentId,
        hint: t("modelSwitch.resetHint"),
      }),
    );
    return;
  }
  await api["settings.set"].mutate({ key: "defaultModel", value: chosen });
  push(t("cmd.model.done", { scope: scopeName, name: targetName, id: chosen }));
};

type ThinkScope = "session" | "agent";

const THINK_CLEAR = "__clear__";

/**
 * 这一段会话的思考档现状：档位表来自「这一段此刻指着的那个模型」，选中的那一档是行上那一格。
 *
 * 为什么不在这里再写一遍那四档的判据：`agentThinkingOf` 已经写着（表空 = 不可调、没设 = 跟随默认、
 * 设了但不在表里 = 手改过、其余 = 手动设的）。所以这里把「行上那一格」摆成定义那一格的形状交给它，
 * 而不是在命令层再推一次 —— 两处各推一次，某天多一档就只有一处认它。
 */
function sessionThinkingOf(
  session: ChatSession,
  definition: AgentDefinition,
  config: AppConfig,
): ThinkingState {
  return agentThinkingOf(
    {
      ...definition,
      modelId: session.modelId ?? definition.modelId,
      modelParams: modelParamsWithLevel(definition.modelParams, session.thinkingLevel),
    },
    config,
  );
}

const cmdThink: CommandHandler = async ({ session, api, push, args, pick }) => {
  const view = rowOf(session);
  const flag = args[0]?.toLowerCase();
  const scope: ThinkScope = flag === "-a" || flag === "--agent" ? "agent" : "session";
  const direct = scope === "agent" ? args[1] : args[0];

  const config = await readConfig(api);
  const definition = toDefinition(
    (await api["config.agents.get"].query({ agentId: view.agentId })).definition,
  );
  const thinking =
    scope === "agent"
      ? agentThinkingOf(definition, config)
      : sessionThinkingOf(session, definition, config);
  const modelId =
    scope === "agent"
      ? (definition.modelId ?? config.defaultModel ?? session.modelId)
      : (session.modelId ?? definition.modelId ?? config.defaultModel);
  const modelLabel = modelId ?? t("status.noModel");

  if (!isAdjustable(thinking)) {
    push(t("cmd.think.notAdjustable", { id: modelLabel }), "error");
    return;
  }
  const unknownLevel =
    direct !== undefined &&
    !thinking.levels.includes(direct) &&
    !(scope === "session" && direct === "default");
  if (unknownLevel) {
    push(t("cmd.think.unknown", { level: direct, options: thinking.levels.join(" / ") }), "error");
    return;
  }

  const current = thinking.source === "manual" ? thinking.selected : null;
  const cleared = scope === "session" ? current === null : thinking.source === "following_default";
  let answer = direct;
  if (answer === undefined) {
    const items: SelectItem<string>[] = [
      {
        label: `${t("cmd.think.followDefault")}${cleared ? t("common.current") : ""}`,
        value: scope === "session" ? "default" : THINK_CLEAR,
        hint: scope === "session" ? t("cmd.think.clearHintSession") : t("cmd.think.clearHintAgent"),
      },
      ...thinking.levels.map((value) => ({
        label: `${effortLabel(value)}${value === current ? t("common.current") : ""}`,
        value,
        hint: value,
      })),
    ];
    const levelText = thinkingView(thinking).text;
    const title =
      scope === "agent"
        ? t("cmd.think.titleAgent", { level: levelText })
        : t("cmd.think.titleSession", { level: levelText });
    const picked = await pick(title, items);
    if (picked == null) {
      push(t("cmd.think.cancelled"));
      return;
    }
    answer = picked;
  }

  const next = answer === "default" || answer === THINK_CLEAR ? null : answer;
  if (next === null ? cleared : current === next) {
    push(t("cmd.think.unchanged"));
    return;
  }

  if (scope === "session") {
    // `null` 在这里有一个明确的意思（跟随助手定义上那个档位）：所以那一格必须照发，不能省掉
    await session.setModel({ thinkingLevel: next });
    push(t("effort.summarySession", { label: effortLabelText(next), model: modelLabel }));
    return;
  }
  await api["config.agents.update"].mutate({
    agentId: view.agentId,
    change: { modelParams: modelParamsWithLevel(definition.modelParams, next) },
  });
  push(t("effort.summary", { label: effortLabelText(next), id: view.agentId, model: modelLabel }));
};

const cmdAgent: CommandHandler = async ({ session, api, push, args, pick }) => {
  const config = await readConfig(api);
  const definitions = await api["config.agents.list"].query();
  const list = agentListOf(definitions, config);
  const choices = listAgentChoices(config, list);
  if (choices.length === 0) {
    push(t("cmd.agent.noAgents"), "error");
    return;
  }

  let chosen = args[0];
  if (chosen !== undefined && !choices.some((choice) => choice.id === chosen)) {
    push(
      t("cmd.agent.unknown", {
        id: chosen,
        options: choices.map((choice) => choice.id).join(" / "),
      }),
      "error",
    );
    return;
  }
  if (chosen === undefined) {
    const items: SelectItem<string>[] = choices.map((choice) => ({
      label: `${choice.name}${choice.id === session.agentId ? t("common.current") : ""}`,
      value: choice.id,
      hint: choice.modelName,
    }));
    const picked = await pick(t("cmd.agent.title"), items);
    if (picked == null) {
      push(t("cmd.agent.cancelled"));
      return;
    }
    chosen = picked;
  }

  const check = checkAgentSwitch({ config, list, targetAgentId: chosen });
  if (!check.ok) {
    push(
      t("cmd.agent.unavailableReason", { name: check.name, reason: check.reason ?? "" }),
      "error",
    );
    return;
  }

  await api["settings.set"].mutate({ key: "defaultAgent", value: chosen });
  push(
    chosen === session.agentId
      ? t("cmd.agent.alreadyOn", { summary: check.summary })
      : check.summary,
  );
};

const cmdReload: CommandHandler = async ({ session, push }) => {
  const report = await session.reload();
  push(reloadLines(report).join("\n"));
};

/**
 * `/reload` 的回执文案。
 *
 * 回执上给用户看的三件：这一趟有没有东西被重装（`live`）、还在按旧配置跑的是哪几个项目
 * （`notRefreshed` 里 `live` 的那几条 —— 没有活物的项目没人在用，「仍按旧配置跑」无从谈起）、
 * 与核心那两份读成了没有（`errors`）。
 *
 * 「变了什么」不在这张回执里 —— 客户端手里刚拿过 `config.get` 与 `config.agents.list`，前后比对是
 * 它自己一行的事。没读成的那一份，「哪一份」在 `stage` 里、「为什么」在 `reason` 里 —— 用户要的
 * 是后者，所以 `stage` 不上屏。
 */
function reloadLines(report: WorkspaceReload): string[] {
  const lines = [report.live ? t("cmd.reload.done") : t("cmd.reload.idle")];
  const stale = report.notRefreshed.filter((one) => one.live).map((one) => one.cwd);
  if (stale.length > 0) {
    lines.push(t("cmd.reload.stale", { cwds: stale.join(t("common.listSeparator")) }));
  }
  if (report.errors.length > 0) {
    lines.push(
      t("cmd.reload.errors", { reasons: report.errors.map((item) => item.reason).join("；") }),
    );
  }
  return lines;
}

const cmdMcp: CommandHandler = async ({ session, api, push, args, openWizard }) => {
  const rawScope = args[0];
  const explicit = parseMcpScope(rawScope);
  if (rawScope && !explicit) {
    push(t("cmd.mcp.unknownScope", { scope: rawScope }), "error");
    return;
  }
  let scope = explicit;
  if (scope === null) {
    // 起始那一层看这个项目下写着哪几层（宿主到此为止就那些）—— 走表：入参与出参两道校验
    // 与 `ClientError` 那一种失败都在那一层，宿主没装 mcp 那一颗时它答的是一句 `procedure-missing`
    const { servers } = await api["config.mcp.list"].query({
      workspaceId: rowOf(session).workspaceId,
    });
    scope = pickStartScope(servers);
  }
  await openWizard({ kind: "mcp", scope });
};

const cmdLang: CommandHandler = async ({ push, args, refreshLocale, api, logger }) => {
  const wanted = args[0]?.toLowerCase();
  const picked = SUPPORTED_LOCALES.find((locale) => locale === wanted);
  if (wanted && !picked) {
    push(t("cmd.lang.unknown", { lang: wanted }), "error");
    return;
  }
  const target = picked ?? (getLocale() === "zh" ? "en" : "zh");
  const { settings } = await api["settings.set"].mutate({ key: "language", value: target });
  // 回执那一张表里读回「现在真生效的那一门」：不拿打算写的那个值顶上（宿主可能把它折成别的一档）
  const applied = normalizeLocale(preferencesOf(settings).language);
  if (!applied) return;
  await persistLocale(applied, logger);
  refreshLocale();
  push(t("notice.languageChanged"));
};

const HOST_PACKAGE = "@ai-zen/agents-host";

const cmdUpgrade: CommandHandler = async ({
  api,
  push,
  exit,
  runNpm,
  pick,
  hostMode,
  hostLauncher,
  waitHost,
}) => {
  const npm = runNpm ?? defaultRunNpm;

  // 远端那一台只有它自报「这台机器上有人能在装完包之后把它重新拉起来」时才升得动：装包只能发生在它那台
  // 机器上，宿主自己既不装包、也不 exec 回自己（PRD 4.5）。它说没有、或者旧宿主没报这一格（不知道），
  // 都按今天这一句收场、一个字节都不发 —— 发了的结果是它写下 pin 然后退出，那一台就此没了，界面还在
  // 转圈。判据只能是 `true`：缺省值按「没有」读才是保守的那一边
  if (hostMode !== "local" && hostLauncher !== true) {
    push(t("这一台是远端按地址连的：它那台机器上没有替我装包的路，升级这一步做不了"), "error");
    return;
  }

  push(t("download.stage.resolving"));
  const tags = await readDistTags(npm, HOST_PACKAGE);
  const target = tags === undefined ? undefined : pickNewest(Object.values(tags));
  if (target === undefined) {
    push(t("cmd.upgrade.tagsFailed", { pkg: HOST_PACKAGE }), "error");
    return;
  }

  const status = await readHostStatus(cliEnv());
  if (!status.running) {
    push(status.reason, "error");
    return;
  }
  const current = status.host.version;
  const order = compareVersions(target, current);
  if (order !== null && order <= 0) {
    push(t("cmd.upgrade.newest", { version: current }));
    return;
  }
  push(t("cmd.upgrade.found", { current, target }));

  const choice = await pick(
    t("cmd.upgrade.confirmTitle", {
      current,
      target,
      installing: t("download.stage.installing"),
      starting: t("download.stage.starting"),
    }),
    [
      { label: t("cmd.upgrade.confirm"), value: "yes" },
      { label: t("cmd.upgrade.cancel"), value: "no" },
    ],
  );
  if (choice !== "yes") {
    push(t("cmd.upgrade.cancelled", { current }));
    return;
  }

  push(t("cmd.upgrade.handoff", { version: target }));
  let accepted: { version: string };
  try {
    accepted = await api["host.upgrade"].mutate({ version: target });
  } catch (error: unknown) {
    push(
      t("cmd.upgrade.rejected", { version: target, error: failureText(error), current }),
      "error",
    );
    return;
  }
  // 本机那一台：这一版随后由这一侧按 pin 用 npx 拉起来，那一刻不在界面上 —— 回连接屏，不再探
  if (hostMode === "local") {
    exit({ backToConnect: t("cmd.upgrade.backToConnect", { version: accepted.version }) });
    return;
  }
  // 远端那一台：这条连接马上断，等那一台的启动方式按 pin 把它拉回来。三种结果各一句：
  // 回来的就是这一版 / 起来的是另一版 / 等满上界也没回来
  push(t("cmd.upgrade.waiting", { version: accepted.version }));
  const wait = waitHost ?? ((wanted: string) => waitForHostReturn(cliEnv(), wanted));
  const outcome = await wait(accepted.version);
  if (outcome.kind === "returned") {
    exit({ backToConnect: t("cmd.upgrade.remoteDone", { version: outcome.version }) });
    return;
  }
  if (outcome.kind === "wrong-version") {
    exit({
      backToConnect: t("cmd.upgrade.remoteWrongVersion", {
        version: accepted.version,
        actual: outcome.version,
      }),
    });
    return;
  }
  exit({
    backToConnect: t("cmd.upgrade.remoteNotBack", {
      version: accepted.version,
      seconds: Math.max(1, Math.round(outcome.waitedMs / 1000)),
    }),
  });
};

const cmdKey: CommandHandler = async ({ openKeyEditor }) => {
  await openKeyEditor();
};

/**
 * 交接方式两档（宿主那一侧 `Document.ts` 的同名枚举）：`self` 是这一段自己的 agent 接着写，
 * `summary` 是另起一台一次性执行体拿序列化的历史去摘。
 */
type HandoffMode = "self" | "summary";

/**
 * 交接方式问一句：一格单选，候选与宿主撞软线那张表同一份（`handoff/Ask.ts` 的三个候选里去掉
 * 「不交接」—— 命令是用户自己敲的，取消就是按 `Esc`，不必在表里再放一条「不交接」）。
 *
 * 为什么这一问在客户端而不是靠宿主那一张表：宿主只在撞软线那一拍出表（`Ask.ts` 的 `askOnSoftLine`），
 * 手动的 `handoff.start` 是「调用方点名 `mode`」，不给就按缺省 `mode = "self"` 直接开跑
 *（`Document.ts` 的 `startDocument`）。从前这一层把不写 `mode` 当成「交给宿主去问」，于是 `/handoff`
 * 一敲就按缺省跑了自交接 —— 用户从没选过。现在在这一层问，答完把选的那一档显式发出去。
 */
async function pickHandoffMode(pick: ChatCommandHost["pick"]): Promise<HandoffMode | null> {
  const picked = await pick(t("cmd.handoff.modeTitle"), [
    { label: t("cmd.handoff.modeSelf"), value: "self", hint: "self" },
    { label: t("cmd.handoff.modeSummary"), value: "summary", hint: "summary" },
  ]);
  return picked === "self" || picked === "summary" ? picked : null;
}

function handoffCommand(
  kind: "document" | "swap",
  texts: { empty: string; started: string },
): CommandHandler {
  return async ({ session, push, args, pick }) => {
    const raw = args[0]?.toLowerCase();
    let mode: HandoffMode | undefined = raw === "self" || raw === "summary" ? raw : undefined;
    if (raw !== undefined && mode === undefined) {
      push(t("cmd.handoff.unknownMode", { who: raw }), "error");
      return;
    }
    if (!session.messages.some((message) => message.role === AgentNS.Role.User)) {
      push(t(texts.empty), "error");
      return;
    }
    if (mode === undefined) {
      const picked = await pickHandoffMode(pick);
      if (picked === null) {
        push(t("cmd.handoff.cancelled"));
        return;
      }
      mode = picked;
    }
    await session.handoffStart({ kind, mode });
    push(t(texts.started));
  };
}

const cmdHandoff = handoffCommand("document", {
  empty: "cmd.handoff.empty",
  started: "cmd.handoff.started",
});

const cmdMigrate = handoffCommand("swap", {
  empty: "cmd.migrate.empty",
  started: "cmd.migrate.started",
});

const cmdVersion: CommandHandler = async ({ push }) => {
  const unknown = t("cmd.version.hostUnknown");
  // 宿主那三格与 `--server-status` 是同一个读数（`host-status.ts`）：两处各自探一次活，就会出现
  // 「状态栏说在跑、`/version` 说未知」这种自相矛盾
  const status = await readHostStatus(cliEnv());
  push(
    t("cmd.version.line", {
      cli: CLI_VERSION,
      host: status.running ? status.host.version : unknown,
      sdk: status.running ? status.host.sdk : unknown,
      core: status.running ? status.host.core : unknown,
    }),
  );
};

const cmdError: CommandHandler = async ({ push, args, showDetail }) => {
  const failures = recentFailures();
  if (failures.length === 0) {
    push(t("cmd.error.none"));
    return;
  }
  const wanted = args[0];
  const index = wanted === undefined ? 1 : Number(wanted);
  if (!Number.isInteger(index) || index < 1 || index > failures.length) {
    push(t("cmd.error.range", { n: failures.length }), "error");
    return;
  }
  const failure = failures[index - 1]!;
  await showDetail(t("cmd.error.title", { index, total: failures.length }), failureLines(failure));
};

const cmdHelp: CommandHandler = async ({ push, modules }) => {
  const lines = [t("cmd.help.title")];
  // 与斜杠菜单同一份（`matchCommandHints` 也过 `getCommandHints(modules)`）：两处各筛一次，
  // 就会有一处把宿主没装的那几条印出来
  for (const hint of getCommandHints(modules)) {
    lines.push(`  ${hint.label}  ${hint.description}`);
  }
  push(lines.join("\n"));
};

const cmdExit: CommandHandler = async ({ doExit }) => {
  await doExit();
};

const cmdDelete: CommandHandler = async ({ session, api, push, pick, exit, dropSession }) => {
  const view = rowOf(session);
  // 代价由宿主数（`session.cost`）：消息与素材各几条是账上的事实，客户端从镜像里数一遍数不准
  // —— 历史里有一条不落库的系统提示词，工具消息又从不落库
  const cost = await session.cost();

  const choice = await pick(
    t("cmd.delete.title", {
      name: sessionLabel(view),
      messages: cost.messages,
      assets: cost.assets,
    }),
    [
      { label: t("cmd.delete.confirm"), value: "yes" },
      { label: t("cmd.delete.cancel"), value: "no" },
    ],
  );
  if (choice !== "yes") {
    push(t("cmd.delete.cancelled"));
    return;
  }

  const removed = await session.remove();
  const done = t("cmd.delete.done", { messages: removed.messages, assets: removed.assets });

  dropSession(session.sessionId);

  await moveAfterGone(
    { api, notice: push, exit },
    {
      gone: [session.sessionId],
      scope: { workspaceId: view.workspaceId },
      notice: done,
      emptyHint: t("cmd.delete.noOtherSession"),
      whenEmpty: "stay",
    },
  );
};

const cmdKill: CommandHandler = async ({ session, api, liveSessions, push, args, pick }) => {
  const typed = args.join(" ").trim();
  let target: KillCandidate;
  if (typed === "") {
    const view = rowOf(session);
    target = { id: session.sessionId, name: sessionLabel(view) };
  } else {
    const matched = matchSession(await killCandidates({ session, api, liveSessions }), typed);
    if ("problem" in matched) {
      push(matched.problem, "error");
      return;
    }
    target = matched.session;
  }

  const facts = await killFacts({ session, api, liveSessions }, target.id);
  if (facts.alive === false) {
    push(t("cmd.kill.alreadyDead", { name: target.name }));
    return;
  }

  const choice = await pick(t("cmd.kill.title", { name: target.name, pending: facts.pending }), [
    { label: t("cmd.kill.confirm"), value: "yes" },
    { label: t("cmd.kill.cancel"), value: "no" },
  ]);
  if (choice !== "yes") {
    push(t("cmd.kill.cancelled"));
    return;
  }

  // `/kill` 打的是**任意一段**（带 id 或名字时不是当前这一段），所以它落在这一层的这一条过程上，
  // 而不是 `ChatSession.close()` 那一手（那一手只关自己这一段）
  await api["session.close"].mutate({ sessionId: target.id });
  push(t("cmd.kill.done", { name: target.name }));
};

type KillCtx = Pick<ChatCommandHost, "session" | "api" | "liveSessions">;

interface KillCandidate {
  id: string;
  name: string;
}

async function killCandidates(ctx: KillCtx): Promise<KillCandidate[]> {
  const rows = (
    await ctx.api["session.list"].query({ workspaceId: rowOf(ctx.session).workspaceId })
  ).sessions;
  const found = new Map<string, KillCandidate>(
    rows.map((row) => [row.id, { id: row.id, name: row.name }]),
  );
  for (const live of ctx.liveSessions) {
    if (!found.has(live.sessionId))
      found.set(live.sessionId, { id: live.sessionId, name: live.name });
  }
  return [...found.values()];
}

function matchSession(
  candidates: readonly KillCandidate[],
  typed: string,
): { session: KillCandidate } | { problem: string } {
  const exact = candidates.filter((item) => item.id === typed);
  if (exact.length === 1) return { session: exact[0]! };
  const prefixed = candidates.filter((item) => item.id.startsWith(typed));
  if (prefixed.length === 1) return { session: prefixed[0]! };
  const named = candidates.filter((item) => item.name === typed);
  if (named.length === 1) return { session: named[0]! };

  const many = prefixed.length > 1 ? prefixed : named.length > 1 ? named : null;
  if (many !== null) {
    return {
      problem: t("cmd.kill.ambiguous", {
        arg: typed,
        n: many.length,
        ids: many.map((item) => shortId(item.id)).join(t("common.listSeparator")),
      }),
    };
  }
  return { problem: t("cmd.kill.unknown", { arg: typed }) };
}

interface KillFacts {
  alive: boolean | null;
  pending: number;
}

async function killFacts(ctx: KillCtx, sessionId: string): Promise<KillFacts> {
  if (sessionId === ctx.session.sessionId) {
    return { alive: ctx.session.alive, pending: ctx.session.inboxPending };
  }
  const live = ctx.liveSessions.find((row) => row.sessionId === sessionId);
  if (live !== undefined) return { alive: live.alive, pending: live.inboxPending };
  // 这一段不在本进程里：问一次它此刻的样子。旧版这里读的是 `live !== null`，今天那一格是
  // 视图上的 `alive`（`session.open` 把活物那几格平铺在视图上了）
  const snapshot = await ctx.api["session.open"].query({ sessionId });
  return { alive: snapshot.session.alive, pending: snapshot.inbox.length };
}

const cmdShutdown: CommandHandler = async ({ api, push, pick, exit }) => {
  const choice = await pick(t("cmd.shutdown.title"), [
    { label: t("cmd.shutdown.confirm"), value: "yes" },
    { label: t("cmd.shutdown.cancel"), value: "no" },
  ]);
  if (choice !== "yes") {
    push(t("cmd.shutdown.cancelled"));
    return;
  }
  await api["host.shutdown"].mutate();
  exit({ backToConnect: t("cmd.shutdown.done") });
};

const HANDLERS: Record<CommandName, CommandHandler> = {
  new: cmdNew,
  load: cmdLoad,
  sessions: cmdSessions,
  ws: cmdWs,
  pin: cmdPin,
  back: cmdBack,
  rename: cmdRename,
  title: cmdTitle,
  form: cmdForm,
  editor: cmdEditor,
  clear: cmdClear,
  free: cmdFree,
  low: cmdLow,
  brief: cmdBrief,
  config: cmdConfig,
  model: cmdModel,
  think: cmdThink,
  agent: cmdAgent,
  mcp: cmdMcp,
  key: cmdKey,
  reload: cmdReload,
  upgrade: cmdUpgrade,
  lang: cmdLang,
  handoff: cmdHandoff,
  migrate: cmdMigrate,
  version: cmdVersion,
  error: cmdError,
  help: cmdHelp,
  kill: cmdKill,
  delete: cmdDelete,
  shutdown: cmdShutdown,
  exit: cmdExit,
};

export async function runCommand(name: string, raw: string, host: ChatCommandHost): Promise<void> {
  const canonical = canonicalCommandName(name);
  if (!canonical) {
    host.notice(t("cmd.unknown", { cmd: raw }), "error");
    return;
  }
  // 忙闲读 `state`（会话那一面折出来的三档），不读 `status`：`status` 是流上那一片，它的 `unknown`
  // 不是「闲」—— 拿它判「能不能改模型」，一条看不见的会话会被放行，而宿主那一侧紧接着就会拒
  const state = host.session.state;
  if (commandNeedsIdle(canonical) && state !== "idle" && state !== null) {
    host.notice(t("cmd.needsIdle", { name: `/${canonical}` }), "error");
    return;
  }
  const context: CommandContext = {
    ...host,
    name: canonical,
    raw,
    args: parseCommandArgs(raw),
    push: (text, tone = "info") => host.notice(text, tone),
  };
  try {
    await HANDLERS[canonical](context);
  } catch (error: unknown) {
    host.notice(t("cmd.failed", { name: canonical, error: failureText(error) }), "error");
  }
}
