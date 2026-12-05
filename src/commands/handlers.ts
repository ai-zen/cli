/**
 * 斜杠命令执行器 —— 表驱动：元数据在 `commands/registry.ts`，处理器在本文件末尾的 `HANDLERS` 表，
 * 两者以 `Record<CommandName, CommandHandler>` 绑定，于是「新增命令忘了写处理器」是编译错误。
 *
 * 命令层只做三件事：解析输入、调一个方法、把结果说成一句给用户的话。规则不在这里算 —— 模型能不能用、
 * 会话怎么排、撤回删掉什么，全部问契约；命令层不读盘，也不持有第二份配置。
 *
 * 它不碰渲染：这条边界由 `scripts/check-imports.mjs` 对着产物验。
 */
import { AgentNS } from "@ai-zen/agents-core";
import type { LogSink } from "@ai-zen/agents-logger";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentListOf, toDefinition } from "../agents-store.js";
import { resolveCredential } from "../config-editor.js";
import { checkAgentSwitch, listAgentChoices } from "../agent-switch.js";
import { STAGE_TEXT } from "../host-stage.js";
import { CLI_VERSION } from "../version.js";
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
import type { LiveSession } from "../sessions-registry.js";
import type {
  ChatSessionLike,
  FormAnswerView,
  FormSchemaView,
  HostConnection,
  MessageInput,
  NoticeTone,
  ScopeReloadReport,
  SessionSnapshot,
  WorkspaceSnapshot,
} from "../session/types.js";
import { openInSystemEditor, systemEditorCommand } from "../system-editor.js";
import { truncate } from "../text.js";
import { compareVersions, pickNewest } from "../version-compare.js";
import {
  listWorkspaces,
  rememberWorkspace,
  useOrRegisterWorkspace,
  workspaceHint,
  type WorkspaceHost,
} from "../workspace.js";
import {
  canonicalCommandName,
  commandNeedsIdle,
  getCommandHints,
  parseCommandArgs,
  type CommandName,
} from "./registry.js";
import { type SelectItem, type WizardEntryStep } from "./types.js";

/**
 * 宿主（屏幕）提供给命令层的能力 —— 只留命令层真正用得上的那些。
 *
 * 类型面里没有 `react`：一旦命令层能拿到 setter，它就能把「弹个选择器」写成「改一块渲染状态」，
 * 而那条代码在无头宿主（测试、将来的脚本模式）里跑不起来。
 */
export interface ChatCommandHost {
  session: ChatSessionLike;
  /** 这次连的是哪台宿主（是不是本机 + 记忆键）：`/ws` 靠它决定能不能默认当前目录、记忆记在哪一格 */
  workspaceHost: WorkspaceHost;
  /** 日志出口：只有 `/ws` 的「上次进入的那个」与 `/lang` 的偏好写它 —— 写不进去不该拦住命令，也不静默丢弃 */
  logger: LogSink;
  /** 会话域与工作区直连的那一面：`workspace.*` 与 `config.get` 都从这里问 procedure */
  api: HostConnection["api"];
  /** 通知通道：命令反馈（切换结果 / 交接路径 …）走独立栏位，不进 `messages` */
  notice: (text: string, tone?: NoticeTone) => void;
  /** 清屏（保留上下文）：把转录显示起点推到最新 */
  clearTranscript: () => void;

  /** 结束这一屏并把去向交给上层（`restart` 重挂载 / `load` 换一段会话） */
  exit: (value?: CommandExitValue) => void;
  suspendTerminal: (fn: () => void | Promise<void>) => Promise<void>;
  openWizard: (step: WizardEntryStep) => Promise<void>;
  /** `/key`：当前模型所用端点的密钥屏（与首启 / `/model` 共用的那一个入口） */
  openKeyEditor: () => Promise<unknown>;
  /** 让某个端点的密钥就位：开密钥屏、等它关闭、再读一次配置。`false` = 用户放弃，调用方不该继续（切过去也发不出请求） */
  ensureKey: (endpointId: string) => Promise<boolean>;
  doExit: () => void;
  /** 弹选择器并等用户作答（取消 / Esc 为 `null`）；覆盖层怎么画由宿主决定 */
  pick: (title: string, items: SelectItem<string>[]) => Promise<string | null>;
  /** 弹一张表单并等用户填完（与宿主发来的那张表同一个面板） */
  askForm: (title: string, schema: FormSchemaView) => Promise<FormAnswerView | null>;
  /** 跑一次 npm（`/upgrade` 查 dist-tags）；不写就用缺省实现，用例换成假的，于是 CI 里不连 registry */
  runNpm?: RunNpm;
  /** `/new`：同一个 AgentDefinition、当前工作区另开一段，返回新会话 id。归注册表：`session.reset()` 会让旧那一段的订阅当场消失 */
  newSession: () => Promise<string>;
  /**
   * 把一段会话从本进程的登记里摘掉（连同订阅）。怎么摘是登记表的事：绕过它去动内部字段，下一次就会有
   * 人从另一个入口重复一份同样的清理。id 不在登记里时是空操作。
   */
  dropSession: (sessionId: string) => void;
  /**
   * 「这次删除是本进程自己叫的」：宿主的 `session.removed` 到得比回执早，不登记的话屏幕会先被惊动一次、
   * 紧接着命令自己的收尾又来一次。期间回来的事件只摘登记，收尾由发起删除的那条命令做。
   */
  expectOwnRemoval: () => () => void;
  /** 本进程挂着的会话：一份快照而不是查询函数 —— 存一份会自己变的引用反而要管它何时过期 */
  liveSessions: readonly LiveSession[];
  setInputText: (text: string) => void;
  /** 触发一次界面重渲染（`/lang` 之后）：`t()` 是模块级函数，语言变了已渲染的文案不会自己更新 */
  refreshLocale: () => void;
}

/** 「结束这一屏」的去向（`tui/index.tsx` 的重挂载分支读它）；写在这里是为了「少传一个 sessionId」是编译错误 */
export interface CommandExitValue {
  /** 重挂载这一屏（`/back` 之后消息变短，显示起点随之归零） */
  restart?: boolean;
  /** 换成另一段会话（`/load`） */
  load?: { sessionId?: string };
  messages?: AgentNS.Message[];
  sessionId?: string;
  /** 重挂载后预填到输入框的文字（`/back` 把被撤回的那条消息放回来） */
  initialInput?: string;
  /** 与 `initialInput` 是同一次回填的两半：文字进草稿、Asset 挂回输入 */
  initialAssetIds?: string[];
  /** 重挂载后在新屏上说一次（旧实例的通知栏跟着卸载了，不带过去就什么都不说） */
  notice?: string;
  /** 回连接屏并显示这句话（`/shutdown` 之后：连宿主都没了，得回到「连哪台」那一步） */
  backToConnect?: string;
}

/** 单个命令的执行上下文：宿主能力 + 已解析的参数 */
export interface CommandContext extends ChatCommandHost {
  /** 命中命令的主名（别名已归一：`/effort` → `think`、`/quit` → `exit`） */
  name: CommandName;
  /** 原始输入（含 `/`），用于「未知命令」等场景回显 */
  raw: string;
  /** 首个 token 之后的参数（`/migrate summary` → `["summary"]`） */
  args: string[];
  /** 通知（默认 info 语气） */
  push: (text: string, tone?: NoticeTone) => void;
}

type CommandHandler = (ctx: CommandContext) => Promise<void>;

/** 抛出值转成一句可读的文本（宿主给的 `message` 本来就能上屏，非 `Error` 的兜一下） */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 一段消息内容里的文字（撤回列表的标签、回填输入框都用它）。
 *
 * 只取 `text` 段：图片 / 文件段没有可放回输入框的文字形态。Asset 那半在 `MessageInput.assetIds`
 * 里（`session.revert` 从段上的本地标记拆出来），与文字一起回填。
 */
function textOf(content: AgentNS.MessageContent | undefined): string {
  if (content === undefined) return "";
  if (typeof content === "string") return content;
  const parts: string[] = [];
  for (const section of content) if (section.type === "text") parts.push(section.text);
  return parts.join("\n");
}

/**
 * 内容段上的本地 Asset 标记（指向数据根下的一份 Asset）。
 *
 * 写它的是 `user-content.ts` 的 `contentOfInput`（宿主的 `ASSET_ID_KEY` 是同一个词）；
 * 这里只读，不改它的含义 —— 数「这一段引用到了几份 Asset」靠的就是这个标记。
 */
const ASSET_ID_KEY = "__asset_id";

/**
 * 这一段消息引用到了几份 Asset（按 id 去重：同一张图被引用两次只算一份）。
 *
 * 数的是快照里的事实：`session.open` 回的那一份消息，而不是本地镜像的旧样子 —— 别处（另一台
 * 终端）刚发的那张图也算在代价里。参数的形状故意写得宽（只要「有一格 `content`」）：
 * `session.open` 出来的消息行是宿主那一份，不把本层绑在 core 的完整 `Message` 上。
 */
function referencedAssetCount(messages: readonly { content?: unknown }[]): number {
  const ids = new Set<string>();
  for (const message of messages) {
    const content = message.content;
    // 纯文本消息（`content` 是字符串）里没有 Asset 段：没东西可数
    if (!Array.isArray(content)) continue;
    for (const section of content as Record<string, unknown>[]) {
      const assetId = section[ASSET_ID_KEY];
      if (typeof assetId === "string") ids.add(assetId);
    }
  }
  return ids.size;
}

/**
 * `/new` —— 同一个 AgentDefinition、当前选中的工作区另开一段会话（不打断当前那一段）。
 *
 * 四件事分开说清：
 *
 *   · 新会话由注册表开（`newSession`）：它知道这一段用的 AgentDefinition 与 `/ws` 选过的工作区，
 *     而开完之后那一段立刻在注册表里（下一步切过去只是接成它的听众）；
 *   · 旧那一段什么都不动：它留在注册表里继续跑，订阅也在（宿主本来就不随客户端换屏停跑）；
 *   · 切过去走 `load` 那一支重挂载：换一段会话要换一整套事实（消息、模型、思考档、目录），这不是
 *     「改一个字段」；
 *   · 「已开始新会话」随着 `notice` 带到新屏 —— 旧屏的通知栏已经跟着卸载了。
 */
const cmdNew: CommandHandler = async ({ newSession, exit }) => {
  const sessionId = await newSession();
  exit({ load: { sessionId }, notice: t("cmd.new.started") });
};

/**
 * `--all`：把每个工作区的会话合成一份（`/load --all`、`/sessions --all` 的那一条路）。
 *
 * 宿主没有「全库列会话」这条口：`session.list` 的 `workspaceId` 是必填的，也不为取数的便利加接口。
 * 所以这一趟由客户端编排 —— 先 `workspace.list` 取项目，再逐个 `session.list`（顺序与重排见
 * `sessionsWithWorkspace`）。
 */
async function listSessionsEverywhere(api: HostConnection["api"]): Promise<SessionSnapshot[]> {
  return (await sessionsWithWorkspace(api)).map((item) => item.session);
}

/** 一段会话 + 它属于哪个项目（跨项目列表里每一行都要说得出这一格） */
interface SessionWithWorkspace {
  session: SessionSnapshot;
  /** 项目名（`workspace.list` 那一行上的；列表上印的是这个，不是 id） */
  workspaceName: string;
}

/**
 * 每个项目各取一次会话，合并后重排 —— `/sessions --all` 与「一段会话没了之后去哪儿」共用这一趟。
 *
 * 排序用宿主那一条规矩（置顶优先，再按最后活动时刻倒序）：单个项目里它已经排好了，拼起来的这一份
 * 没人替你排。多带一格 `workspaceName`，因为跨项目列时同名会话分不开（那是 `workspace.list`
 * 上的一手事实，不是推的）。
 */
async function sessionsWithWorkspace(api: HostConnection["api"]): Promise<SessionWithWorkspace[]> {
  const workspaces = await api.workspace.list.query();
  const perWorkspace = await Promise.all(
    workspaces.map(async (workspace) => ({
      workspace,
      sessions: await api.session.list.query({ workspaceId: workspace.id }),
    })),
  );
  return perWorkspace
    .flatMap(({ workspace, sessions }) =>
      sessions.map((session) => ({ session, workspaceName: workspace.name })),
    )
    .sort(
      (a, b) =>
        Number(b.session.pinned) - Number(a.session.pinned) ||
        b.session.updatedAt - a.session.updatedAt,
    );
}

/** `moveAfterGone` 要的那一面（命令宿主与屏幕都拿得出这三样） */
export type GoneHost = Pick<ChatCommandHost, "api" | "notice" | "exit">;

/** 一段（或一批）会话没了之后去哪里 */
export interface AfterGone {
  /** 已经没了的那几段：找下一段时跳过它们（宿主那份列表可能还带着，尤其是并发删的那几段） */
  gone: readonly string[];
  /**
   * 在哪儿找下一段：同一项目里（`/delete`、别处删掉了这一屏那段），还是这整台宿主上
   * （`/ws delete` —— 那个项目整个没了，所以在别的项目里找）。
   */
  scope: { workspaceId: string } | "anywhere";
  /** 上屏的那一句：已经没了这件事本身（「已删掉这一段会话…」/「这一段会话已经被删掉了」） */
  notice: string;
  /** 一个去处都没有时补的那一句（一定会点到 `/new`） */
  emptyHint: string;
  /**
   * 一个去处都没有时往哪去：
   *
   *   · `connect` —— 回连接屏（这一屏正看着的那一段已经没了，没有会话可看）；
   *   · `stay` —— 留在这一屏（`/delete` 收尾的做法：删掉了就删掉了，没地方可换只是下一句说明）。
   */
  whenEmpty: "connect" | "stay";
}

/**
 * 一段（或一批）会话没了之后怎么收尾：`/delete`、`/ws delete`、以及「别处删掉了这一屏那一段」共用。
 * 找下一段 → 切过去 → 都没有就说明白，两档都点到 `/new`。不替用户开新会话：开一段是 `/new` 的事。
 * 摘登记不在这里：调用方先 `dropSession`，别处删掉的那一条由注册表自己摘。
 */
export async function moveAfterGone(host: GoneHost, after: AfterGone): Promise<void> {
  const rows =
    after.scope === "anywhere"
      ? await listSessionsEverywhere(host.api)
      : await host.api.session.list.query({ workspaceId: after.scope.workspaceId });
  const gone = new Set(after.gone);
  const next = rows.find((row) => !gone.has(row.id));

  if (next === undefined) {
    if (after.whenEmpty === "stay") {
      host.notice(after.notice);
      host.notice(after.emptyHint);
      return;
    }
    // 回连接屏：那一屏上只摆一句话，两句都得带上，否则用户不知道「为什么回到这儿」
    host.exit({ backToConnect: `${after.notice}\n${after.emptyHint}` });
    return;
  }
  host.exit({
    load: { sessionId: next.id },
    notice: `${after.notice}\n${t("cmd.delete.switched", { name: sessionLabel(next) })}`,
  });
}

/**
 * `/load [-a|--all]` —— 换一段已有会话。
 *
 * 换会话等于换一整套状态（消息、模型、思考档、工作目录），所以交给上层重挂载；旧那一段留在注册表里
 * 继续跑，切回去它还在。`--all` 的跨项目合并由客户端编排：宿主的 `session.list` 只按工作区列。
 */
const cmdLoad: CommandHandler = async ({ session, api, push, args, exit, pick }) => {
  // 只认这两个写法：其余参数一直是被忽略的（`/load` 从来没有按名字过滤）
  const allWorkspaces = args.some((arg) => arg === "--all" || arg === "-a");
  const sessions = allWorkspaces
    ? await listSessionsEverywhere(api)
    : await api.session.list.query({ workspaceId: session.workspaceId });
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
  // 全量交给选择器：候选比屏幕高时它自己滚动（顺序仍是宿主排好的那个）
  const title = allWorkspaces ? t("cmd.load.titleAll") : t("cmd.load.titleReplacing");
  const choice = await pick(title, allItems);
  if (choice == null) {
    push(t("cmd.load.cancelled"));
    return;
  }
  exit({ load: { sessionId: choice } });
};

/**
 * 列表里的一行：宿主那一份会话行，加上本进程对它说得出的那一点活值。
 *
 * 会话行本身（名字、id、模型、两个时刻、置顶、属于哪个项目）从 `session.list` 来 —— 那是宿主的
 * 事实。活值（忙闲 / 存活 / 在忙什么 / 排队条数）只有这一进程订阅着的那几段说得出来（注册表的
 * `LiveSession`），所以这一格是 `null` 或那一份，没有第三种。
 */
interface SessionListRow {
  session: SessionSnapshot;
  /** 这一段属于哪个项目（只在跨项目列时印；同一个项目里的每一行都重复说一遍是废字） */
  workspaceName: string | null;
  live: LiveSession | null;
}

/**
 * `/sessions`（别名 `/ps`）—— 列会话，选中即切。
 *
 * `--all` 的跨项目合并由客户端编排，合并后按宿主那条规矩重排（置顶优先 + 最后活动时刻倒序）。
 * 不筛「活着的」：没有 Agent 的会话也能切过去看，要发消息才唤醒。忙闲那一格只说本进程订阅着的那几段
 * （`liveSessions`），其余不把「不知道」写成「处理中」。
 */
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
  // 只认这两个写法（与 `/load` 同一套：其余参数一直是被忽略的）
  const allWorkspaces = args.some((arg) => arg === "--all" || arg === "-a");
  const live = new Map(liveSessions.map((item) => [item.sessionId, item]));
  const listed: SessionListRow[] = allWorkspaces
    ? (await sessionsWithWorkspace(api)).map((item) => ({
        session: item.session,
        workspaceName: item.workspaceName,
        live: live.get(item.session.id) ?? null,
      }))
    : (await api.session.list.query({ workspaceId: session.workspaceId })).map((row) => ({
        session: row,
        workspaceName: null,
        live: live.get(row.id) ?? null,
      }));

  if (listed.length === 0) {
    // 一条都没有：给一句能照着做的话（不是「没有数据」那种没有下一步的句子）
    push(t(allWorkspaces ? "cmd.sessions.noneAll" : "cmd.sessions.none"));
    return;
  }
  if (listed.length === 1 && listed[0]!.session.id === currentId) {
    // 只有当前这一段：弹一个只有一行的选择器等于让用户确认一件已经成立的事
    push(t("cmd.sessions.onlyOne"));
    return;
  }

  const items: SelectItem<string>[] = listed.map((row) => ({
    label: `${sessionLabel(row.session)}${row.session.id === currentId ? t("common.current") : ""}`,
    value: row.session.id,
    hint: sessionHint(row),
  }));
  // 全量交给选择器（顺序是上面那一条算的，不在这里重排）：候选比屏幕高时它自己滚动
  const choice = await pick(t("cmd.sessions.title"), items);
  if (choice == null) {
    // Esc / 覆盖层被关掉：任何会话的存活状态都不动，这一屏也不换
    push(t("cmd.sessions.cancelled"));
    return;
  }
  if (choice === currentId) {
    push(t("cmd.sessions.already"));
    return;
  }
  exit({ load: { sessionId: choice } });
};

/**
 * 列表里那一行：说得出的都说，说不出的不猜。
 *
 * 几件事各说各的（四件事不压成一格）：置顶、忙闲 / 存活（只有本进程订阅着的那一段才有这一格：
 * 「在忙什么」也说得出，没有 Agent 的直接说没有 Agent）、id（短）、模型、更新时刻、属于哪个项目
 * （跨项目时）。
 *
 * 时刻用的是这一段最后一次变动的时刻（`updatedAt`）：列表上要回答的是「哪一段最近动过」，那是
 * 宿主排序用手边的那一格。
 */
function sessionHint(row: SessionListRow): string {
  const parts: string[] = [];
  if (row.session.pinned) parts.push(t("cmd.sessions.pinned"));
  if (row.live !== null) parts.push(...activityHint(row.live));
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
 * 状态那一格（只有本进程订阅着的那一段才走这里）：忙闲 / 存活、「在忙什么」、排队条数。
 *
 * 三格分开说：`working` 说「在忙什么」，`queued` 说「有活压着但没在跑」（后面那行排队条数是它的
 * 依据，两处不重复：一格说状态、一格说条数）。
 *
 * 读数还没到（`status === null`）时忙闲那一位不占格：不知道就不说，不拿「空闲」充当读数。没有
 * Agent 的那一段直接说没有 Agent（它要发消息才会被唤醒）。
 */
function activityHint(live: LiveSession): string[] {
  const parts: string[] = [];
  if (live.alive === false) parts.push(t("cmd.sessions.dead"));
  else if (live.status === "working") parts.push(live.phaseText ?? t("cmd.sessions.working"));
  else if (live.status === "queued") parts.push(t("cmd.sessions.queued"));
  else if (live.status === "idle") parts.push(t("cmd.sessions.idle"));
  if (live.inboxPending > 0) parts.push(t("cmd.sessions.inboxPending", { n: live.inboxPending }));
  return parts;
}

/**
 * 会话那一行的名字怎么写。
 *
 * 三种来源说的是三件事：`default` 是建行时那个占位名（ISO 时刻串）—— 直接上屏等于给用户看一串
 * 机器时间，所以换成「新会话 · 时刻」；`handoff` 的名字沿用原会话，在列表里会与它并排出现，这里
 * 标一句「存档」；剩下的（`auto` / `user`）原样用那一格的名字 —— 它是人起的名字，不由
 * 客户端改写。
 */
function sessionLabel(session: Pick<SessionSnapshot, "name" | "nameSource" | "createdAt">): string {
  if (session.nameSource === "default") {
    return t("cmd.sessions.untitled", { time: clockOf(session.createdAt) });
  }
  if (session.nameSource === "handoff") {
    return t("cmd.sessions.archived", { name: session.name });
  }
  return session.name;
}

/**
 * 会话 id 的短样子：前 8 个字符，不加省略号 —— 用户要拿它当 `/kill` 的前缀输入，末尾多一个
 * `…` 就复制不动了。id 短于 8 个字符时原样给（用例里的 `sess-1` 就是这种）。
 */
function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}

/**
 * epoch 毫秒 → 本地 `HH:MM`（只用于说明「几点更新的」，不参与任何比较或排序）。
 *
 * 读不出来就是 `-`：宁可不说话，也不要编一个看着像真的时刻。
 */
function clockOf(at: number): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "-";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 切到某个工作区：下一个新开的会话落在它里面，并把「这次进入的是哪个」记进本机记忆。
 *
 * 不重建会话：这一段会话属于它建出来的那个工作区（宿主那边的目录、`@` 补全的清单都是那段会话
 * 自己的事实）。换过去的只是「下一个新会话在哪开」。
 */
async function enterWorkspaceBy(
  ctx: Pick<CommandContext, "session" | "workspaceHost" | "push" | "logger">,
  workspace: WorkspaceSnapshot,
): Promise<void> {
  ctx.session.selectWorkspace(workspace.id);
  await rememberWorkspace(ctx.workspaceHost, workspace.id, ctx.logger);
  ctx.push(t("cmd.ws.switched", { name: workspace.name, path: workspace.folder.cwd }));
}

/**
 * `/ws delete <项目名或 ID>` —— 删掉一个项目，连带它名下的会话（盘上的目录与文件不碰）。
 *
 * 参数两个都对不上就指路，不猜「最近的那个」：不可撤销的动作，猜错一次就是删了别人的会话。
 * 代价用回执里的条数（宿主删之前数的），自己数的那一份可能已经过期 —— 另一台终端刚建过会话。
 */
async function cmdWsDelete(
  ctx: Pick<
    ChatCommandHost,
    "api" | "session" | "notice" | "pick" | "exit" | "dropSession" | "expectOwnRemoval"
  > & {
    /** 用户写的那个名字或 ID（`/ws delete ` 之后的全算，带空格的项目名也认） */
    typed: string;
  },
): Promise<void> {
  const { api, session, notice, pick, exit, dropSession, expectOwnRemoval, typed } = ctx;

  // ① 认项目：ID 优先，其次名字
  if (typed === "") {
    notice(t("cmd.ws.deleteUsage"), "error");
    return;
  }
  const workspaces = await listWorkspaces({ api });
  const target =
    workspaces.find((workspace) => workspace.id === typed) ??
    workspaces.find((workspace) => workspace.name === typed);
  if (target === undefined) {
    notice(t("cmd.ws.deleteUnknown", { arg: typed }), "error");
    return;
  }

  // ② 代价：名下有几段会话（`session.list` 按项目列，宿主已经把顺序排好，这里只数条数）
  const sessions = await api.session.list.query({ workspaceId: target.id });

  // ③ 一次确认：连带删掉什么、目录动不动的两件事都写在问的那一句里
  const choice = await pick(
    t("cmd.ws.deleteTitle", {
      name: target.name,
      path: target.folder.cwd,
      sessions: sessions.length,
    }),
    [
      { label: t("cmd.ws.deleteConfirm"), value: "yes" },
      { label: t("cmd.ws.deleteCancel"), value: "no" },
    ],
  );
  // 选了「否」（Esc / 覆盖层被关掉也是这一支）：一条写都没有，那个项目与它名下的会话都还在
  if (choice !== "yes") {
    notice(t("cmd.ws.deleteCancelled"));
    return;
  }

  // ④ 真删：先登记自己的删除，整段收尾做完之后再结账（这一场里回来的 `session.removed` 由本命令
  // 收尾，见 `expectOwnRemoval`）
  const doneOwnRemoval = expectOwnRemoval();
  try {
    const removed = await api.workspace.delete.mutate({ workspaceId: target.id });

    // ⑤ 先摘登记（连带解订阅），再换屏：那些会话已经不在了，本进程不能再挂着它们
    for (const sessionId of removed.sessions) dropSession(sessionId);

    // 上屏的数字用回执里的：宿主删之前数的那一份
    const done = t("cmd.ws.deleteDone", {
      name: target.name,
      sessions: removed.sessions.length,
      path: target.folder.cwd,
    });

    // ⑥ 当前这一段不在那个项目里：这一屏一个字都不用动，把那句话说清就行
    if (session.workspaceId !== target.id) {
      notice(done);
      return;
    }
    // 它跟着项目一起没了：换到别的项目里最近的一段，哪儿都没有就回连接屏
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
  } finally {
    // 删没删成、换没换成，账都要结：失败时那些会话还在，它们以后被别处删掉时该照常出声
    doneOwnRemoval();
  }
}

/**
 * `/ws` —— 工作区是实体入口：列 / 选 / 建 / 删。
 *
 * | 写法 | 做什么 |
 * |---|---|
 * | `/ws` | 列出现有工作区（每项的目录与「那个目录是否还在」都由宿主给），选中就切过去 |
 * | `/ws new` | 登记当前目录 —— 只有本机才能这么省（远端那个目录客户端猜不到） |
 * | `/ws new <路径>` | 登记宿主上的那个目录（远端就靠这一条；可用 `~` 表示宿主的家目录） |
 * | `/ws delete <项目名或 ID>` | 删掉那个项目（连带它名下的会话，见 `cmdWsDelete`） |
 *
 * 名称不由客户端传：宿主会按目录名起一个可改的名字，客户端不替它编。
 */
const cmdWs: CommandHandler = async ({
  session,
  workspaceHost,
  args,
  push,
  pick,
  logger,
  api,
  exit,
  dropSession,
  expectOwnRemoval,
}) => {
  // 「问一句」的那一面：`workspace.ts` 收的是一个带 `api` 的对象（不是裸函数）
  const connection = { api };
  const sub = args[0]?.toLowerCase();

  if (sub === "delete") {
    await cmdWsDelete({
      api,
      session,
      notice: push,
      pick,
      exit,
      dropSession,
      expectOwnRemoval,
      typed: args.slice(1).join(" ").trim(),
    });
    return;
  }

  if (sub === "new") {
    // 路径后面的部分全算路径（宿主上的路径里出现空格很正常）
    const typed = args.slice(1).join(" ").trim();
    if (typed === "" && !workspaceHost.local) {
      // 远端宿主上的目录只有用户知道：这里不默认、也不拿本机目录凑一个
      push(t("cmd.ws.newNeedsPath"), "error");
      return;
    }
    // 本机不带路径 = 当前目录这条糖；有就复用（cwd 唯一，宿主不让登记两次）
    const workspace = await useOrRegisterWorkspace(
      connection,
      typed === "" ? process.cwd() : typed,
    );
    await enterWorkspaceBy({ session, workspaceHost, push, logger }, workspace);
    return;
  }

  if (sub !== undefined) {
    push(t("cmd.ws.unknownArg", { arg: args[0]! }), "error");
    return;
  }

  const workspaces = await listWorkspaces(connection);
  if (workspaces.length === 0) {
    push(t("cmd.ws.none"), "error");
    push(t(workspaceHost.local ? "cmd.ws.newHintLocal" : "cmd.ws.newHintRemote"));
    return;
  }
  // 全量交给选择器（顺序是宿主的，不在这里重排）：候选比屏幕高时它自己滚动
  const items: SelectItem<string>[] = workspaces.map((workspace) => ({
    label: `${workspace.name}${workspace.id === session.currentWorkspaceId ? t("common.current") : ""}`,
    value: workspace.id,
    hint: workspaceHint(workspace),
  }));
  const title = t("cmd.ws.title");
  const choice = await pick(title, items);
  if (choice == null) {
    push(t("cmd.ws.cancelled"));
    return;
  }
  const chosen = workspaces.find((workspace) => workspace.id === choice);
  // 选中值就是上面那几条的 `value`：取不到只可能是覆盖层回了一个别的 id
  if (!chosen) return;
  await enterWorkspaceBy({ session, workspaceHost, push, logger }, chosen);
};

/**
 * `/pin [on|off]` —— 置顶 / 取消置顶当前这段会话（`session.pin`）。
 *
 * 顺序不在这里算：列表怎么排（置顶优先 + 最后活动时刻倒序）是宿主 `session.list` 的事，这一条
 * 只写 `pinned` 一个字段；上屏那句话用的是宿主回来的那一行上的 `pinned`，不是本地打算写的那个值
 * —— 两个值不一样时，屏幕上该相信的是库里的。
 *
 * 不带参数时得先知道现状才能反向写：现状从 `session.open` 里读（那一条同时给出会话行、Agent、
 * 消息与排队区，读的是宿主此刻的事实）。写了 `on` / `off` 就只跑一个往返。
 */
const cmdPin: CommandHandler = async ({ session, api, push, args }) => {
  const raw = args[0]?.toLowerCase();
  if (raw !== undefined && raw !== "on" && raw !== "off") {
    push(t("cmd.pin.unknown", { value: raw }), "error");
    return;
  }
  let pinned = raw === "on";
  if (raw === undefined) {
    // 现状只有宿主知道，读了才谈得上「反着来」
    const current = await api.session.open.query({ sessionId: session.sessionId });
    pinned = !current.session.pinned;
  }
  // 回执是改完之后的那一行：名字与置顶都用它
  const { session: updated } = await api.session.pin.mutate({
    sessionId: session.sessionId,
    pinned,
  });
  push(t(updated.pinned ? "cmd.pin.done" : "cmd.pin.undone", { name: updated.name }));
};

/**
 * `/back`（别名 `/revert`）—— 撤回到某条用户消息之前（`session.revert`）。
 *
 * 撤哪一条按消息 id 认：消息列表在撤回那一刻可能已经变了（另一台设备插了一条），数下标会撤错。
 * 撤完宿主把内容回填给输入框（`restoredInput`），这里把它交给重挂载 —— 消息变短了，转录的显示
 * 起点跟着归零，否则 `slice(transcriptFrom)` 恒为空、屏幕一片空白。
 *
 * 两件事实要带到新屏上去（`exit.notice`）：删掉了几条、那句话已经回到输入框。旧实现只有「删完
 * 重挂载」—— 用户看到的只是消息忽然变短，删了几条、话到哪里去了都靠猜。条数是撤前撤后两次长度
 * 之差（不是数选中的那条后面有几条：宿主删的是哪一段，得它删完才算数）。
 */
const cmdBack: CommandHandler = async ({ session, push, exit, pick }) => {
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
  // 全量交给选择器：候选比屏幕高时它自己滚动
  const choice = await pick(t("cmd.back.title"), allItems);
  if (choice == null) {
    push(t("cmd.back.cancelled"));
    return;
  }
  // 撤前撤后两次长度之差：宿主删掉的是哪一段（含选中那条它自己），得它删完才算数
  const before = session.messages.length;
  const restored: MessageInput = await session.rewind(choice);
  const removed = before - session.messages.length;
  exit({
    restart: true,
    sessionId: session.sessionId,
    messages: session.messages,
    initialInput: textOf(restored.content),
    // 带图的那条：Asset 跟着回填一起交回输入框（顺序即原消息里的，去不去重由会话层说了算）
    initialAssetIds: restored.assetIds ?? [],
    // 旧屏的通知栏跟着卸载了：这两件事实随重挂载带到新屏上说（见 `CommandExitValue.notice`）
    notice: t("cmd.back.done", { n: removed }),
  });
};

/**
 * `/rename`（别名 `/save`）—— 给这一段起一个自己认得出的名字（`session.rename`）。
 *
 * 名字是会话行上的独立一格：id 不动，别的引用不用改，侧栏按它显示。改完之后它就不再被自动起名
 * 覆盖（宿主把 `nameSource` 记成 `user`，自动起名只碰 `default` / `auto` 那两格）。
 *
 * 不给名字就把现在的名字说出来 —— 终端没有行内输入框，改名要一个字，走参数是唯一的路（要写长
 * 文本是 `/editor` 那一类事，不是一个名字）。
 */
const cmdRename: CommandHandler = async ({ session, args, push }) => {
  const name = args.join(" ").trim();
  if (!name) {
    push(t("cmd.rename.usage", { name: sessionLabel(session.view) }));
    return;
  }
  await session.rename(name);
  push(t("cmd.rename.done", { name }));
};

/**
 * `/title` —— 让模型给这一段重新起一个名字（`session.autoTitle`）。
 *
 * 自动起名只发生在「第一次答完」那一拍，此后名字就固定了；而一段会话聊上一小时之后，那个名字
 * 往往已经不是它在干的事了。再要一个由用户点名：一条命令、一次请求。
 *
 * 与 `/rename` 划清界限：那条写的是用户自己想的那几个字（宿主记 `nameSource: user`），这条写
 * 的是模型给的（记 `auto`，所以还归自动那一套管）。
 *
 * 三种结果各说各的，不合成一句：成了报新名字；模型没给出能用的名字就直说没换（那不是错误）；
 * 调用失败（没有起名模型之类）说宿主原话。
 */
const cmdTitle: CommandHandler = async ({ session, api, push }) => {
  const { session: row, named } = await api.session.autoTitle.mutate({
    sessionId: session.sessionId,
  });
  push(named ? t("cmd.title.done", { name: row.name }) : t("cmd.title.unchanged"));
};

/**
 * `/form` —— 把每一种表单项都摆上屏看一遍（调试用，不是产品功能）。
 *
 * 表单形状照 MCP elicitation 的 `requestedSchema` 抄，而那种协议要真碰上一台会 elicitation 的服务器
 * 才看得见；这里用同一个面板、同一套按键，只是表固定。
 */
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
    // 拒绝与关掉在这一条上没有区别：都只是「没填」
    push(t("cmd.form.skipped"));
    return;
  }

  const content = answer.content ?? {};
  // 按表的顺序念，不按内容对象的键序：用户看的是表的顺序，念出来的也该是那个顺序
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

/** `/editor` —— 用本机编辑器写长消息（本机能力，换台设备本就该不同） */
const cmdEditor: CommandHandler = async ({ suspendTerminal, setInputText }) => {
  const file = join(tmpdir(), `aizen-input-${Date.now()}.md`);
  try {
    await writeFile(file, "", "utf-8");
    await suspendTerminal(() => openInSystemEditor(systemEditorCommand(), file));
    const text = (await readFile(file, "utf-8")).trim();
    if (text) setInputText(text);
  } finally {
    // 临时文件删不掉不影响已经交回输入框的正文
    await unlink(file).catch(() => {});
  }
};

/** `/clear` —— 只清屏：转录的显示起点推到最新，上下文一个字不动。排队区归 `/free`。 */
const cmdClear: CommandHandler = async ({ clearTranscript }) => {
  clearTranscript();
};

/**
 * `/free` —— 清空排队区（`agent.clearInbox`）：运行中排着的消息、交接期间别处投进来的消息。
 *
 * 清了 N 条就说一句「清掉 N 条」；0 条什么都不说 —— 本来就没排队，这一次没有可报的事实（写法从
 * 前 `/clear` 那半搬过来）。失败不在本函数里 `catch`：它没有「另一半已经生效」要护，交给
 * `runCommand` 那个唯一出口说清是哪条命令、宿主原文是什么。
 */
const cmdFree: CommandHandler = async ({ session, push }) => {
  const cleared = await session.clearInbox();
  if (cleared > 0) push(t("cmd.free.inboxCleared", { n: cleared }));
};

const cmdConfig: CommandHandler = async ({ openWizard }) => {
  await openWizard({ kind: "menu" });
};

/**
 * `/model` 能改的三个作用级别 —— 与模型的三级解析一一对应：会话行（`session.updateModel`）>
 * AgentDefinition（`agentDefinition.update` 的 `modelId`）> 全局设置（`config.defaults.update` 的
 * `defaultModel`）。
 */
export type ModelScope = "session" | "agent" | "global";

/** `/model` 解析出来的动作：改哪一档 + 改成什么（没给 id = 弹选择器） */
export interface ModelSelection {
  scope: ModelScope;
  /** 直切的模型 id；`undefined` = 弹选择器 */
  modelId: string | undefined;
}

/** 作用级别参数（只有这三种写法，大小写不敏感） */
const MODEL_SCOPE_FLAGS: Record<string, ModelScope> = {
  "-a": "agent",
  "--agent": "agent",
  "-g": "global",
  "--global": "global",
};

/**
 * 解析 `/model` 的参数：
 *
 * ```text
 * /model                 → 会话级选择器
 * /model <id>            → 会话级直切
 * /model -a|--agent <id> → AgentDefinition（影响以后的会话）
 * /model -g|--global <id>→ 全局默认模型
 * /model -a|-g           → 对应档位的选择器（三档共用同一个选择器）
 * ```
 *
 * 缺省落到会话级：`/model` 最常表达「这次换个模型」，写进 AgentDefinition 会连带改掉所有用它的会话。
 */
function parseModelSelection(args: readonly string[]): ModelSelection {
  const flag = args[0]?.toLowerCase();
  const scope = flag ? MODEL_SCOPE_FLAGS[flag] : undefined;
  // 首个 token 不是作用级别参数 → 它就是模型 id（`/model <id>`），落在会话级
  if (!scope) return { scope: "session", modelId: args[0] };
  return { scope, modelId: args[1] };
}

/**
 * 模型现在来自哪一档：只有两句事实 —— 「这一段选的」与「跟随 AgentDefinition」。
 *
 * 新契约的会话行上只有 `modelId` 一个字段，AgentDefinition 那条路是 `agentDefinition.get`（还没
 * 搬过来），而全局那一档在会话可见的事实里根本读不出来 —— 所以说「这一段选的 / 跟随
 * AgentDefinition」两句，比原先那句「解析来源」更诚实。
 *
 * `ChatSessionLike.model.source` 就是那两格（`session/types.ts` 的 `ModelState`）。
 */
function modelSourceOf(ctx: Pick<CommandContext, "session">): ModelScope {
  return ctx.session.model.source === "session" ? "session" : "agent";
}

const cmdModel: CommandHandler = async ({ session, api, push, args, pick, ensureKey }) => {
  // 模型表就是配置里的那一格（新契约没有单独的 `model.list`：`config.get` 一次给全）
  const { config } = await api.config.get.query();
  const models = config.models;
  if (models.length === 0) {
    push(t("cmd.model.noModels"), "error");
    return;
  }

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
    // 只有要弹选择器时才多读一次「生效的是哪一档」：那一个数只用在标题上
    const level = t(`cmd.model.scope.${modelSourceOf({ session })}`);

    // 两级：先选供应商（端点），再选那一家底下的模型。
    // 为什么不是平铺：一家订阅式端点就能带进来三四十个模型，平铺之后既难找也看不出这是哪一家的。
    const current = models.find((model) => model.id === session.modelId);
    const byEndpoint = new Map<string, typeof models>();
    for (const model of models) {
      const bucket = byEndpoint.get(model.endpointId);
      if (bucket === undefined) byEndpoint.set(model.endpointId, [model]);
      else bucket.push(model);
    }
    // 端点顺序按配置里的端点表（用户在 /config 里排的顺序就是他期望的顺序）；
    // 只出现在模型表里的端点（配置被手改过）接在后面，不吞掉
    const endpointIds = [
      ...config.endpoints.map((endpoint) => endpoint.id).filter((id) => byEndpoint.has(id)),
      ...[...byEndpoint.keys()].filter((id) => !config.endpoints.some((e) => e.id === id)),
    ];
    const endpointName = new Map(config.endpoints.map((endpoint) => [endpoint.id, endpoint.name]));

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

    // 第二级：这一家底下的模型，标题带上端点名（进到里面也得知道自己在哪一家）
    const items: SelectItem<string>[] = (byEndpoint.get(pickedEndpoint) ?? []).map((model) => ({
      label: model.id === session.modelId ? `${model.name}${t("common.current")}` : model.name,
      value: model.id,
      // 恒列出全部模型：新契约里没有 `available` 这一格（能不能跑要解析端点密钥，那是宿主的判断），
      // 所以提示就是它的 id，不编一条「不可用」
      hint: model.id,
    }));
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

  /**
   * 这一档现在是什么（只用于「已经是它了」的短路）。三档各读各的事实：
   *   - 会话级：会话行上的生效模型 —— 用户看到的就是它；
   *   - AgentDefinition：定义上的 `modelId`（多一次往返，值得：`/model -a` 是低频命令，而拿生效
   *     模型去比会把「定义已经是它、只是本会话覆盖了别的」误报成已切换）；
   *   - 全局：`config.defaultModel`（`config.get` 已经读回来了，不再多发一趟）。
   */
  const currentOfScope = async (): Promise<string | null | undefined> => {
    if (selection.scope === "session") return session.modelId;
    if (selection.scope === "global") return config.defaultModel;
    const { definition } = await api.config.agents.get.query({ agentId: session.agentId });
    return definition.modelId;
  };
  if (chosen === (await currentOfScope())) {
    // 提示里报的是模型现在真正来自哪一档（不是「本来想改哪一档」）：会话级短路时这个模型往往
    // 来自下一档（如定义上就是这个），说成「已经是会话级模型」就是在撒谎。
    const alreadyScope =
      selection.scope === "session"
        ? t(`cmd.model.scope.${modelSourceOf({ session })}`)
        : scopeName;
    push(t("cmd.model.already", { scope: alreadyScope, id: chosen }));
    return;
  }

  const target = models.find((model) => model.id === chosen)!;
  /**
   * 供应商还没配密钥 → 先让它配，配不成就不切。
   *
   * 不加这一道的话，切是「成功」的（写会话行不会报错），要等到发请求才失败 —— 用户看到的是
   * 「切过去了」，然后第一条消息报一个 401。所以判据（端点有没有密钥）在读模型表那一瞬就问，而
   * 修复入口就是首启引导 / `/key` 用的那同一屏（`ensureKey`）。
   *
   * 三个作用级都拦：会话级、AgentDefinition、全局 —— 改哪一级都是「以后要发这个模型的请求」。
   */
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
  // 三条写路径各写各的那一档，参数与校验都在宿主：
  //   session → 会话行（只影响这一段，顺带把思考档清回「跟随 AgentDefinition 默认」）
  //   agent   → AgentDefinition（影响所有用它的会话，顺带清掉定义上的思考参数）
  //   global  → `config.defaultModel`（只在 AgentDefinition 没绑模型时生效）
  if (selection.scope === "session") {
    await session.updateModel(chosen);
    push(t("cmd.model.done", { scope: scopeName, name: target.name, id: chosen }));
    return;
  }
  if (selection.scope === "agent") {
    await api.config.agents.update.mutate({
      agentId: session.agentId,
      change: { modelId: chosen },
    });
    // 定义变了要按新定义把这段会话重建一次：写定义只动文件，不动活着的会话，
    // 而状态栏上的模型 / 思考参数都还是旧的那份
    await session.reload();
    push(
      t("modelSwitch.summary", {
        name: target.name,
        id: chosen,
        agent: session.agentId,
        hint: t("modelSwitch.resetHint"),
      }),
    );
    return;
  }
  await api.config.defaults.update.mutate({ defaultModel: chosen });
  await session.reload();
  push(t("cmd.model.done", { scope: scopeName, name: target.name, id: chosen }));
};

/**
 * `/think` 的两个作用级别：会话行（`session.updateThinkingLevel`）与 AgentDefinition
 * （`agentDefinition.update` 的 `modelParams`）。
 */
type ThinkScope = "session" | "agent";

/**
 * AgentDefinition 级「清掉 AgentDefinition 上的思考参数」那一项的哨兵值。
 *
 * 选择器的 `value` 是 `string`，而「清掉」在协议里是 `level: null` —— 契约里没有一个叫「清掉」
 * 的档位名，所以这一项要用一个不可能与档位名相撞的值来标记（同 `HANDOFF_SKIP` 的做法：哨兵值由
 * 命令层自己解释，不塞进协议类型里）。档位名来自宿主那侧的策略表，双下划线包起来的这种形状不会
 * 出现在表里。
 */
const THINK_CLEAR = "__clear__";

/**
 * `/think [level]` / `/think -a|--agent [level]` —— 改思考强度。
 *
 * 两档的现状来源不同：会话级读 `session.thinking`；AgentDefinition 级要从定义上的 `modelParams` 按
 * 档位表反查（定义里存的是展开后的参数，不是档位名）。
 *
 * 两档各有「不再写这一层」，后果不同，所以是两个动作两句文案：会话级清空会话行上的档位名、回到跟随
 * 定义；定义级把那些参数剔掉，以后的会话都回到模型默认参数。标题是唯一说得出「改的是哪一层」的地方
 * —— 不说的话两个选择器长得一样，用户选完才发现改的是定义。
 */
const cmdThink: CommandHandler = async ({ session, api, push, args, pick }) => {
  const flag = args[0]?.toLowerCase();
  const scope: ThinkScope = flag === "-a" || flag === "--agent" ? "agent" : "session";
  const direct = scope === "agent" ? args[1] : args[0];

  /**
   * AgentDefinition 级要的两样事实：定义本身（`agentDefinition.get`）与档位表（`config.get` 的
   * `presets`）。
   *
   * 定义上存的是展开后的参数（`modelParams`），所以「现在是哪一档」要靠表反查
   * （`reasoningEffort.agentThinkingOf`）。会话级不用这两趟：会话行上的档位由宿主展开，会话层的
   * 派生视图已经拼好了（`session.thinking`）。
   */
  const snapshot = scope === "agent" ? await api.config.get.query() : null;
  const definition =
    scope === "agent"
      ? toDefinition((await api.config.agents.get.query({ agentId: session.agentId })).definition)
      : null;
  const thinking =
    snapshot && definition ? agentThinkingOf(definition, snapshot.config) : session.thinking;
  // 生效模型的 id：`null` = 这一段现在指不到模型（宿主这一版会把「没有可用模型」的会话留在
  // 这一格上），那时如实说「没有模型」，不编一个 id 出来
  const modelId =
    definition && snapshot
      ? (definition.modelId ?? snapshot.config.defaultModel ?? session.modelId)
      : session.modelId;
  const modelLabel = modelId ?? t("status.noModel");

  if (!isAdjustable(thinking)) {
    push(t("cmd.think.notAdjustable", { id: modelLabel }), "error");
    return;
  }
  // `default`（跟随 AgentDefinition）只有会话行上有意义：AgentDefinition 本身就是默认，它没有「再上一层」
  const unknownLevel =
    direct !== undefined &&
    !thinking.levels.includes(direct) &&
    !(scope === "session" && direct === "default");
  if (unknownLevel) {
    push(t("cmd.think.unknown", { level: direct, options: thinking.levels.join(" / ") }), "error");
    return;
  }

  // 「当前」= 这一层真正写着的那一档；`following_default` 时没有任何一档被选中
  const current = thinking.source === "manual" ? thinking.selected : null;
  // 「清掉 / 跟随默认」那一项现在的状态（有它才好在标签上标「当前」、也才好判「没变」）：
  //   · 会话级看这段会话自己选没选 —— `custom` 是手写在 AgentDefinition 上的，会话行仍然空着，
  //     所以那时这一段本来就已经是「跟随」；
  //   · AgentDefinition 级看定义上还带不带思考参数 —— `custom` 正是「带着却凑不成任何一档」，
  //     那时「清掉」是一次真改动（`current` 却是 `null`，不能拿它比）。
  const cleared = scope === "session" ? current === null : thinking.source === "following_default";
  let answer = direct;
  if (answer === undefined) {
    const items: SelectItem<string>[] = [
      {
        // 同一个标签「跟随模型默认」：会话级是「回到 AgentDefinition 上那份」，AgentDefinition
        // 级是「定义上不再写思考参数」。两句话说的是这件事在这一层各自的意思，所以 hint 分开写。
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
    // 作用级别印在标题上：会话级是「这一段」，AgentDefinition 级是「这个 AgentDefinition
    // （影响以后新开的会话）」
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

  // `default`（会话级回到跟随）与哨兵值（AgentDefinition 级清掉定义上的参数）都落到 `null`：两者在
  // 协议里就是同一个「这一层不要档位了」
  const next = answer === "default" || answer === THINK_CLEAR ? null : answer;
  // 「清掉」那一档不能跟 `current` 比：`custom` 时 `current` 也是 `null`，可定义上确实带着参数
  if (next === null ? cleared : current === next) {
    push(t("cmd.think.unchanged"));
    return;
  }

  if (scope === "session") {
    await session.updateThinkingLevel(next);
    push(t("effort.summarySession", { label: effortLabelText(next), model: modelLabel }));
    return;
  }
  // AgentDefinition 级：写定义 —— 档位展开成参数写进 `AgentDefinition.modelParams`，`null` 是把
  // 思考那几个键剔掉（与思考无关的参数比如 temperature 原样留着，见 `modelParamsWithLevel`）。
  // 写完这段会话要按新定义重建一次，状态栏与下一次请求的参数才是新的。
  await api.config.agents.update.mutate({
    agentId: session.agentId,
    change: { modelParams: modelParamsWithLevel(definition?.modelParams, next) },
  });
  await session.reload();
  push(
    t("effort.summary", { label: effortLabelText(next), id: session.agentId, model: modelLabel }),
  );
};

/**
 * `/agent` —— 选「以后的会话用哪个 AgentDefinition」。
 *
 * AgentDefinition 在会话创建时确定（契约里没有 `session.setAgent`），所以这一条写的是默认
 * AgentDefinition（`config.defaults.update` 的 `defaultAgent`）。
 *
 * 「这个 AgentDefinition 现在能不能用」这一格没了：旧契约的 `AgentView.available` /
 * `unavailableReason` 随那一组形状一起退场，新契约回的是定义本身（`AgentDefinition`）。要判
 * 「跑不跑得起来」得解析模型、查端点密钥 —— 那是宿主的判断，客户端算一遍就是第二份会漂的规则。
 * 所以这里只答两件事：这个 AgentDefinition 指着哪个模型、默认 AgentDefinition 现在是谁。
 */
const cmdAgent: CommandHandler = async ({ session, api, push, args, pick }) => {
  const [{ config }, definitions] = await Promise.all([
    api.config.get.query(),
    api.config.agents.list.query(),
  ]);
  const list = agentListOf(definitions, config);
  const choices = listAgentChoices(config, list);
  if (choices.length === 0) {
    push(t("cmd.agent.noAgents"), "error");
    return;
  }

  // 支持 `/agent <id>` 直选，无参时弹选择器（与 /model 同一套做法）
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
      // 提示给「以后的会话会用哪个模型」（定义上绑的，没绑就是全局兜底那一档）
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

  // 「默认 AgentDefinition」是配置里的一个字段，走 `config.defaults.update` 那条窄方法
  await api.config.defaults.update.mutate({ defaultAgent: chosen });
  push(
    chosen === session.agentId
      ? t("cmd.agent.alreadyOn", { summary: check.summary })
      : check.summary,
  );
};

/**
 * `/reload` —— 让宿主重新发现能力（MCP 服务器、工具、skill、subagent），再把这一段手里的事实重取一次。
 *
 * 真的刷新动作在宿主那一侧（`scope.reload`）：`Scope` 按目录活在宿主进程里，客户端拿不到它。
 * 回执里的数字原样上屏 —— `0/2 刷成了 ` 与 `2/2 刷成了 ` 是两件事，一声「已重新加载」分不开
 * 它们。
 */
const cmdReload: CommandHandler = async ({ session, push }) => {
  push(reloadReceipt(await session.reload()));
};

/**
 * 把宿主给的回执说成一句话：刷了几份、有没有没刷成的。
 *
 * 三句分开写而不是拼接：「一份都没有」与「全都刷成了」用同一个句式会读成矛盾（比如 0 份里刷成
 * 0 份），而没刷成的那几份还得把目录名字列出来 —— 只给一个数字，用户不知道该去看哪个目录。
 */
function reloadReceipt(report: ScopeReloadReport): string {
  if (report.total === 0) return t("cmd.reload.none");
  if (report.failed.length === 0) {
    return t("cmd.reload.done", { total: report.total, refreshed: report.refreshed });
  }
  return t("cmd.reload.doneSome", {
    total: report.total,
    refreshed: report.refreshed,
    failed: report.failed.length,
    cwds: report.failed.map((item) => item.cwd).join("、"),
  });
}

/**
 * `/mcp` —— 打开配置中心里已有的 MCP 屏（增删改 / 启停 / 切作用域都在那一屏）
 *
 * 命令层只负责「进对那一屏」：哪一层是 `user`、哪一层是 `workspace` 由 `mcp.list` 每条自带的
 * `scope` 说了算，编辑本身在屏里按名字一条一条走 `mcp.save` / `mcp.remove`。
 */
const cmdMcp: CommandHandler = async ({ session, push, args, openWizard, api }) => {
  const rawScope = args[0];
  const explicit = parseMcpScope(rawScope);
  if (rawScope && !explicit) {
    push(t("cmd.mcp.unknownScope", { scope: rawScope }), "error");
    return;
  }
  // 默认进哪个作用域要看「哪一层现在有东西」——那是 `mcp.list` 里的事实（每条带 `scope`），
  // 不由客户端猜文件路径。显式给了作用域就不读（省一个往返，也让那份清单只服务它真正要回答的
  // 问题）。
  let scope = explicit;
  if (scope === null) {
    const { servers } = await api.config.mcp.list.query({ workspaceId: session.workspaceId });
    scope = pickStartScope(servers);
  }
  await openWizard({ kind: "mcp", scope });
};

const cmdLang: CommandHandler = async ({ push, args, refreshLocale, api, logger }) => {
  // `/lang` 无参在中文 / 英文之间切；`/lang zh`、`/lang en` 直接指定。
  // 语言是用户的属性、不是连接的属性：宿主那一份挂在宿主应用上、值来自配置，所以这里改的是
  // 配置里的那一格（`config.update`），宿主随后按它渲染自己那侧的句子。客户端自己那一份
  // 管界面文案：`persistLocale` 记本机偏好，`refreshLocale` 让已经画出来的东西立刻换过来。
  const wanted = args[0]?.toLowerCase();
  // 候选集就是 `SUPPORTED_LOCALES`（一处真相）：这句“不认识这个语言”与清单判的是同一份
  // 集合，新增一门语言只改 `i18n` 那一处，不必回来动这里。
  const picked = SUPPORTED_LOCALES.find((locale) => locale === wanted);
  if (wanted && !picked) {
    push(t("cmd.lang.unknown", { lang: wanted }), "error");
    return;
  }
  const target = picked ?? (getLocale() === "zh" ? "en" : "zh");
  // 回执是改完之后的整份配置：本机偏好落的是它回来的那一格，不拿这里打算写的那一格代替
  const { config } = await api.config.update.mutate({ language: target });
  const applied = normalizeLocale(config.language);
  // 回执里没有语言这一格 = 没有事实可落，界面保持原样（也不说“已切换”）
  if (!applied) return;
  await persistLocale(applied, logger);
  refreshLocale();
  push(t("notice.languageChanged"));
};

/** 宿主包名（查 dist-tag 按它说） */
const HOST_PACKAGE = "@ai-zen/agents-host";

/**
 * `/upgrade` —— 客户端只做第 ① 段：从 registry 各 dist-tag 里挑 semver 最高的那一版（只认 `latest`
 * 会漏掉「alpha 比正式版新」），不比正在跑的更新就停，确认之后交给 `host.upgrade`。
 *
 * 确认只问此刻真知道的事：目标是哪一版、宿主会先验这一版拿得到再退出、这台机器上其他客户端也会断开
 * （一台机器一个宿主）。装包与拉起归启动方式，客户端看不见那一刻，所以不在那里等。
 *
 * 回执是 `{ version, restarting: true }`，之后宿主自己以升级为理由退出 —— 这条连接一定会断，留在
 * 这一屏只会看到一串重连失败，于是回连接屏并说清「宿主正按新版本重拉」。
 *
 * 拿不到就报错，不重试也不退回构建时的范围：那会让用户以为升了，实际跑的仍是旧代码。宿主拒绝时它还在
 * 跑（「这一版不存在」挡在终止服务之前），所以这一屏照旧连着。
 */
const cmdUpgrade: CommandHandler = async ({ api, push, exit, runNpm, pick }) => {
  const npm = runNpm ?? defaultRunNpm;

  // ① 查 + ② 挑：registry 上的全部标签，挑 semver 最大的那个（alpha 新就选 alpha）
  push(t(STAGE_TEXT.resolving));
  const tags = await readDistTags(npm, HOST_PACKAGE);
  const target = tags === undefined ? undefined : pickNewest(Object.values(tags));
  if (target === undefined) {
    // 查不到 / 一个 tag 都解析不出来都是「不知道最高的是哪一版」，没有可拿去问宿主的目标
    push(t("cmd.upgrade.tagsFailed", { pkg: HOST_PACKAGE }), "error");
    return;
  }

  // ③ 判：跟正在跑的那一版比。`host.version` 是宿主自己报的运行版本 —— 不拿 `CLI_VERSION`
  // 代替：客户端与宿主各升各的，CLI 是 0.2.0 而宿主还在 0.1.0 是常态（它由启动方式按 pin 拉起）
  const current = (await api.host.version.query()).version;
  const order = compareVersions(target, current);
  if (order !== null && order <= 0) {
    // 不比当前新就不告诉宿主：本地跑的开发版（或超前于 registry 的构建）不能被「升级」降级
    push(t("cmd.upgrade.newest", { version: current }));
    return;
  }
  push(t("cmd.upgrade.found", { current, target }));

  // ④ 确认：两档，与 `/shutdown` 同一个交互形状。标题把三件事一次说清（见文件上方「确认为什么
  // 落在交之前」）：目标是哪一版、宿主做哪一半、会踢掉谁。装包与拉起那半句用的是
  // `host-stage.ts` 那批阶段文案（`STAGE_TEXT`），不在这里另造一套进度词。
  const choice = await pick(
    t("cmd.upgrade.confirmTitle", {
      current,
      target,
      installing: t(STAGE_TEXT.installing),
      starting: t(STAGE_TEXT.starting),
    }),
    [
      { label: t("cmd.upgrade.confirm"), value: "yes" },
      { label: t("cmd.upgrade.cancel"), value: "no" },
    ],
  );
  // 选了「否」（Esc / 覆盖层被关掉也是这一支）：一个方法都不调，宿主一点都不知道
  if (choice !== "yes") {
    push(t("cmd.upgrade.cancelled", { current }));
    return;
  }

  // ⑤ 交：宿主验「这一版拿得到」、写 pin、然后以升级为理由退出 —— 这一步可能要去问 registry，
  // 所以先把「在等它什么」说清
  push(t("cmd.upgrade.handoff", { version: target }));
  let accepted: { version: string };
  try {
    accepted = await api.host.upgrade.mutate({ version: target });
  } catch (error: unknown) {
    // 宿主说这一版拿不到就报它的原话，不自己编一句取代它；它没重启，服务还在跑
    push(t("cmd.upgrade.rejected", { version: target, error: messageOf(error), current }), "error");
    return;
  }
  // 回执里的版本就是它写下 pin 的那一版（不是递进去的那个字符串）：句子用回执里的
  exit({ backToConnect: t("cmd.upgrade.backToConnect", { version: accepted.version }) });
};

const cmdKey: CommandHandler = async ({ openKeyEditor }) => {
  await openKeyEditor();
};

/**
 * `/handoff`（只写一份交接文档）与 `/migrate`（写完就换手）：同一条 `handoff.start`，靠入参 `kind`
 * 分档 —— 命令名字是两个动作、两个后果，混成一档它们就是同一条命令的两个名字。
 *
 * 谁去写不问：没指定执行者时由宿主出那张三选一表单（`HandoffService.startAsked`，与阈值自动触发
 * 共用一份，命令层只说「哪一档」）。表单一出来就是回执，所以「开始了」这句只在显式指定执行者时才有。
 *
 * 两条都不换屏、不换会话：换手是原地换记忆，id 与侧栏位置不变。
 */
function handoffCommand(
  kind: "document" | "swap",
  texts: { empty: string; started: string },
): CommandHandler {
  return async ({ session, push, args }) => {
    const raw = args[0]?.toLowerCase();
    const mode = raw === "self" || raw === "summary" ? raw : undefined;
    if (raw !== undefined && mode === undefined) {
      push(t("cmd.handoff.unknownMode", { who: raw }), "error");
      return;
    }
    if (!session.messages.some((message) => message.role === AgentNS.Role.User)) {
      push(t(texts.empty), "error");
      return;
    }
    await session.handoff(mode === undefined ? { kind } : { kind, mode });
    if (mode !== undefined) push(t(texts.started));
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

/**
 * `/version`：客户端内联的三层版本 + 此刻连着的宿主版本。
 *
 * 三个客户端版本是构建期注入的字面量（`version.ts`），与 `--version` 同一个来源；宿主的版本只有
 * 连上才问得到（`host.version`），且那是**那台机器上真正在跑的那一版** —— 远端宿主与客户端内联的
 * sdk/core 不是同一套，所以这一格不问就不填，问不到就写「未知」，不拿本机数字顶替。
 *
 * 只读、不改任何状态，也不调模型：不需要空闲、不拦输入框。
 */
const cmdVersion: CommandHandler = async ({ push, api }) => {
  const unknown = t("cmd.version.hostUnknown");
  let host = unknown;
  let sdk = unknown;
  let core = unknown;
  try {
    const reported = await api.host.version.query();
    host = reported.version;
    sdk = reported.deps.sdk;
    core = reported.deps.core;
  } catch {
    // 连不上 / 宿主没回执：三格都保持「未知」，这一条命令不该因为宿主不在就整条失败
  }
  push(
    t("cmd.version.line", {
      cli: CLI_VERSION,
      host,
      sdk,
      core,
    }),
  );
};

/**
 * `/help` —— 命令清单，说明就是命令表里的 `cmd.*.desc`。
 *
 * 句子在客户端的原因：命令是客户端概念，宿主只有方法名，它不知道 `/back` `/pin` 是什么（更没有
 * 「侧栏」这种客户端才有的位置），所以这句说明由客户端说。硬让宿主去说，斜杠菜单与 `/help` 就会
 * 各有一套措辞，改一个字还要等宿主发版。一句话只有一个出处：命令表。
 *
 * 顺带的好处：`/help` 不需要网络往返，宿主连不上也能看（它正是「不知道该怎么办」时最该能用的那条
 * 命令）。
 */
const cmdHelp: CommandHandler = async ({ push }) => {
  const lines = [t("cmd.help.title")];
  for (const hint of getCommandHints()) {
    lines.push(`  ${hint.label}  ${hint.description}`);
  }
  push(lines.join("\n"));
};

const cmdExit: CommandHandler = async ({ doExit }) => {
  await doExit();
};

/**
 * `/delete` —— 删掉当前这一段会话（硬删，消息与 `Asset` 一起没）。
 *
 * 先摆代价再问一次：条数取 `session.open` 快照里 `messages` 的长度，`Asset` 份数按内容段上的
 * `__asset_id` 去重计数 —— 都从宿主那一份快照数，不从本地镜像猜。删完的数字用回执里的（宿主删之前
 * 数的），两个数可能不一样：`Asset` 按引用归零才算删掉。
 *
 * 删成功先 `dropSession` 再换屏：反过来，换屏那一刻旧那一段还在被投事件。换到哪一段由
 * `moveAfterGone` 决定。这次删除是自己叫的（`expectOwnRemoval`）：宿主的 `session.removed` 到得
 * 比回执早，不先登记就会把同一件事演两遍。
 *
 * 宿主说 `not_found` 时原文上屏、屏幕不换：这一屏还连得上宿主，怎么走由用户决定。
 */
const cmdDelete: CommandHandler = async ({
  session,
  api,
  push,
  pick,
  exit,
  dropSession,
  expectOwnRemoval,
}) => {
  // ① 代价：从 `session.open` 那一份快照里数（两个数都不自己猜）
  const snapshot = await api.session.open.query({ sessionId: session.sessionId });
  const messages = snapshot.messages.length;
  const assets = referencedAssetCount(snapshot.messages);

  // ② 确认：两档（是 / 否），与 `/shutdown` 同一个交互形状；没有 `--force` 之类的旁路
  const choice = await pick(
    t("cmd.delete.title", { name: sessionLabel(session.view), messages, assets }),
    [
      { label: t("cmd.delete.confirm"), value: "yes" },
      { label: t("cmd.delete.cancel"), value: "no" },
    ],
  );
  // 选了「否」（Esc / 覆盖层被关掉也是这一支）：一个方法都不调，这一段什么都没变
  if (choice !== "yes") {
    push(t("cmd.delete.cancelled"));
    return;
  }

  // ③ 硬删：上屏的数字用回执里的（宿主删之前数的那一份）。
  // 先登记自己的删除，整段收尾做完之后再结账：这一场里回来的 `session.removed` 全由本命令自己收尾
  const doneOwnRemoval = expectOwnRemoval();
  try {
    const removed = await api.session.delete.mutate({ sessionId: session.sessionId });
    const done = t("cmd.delete.done", { messages: removed.messages, assets: removed.assets });

    // ④ 先摘登记（连带解订阅），再换屏：这一段已经不在了，本进程不能再挂着它
    dropSession(session.sessionId);

    // ⑤ 换到同一个项目里最近的那一段；那个项目里没有别的会话就说清用 /new 开一段
    await moveAfterGone(
      { api, notice: push, exit },
      {
        gone: [session.sessionId],
        scope: { workspaceId: session.workspaceId },
        notice: done,
        emptyHint: t("cmd.delete.noOtherSession"),
        // 删掉了就删掉了：没地方可换只是下一句说明，这一屏留着让人自己决定
        whenEmpty: "stay",
      },
    );
  } finally {
    // 删没删成、换没换成，账都要结：删失败时那一段还在，它以后被别处删掉时该照常出声
    doneOwnRemoval();
  }
};

/**
 * `/kill [id|名字]` —— 杀死一段会话的 `Agent`（`agent.kill`）。
 *
 * 杀完不换屏、不摘登记、不删历史：会话还在，只是这一段没有 Agent 了，下一次发消息会重新唤醒。只有按
 * 杀死会让用户没注意到的东西消失 —— 队列里没被取走的几条作废（库里也删），历史照旧。
 *
 * 认哪一段：不带参数 = 当前这一段；带参数 = id（前缀也算）或名字。都认不出来就指路，不猜；对上好几段
 * 就把那几个 id 列出来。已经没 Agent 的那一段，`agent.kill` 是空操作、队列一条也不会作废，所以那时
 * 直接说现状并指到 `/free`，不说「N 条会作废」。
 */
const cmdKill: CommandHandler = async ({ session, api, liveSessions, push, args, pick }) => {
  // ① 认哪一段：不带参数就是当前这一段；带了就认 id（前缀也算）或名字
  const typed = args.join(" ").trim();
  let target: KillCandidate;
  if (typed === "") {
    target = { id: session.sessionId, name: sessionLabel(session.view) };
  } else {
    const matched = matchSession(await killCandidates({ session, api, liveSessions }), typed);
    if ("problem" in matched) {
      push(matched.problem, "error");
      return;
    }
    target = matched.session;
  }

  // ② 代价：这一段的存活与排队条数（镜像里那两格，现读）
  const facts = await killFacts({ session, api, liveSessions }, target.id);
  if (facts.alive === false) {
    // 早没有 Agent 了：`agent.kill` 是空操作，什么都不会被作废（见本命令的注释）
    push(t("cmd.kill.alreadyDead", { name: target.name }));
    return;
  }

  // ③ 确认：两档（是 / 否），与 `/delete` `/shutdown` 同一个交互形状；没有 `--force` 之类的旁路
  const choice = await pick(t("cmd.kill.title", { name: target.name, pending: facts.pending }), [
    { label: t("cmd.kill.confirm"), value: "yes" },
    { label: t("cmd.kill.cancel"), value: "no" },
  ]);
  // 选了「否」（Esc / 覆盖层被关掉也是这一支）：一个方法都没调，那一段什么都没变
  if (choice !== "yes") {
    push(t("cmd.kill.cancelled"));
    return;
  }

  // ④ 真杀：只有 `agent.kill` 这一条。不换屏、不摘登记、不清历史 —— 杀的不是这一段会话
  await api.runtime.agent.kill.mutate({ sessionId: target.id });
  push(t("cmd.kill.done", { name: target.name }));
};

/** `/kill` 认人时手边那几格：候选只要 id 与名字，代价只要存活与排队条数 */
type KillCtx = Pick<ChatCommandHost, "session" | "api" | "liveSessions">;

/** 一段会话的 id 与名字（`/kill` 认人只用这两格） */
interface KillCandidate {
  id: string;
  name: string;
}

/**
 * `/kill <id|名字>` 的候选：当前项目的会话 ∪ 本进程挂着的会话。
 *
 * 为什么两边都要：`/sessions --all` 能列到别的项目去，切过来过的那一段就在注册表里，用户想
 * 要杀它时手边能输入的只有那个 id。同一段两边都出现时按 id 只留一份。
 */
async function killCandidates(ctx: KillCtx): Promise<KillCandidate[]> {
  const rows = await ctx.api.session.list.query({ workspaceId: ctx.session.workspaceId });
  const found = new Map<string, KillCandidate>(
    rows.map((row) => [row.id, { id: row.id, name: row.name }]),
  );
  for (const live of ctx.liveSessions) {
    if (!found.has(live.sessionId))
      found.set(live.sessionId, { id: live.sessionId, name: live.name });
  }
  return [...found.values()];
}

/**
 * 从候选里认出一段：id 完全对得上 > id 前缀 > 名字，各只认唯一的那一个。
 *
 * 对得上好几段时不猜（这个动作不可撤销，猜错会终止另一段会话）：把它们那几个短 id 列出来，让人写
 * 长一点。一个都对不上就指路到 `/sessions` —— 那里列着现有的那些。
 */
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

/** 这一段此刻的存活与排队条数（`/kill` 的那两句代价都从这两格来） */
interface KillFacts {
  /** `null` = 还没读到（不当成「没有 Agent」） */
  alive: boolean | null;
  pending: number;
}

/**
 * 代价的两格从镜像来，不自己数：
 *
 *   · 当前这一段：直接读会话层（`alive` / `inboxPending` 都是镜像里的现读值）；
 *   · 本进程挂着但不是当前这一段：注册表那一行里也是它的活值；
 *   · 本进程根本没挂着（别的终端开的）：这一边没有订阅，于是现问一次 `session.open` —— 那份
 *     快照里的 `live` 与 `inbox` 就是它的存活与排队区，拿到了不存，只用于这一次确认。
 */
async function killFacts(ctx: KillCtx, sessionId: string): Promise<KillFacts> {
  if (sessionId === ctx.session.sessionId) {
    return { alive: ctx.session.alive, pending: ctx.session.inboxPending };
  }
  const live = ctx.liveSessions.find((row) => row.sessionId === sessionId);
  if (live !== undefined) return { alive: live.alive, pending: live.inboxPending };
  const snapshot = await ctx.api.session.open.query({ sessionId });
  return { alive: snapshot.live !== null, pending: snapshot.inbox.length };
}

/**
 * `/shutdown` —— 关掉宿主（`host.shutdown`）。
 *
 * 先问一句：一台机器一个宿主，可能多台客户端共用，这一下会踢掉别的连接，而按下去的人可能只想着
 * 「我这个窗口不用了」。确认只在客户端做 —— 关哪个宿主由这条连接决定。
 *
 * 出参是字面量 `{ accepted: true }`，没有「没受理」可判。之后那条连接一定会断，所以回连接屏
 * （`backToConnect`），由它说明「宿主已关闭」，用户可以重新拉起或改连别处，而不是被退出程序。
 */
const cmdShutdown: CommandHandler = async ({ api, push, pick, exit }) => {
  const choice = await pick(t("cmd.shutdown.title"), [
    { label: t("cmd.shutdown.confirm"), value: "yes" },
    { label: t("cmd.shutdown.cancel"), value: "no" },
  ]);
  if (choice !== "yes") {
    push(t("cmd.shutdown.cancelled"));
    return;
  }
  // 无入参：关的是这条连接连着的那个宿主；答复先回来，收尾与退出排在它后面
  await api.host.shutdown.mutate();
  exit({ backToConnect: t("cmd.shutdown.done") });
};

/**
 * 命令处理器表 —— 键是主名，类型保证与 `COMMAND_REGISTRY` 一一对应。
 * 别名（`/effort`、`/quit`）由 `canonicalCommandName()` 归一后落到同一处理器。
 */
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
  help: cmdHelp,
  /** 杀死 Agent（与删除分开：那一段会话还在，只是没有 Agent 了） */
  kill: cmdKill,
  delete: cmdDelete,
  shutdown: cmdShutdown,
  exit: cmdExit,
};

/**
 * 执行一条斜杠命令。
 *
 * 失败只有一个出口（这里的 `catch`）：处理器不自己 `catch`，`chat.tsx` 的 `runSubmit` 也没有 ——
 * 漏出去的 rejection 落到 `tui/index.tsx` 的 `unhandledRejection`，那里是 `process.exit(1)`，
 * 一次宿主拒绝就等于用户按了退出。
 *
 * 不重试、不降级、不改状态：命令失败时状态本来就没动。
 *
 * @param name 命令名（含别名，大小写不敏感；由 `parseCommandInput()` 取出）
 * @param raw  原始输入（含 `/`），用于参数解析与错误回显
 */
export async function runCommand(name: string, raw: string, host: ChatCommandHost): Promise<void> {
  const canonical = canonicalCommandName(name);
  if (!canonical) {
    host.notice(t("cmd.unknown", { cmd: raw }), "error");
    return;
  }
  /**
   * 「忙时不能执行」的统一一道门（判据见 `CommandMeta.needsIdle`）。
   *
   * 拦在这里而不是每条命令自己写：`/back` `/model` `/think` `/handoff` `/migrate` 的理由各不
   * 一样（宿主会拒 / 在运行中换模型与思考档），但判据是同一个 —— 这一段此刻是不是真的闲着
   * （`working` 在跑、`queued` 还有活压着没跑，两者都拦）。写成一张表
   * 加一道门，新增命令只改表；散在五处则迟早有一条忘写，而忘写的后果是用户走完选择器才拿到一个错。
   *
   * `status === null`（读数还没回来）按不忙处理：不拿「还没读到」当「在忙」拦人。
   */
  if (
    commandNeedsIdle(canonical) &&
    host.session.status !== "idle" &&
    host.session.status !== null
  ) {
    host.notice(t("cmd.needsIdle", { name: `/${canonical}` }), "error");
    return;
  }
  const context: CommandContext = {
    ...host,
    name: canonical,
    raw,
    // 参数切分与命令名解析同源（registry 的 parseCommandArgs），命令层不再自己切一遍
    args: parseCommandArgs(raw),
    push: (text, tone = "info") => host.notice(text, tone),
  };
  try {
    await HANDLERS[canonical](context);
  } catch (error: unknown) {
    // 见上「失败只有一个出口」：这里接的是「没自己 catch」的那几条，不是重复报告
    host.notice(t("cmd.failed", { name: canonical, error: messageOf(error) }), "error");
  }
}
