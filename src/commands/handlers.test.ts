/**
 * 命令层回归：那 32 条规范命令（加别名共 37 个入口）在假连接 + 假会话上的行为。
 *
 * 这一层最容易错的地方是「写错层 / 写错地方」，而它错得很安静：界面上显示「改好了」，请求里
 * 还是旧的，或者撤回成功了屏幕却一片空白。所以这份文件钉的是四类：
 *
 *   · 每条命令只动一处：会话自己的那一手（`ChatSession`）或宿主那一条过程，入参与过程表一致；
 *   · `/model` `/think` `/agent` 各自写到哪一层（会话行 / AgentDefinition / 全局兜底）——
 *     而「写完之后的刷新」今天全归宿主（`config.agents.update` 自己把活会话重装一遍），客户端一次
 *     都不再刷；
 *   · `/back` `/new` `/migrate` 之后转录显示起点必须跟着重置（否则 `slice()` 恒为空）；
 *   · 失败只有一个出口：宿主拒绝是一条按钮上的通知，不是一条未处理的 rejection。
 *
 * 真宿主的行为（排序、可用性、降级、删除的代价）由宿主用例与 `session.test.ts` 覆盖，客户端一份
 * 都不重复覆盖。这里的「假」只有两样：过程表那一张调用口按名字回答，会话那一面交一份只有命令层
 * 读的那几格的替身。
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rmSync } from "node:fs";
import { pathsFor } from "@ai-zen/agents-sdk/host";
import { AgentNS } from "@ai-zen/agents-core";
import { ClientError, type SessionView, type TitleOutcome } from "@ai-zen/agents-sdk";
import { runCommand, moveAfterGone, type ChatCommandHost } from "./handlers.js";
import { failureText } from "../failure.js";
import { forgetFailures, recentFailures } from "../failure-ledger.js";
import { DEFAULT_LOCALE, setLocale, t } from "../i18n/index.js";
import { CLI_VERSION } from "../version.js";
import type { AgentDefinition, AppConfig } from "../config.js";
import type {
  ChatSession,
  SendOptions,
  SendReceipt,
  SessionState,
  WorkspaceReload,
} from "../session.js";
import type { NoticeTone } from "../types/index.js";
import type { CommandApi, CommandLiveSession, PickOptions } from "./types.js";
import { appliedRows, settingRows } from "../test-support/settings.js";
import { useTempAiZenDir } from "../test-support/temp-dir.js";

/** 独立的临时 `AI_ZEN_DIR`：`/lang` 会把语言偏好写盘，`/version` 从那儿的发现文件读宿主 */
const zen = useTempAiZenDir("aiz-cmd-test-");
beforeEach(() => {
  zen.pin();
  // 断言的是中文文案（消息词典），锁死语言，不受环境 LANG 影响
  setLocale("zh");
});
// 语言是模块级状态，而这一份与别人共享一份模块图（`isolate: false`）：锁了就要还原
afterEach(() => setLocale(DEFAULT_LOCALE));
afterAll(() => zen.cleanup());

/** 一次调用（过程或原始连接）的记录：断言「调了哪一条、哪个动词、给了什么入参」 */
interface CallRecord {
  method: string;
  verb: "query" | "mutate";
  params: Record<string, unknown>;
}

type Routes = Record<string, (params: Record<string, unknown>) => unknown>;

/**
 * 按过程表派生的那张调用口（`api["会话.push"].mutate(…)` 那一路）。
 *
 * 按名字回答：没打桩的那一条当场抛 —— 命令多调了一条、或者把名字抄错了，红在用例里而不是等在
 * 界面上少一行。两个动词都摆出来，于是「这一条该是查还是改」由断言看入参，不靠这张假件替它分。
 */
function fakeApi(routes: Routes, calls: CallRecord[]): CommandApi {
  /**
   * 三条列表读口（`models.endpoints.list` / `models.text.list` / `models.image.list`）的桩从
   * `config.get` 那一份文档折出来：台面手里本来就是一份 `AppConfig`（`configDoc()`），拆成三条只是
   * 把那一份的 `endpoints` / `models` / `imageModels` 各交一次（与真宿主那三条同形）。
   *
   * 为什么不把每个用例的 `config.get` 桩改成三条：那一份文档到处当夹具用（`configDoc({ models: [] })`
   * 那样），拆三次会把同一件事写三遍、漏一处就是「模型空着端点满着」这种半份答案。
   */
  const listRouteOf = (
    method: string,
  ): ((params: Record<string, unknown>) => unknown) | undefined => {
    const key =
      method === "models.endpoints.list"
        ? "endpoints"
        : method === "models.text.list"
          ? "models"
          : method === "models.image.list"
            ? "imageModels"
            : undefined;
    if (key === undefined) return undefined;
    const document = routes["config.get"];
    if (document === undefined) return undefined;
    return () => {
      const doc = document({}) as { config?: Record<string, unknown> };
      return { [key]: doc.config?.[key] ?? [] };
    };
  };
  const send = async (method: string, verb: "query" | "mutate", input: unknown) => {
    const params = { ...((input ?? {}) as Record<string, unknown>) };
    calls.push({ method, verb, params });
    const route = routes[method] ?? listRouteOf(method);
    if (!route) throw new Error(`用例没给 ${method} 打桩`);
    return route(params);
  };
  return new Proxy({} as CommandApi, {
    get(_target, property: string) {
      return {
        query: (input?: unknown) => send(property, "query", input),
        mutate: (input?: unknown) => send(property, "mutate", input),
      };
    },
  });
}

/** 一条模型（`config.json` 那一份文档里的条目；`name` 与 `endpointId` 手写时可以缺） */
function modelDoc(id: string, name: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name,
    endpointId: "ep-main",
    family: "deepseek-chat",
    defaultParams: {},
    ...overrides,
  };
}

function endpointDoc(overrides: Record<string, unknown> = {}) {
  return {
    id: "ep-main",
    name: "主端点",
    baseUrl: "https://example.test/v1",
    apiKey: "sk-live-1234",
    ...overrides,
  };
}

/** `config.get` 交回来的那一格（宿主那一侧的文件形状，不是归一之后那一份）：只有三份清单。
 *
 * 定位：这一层已经不再从 `config.get` 那一份里读偏好（它们走 `settings.get`），所以这一份只摆清单；
 * 下面的 `PREFERENCES()` 是给那些「要一整份 `AppConfig`」的老用例垫的。 */
function configDoc(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    endpoints: [endpointDoc()],
    models: [modelDoc("m1", "模型一"), modelDoc("m2", "模型二")],
    imageModels: [],
    ...PREFERENCES(),
    ...overrides,
  };
}

/** 偏好那十一格的缺省（一份装一出厂的宿主：`test-support/settings.ts` 那一张表的读数） */
function PREFERENCES() {
  return {
    language: "en",
    autoTitle: true,
    maxToolOutput: 32768,
    abortedMessageStrategy: "keep",
    abortedToolRoundStrategy: "fill",
    defaultAgent: "default",
    defaultModel: null,
    defaultImageModel: null,
    defaultMigrationModel: null,
    namingModel: null,
    viewMode: "detailed",
  } as const;
}

/** 一条助手定义的文档（`config.agents.*` 交回来的那一格） */
function agentDoc(overrides: Partial<AgentDefinition> = {}): AgentDefinition {
  return {
    id: "default",
    name: "默认 Agent",
    messages: [],
    modelId: "m1",
    tokenThresholds: { handoff: 1000, guard: 2000 },
    modelParams: {},
    custom: false,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    ...overrides,
  };
}

/** `config.mcp.list` 的一行：一条服务器 + 它写在哪一层 */
function mcpEntry(scope: string, server: Record<string, unknown>) {
  return { scope, server };
}

function discoveryDoc(): { servers: ReturnType<typeof mcpEntry>[] } {
  return {
    servers: [mcpEntry("workspaceAiZen", { id: "pty", transport: "stdio", command: "npx" })],
  };
}

/**
 * 一段会话的整行（`sessionViewSchema`，宿主那一侧 `session.list` / `session.open` / `_session`
 * 那一片逐格同形）。
 */
function sessionView(overrides: Partial<SessionView> = {}): SessionView {
  return {
    id: "sess-1",
    sessionId: "sess-1",
    workspaceId: "ws-1",
    name: "会话一",
    nameSource: "user",
    pinned: false,
    agentId: "default",
    modelId: "m1",
    thinkingLevel: null,
    lineage: null,
    // 时间一律 epoch 毫秒
    createdAt: Date.parse("2026-10-01T00:00:00.000Z"),
    updatedAt: Date.parse("2026-10-01T00:00:00.000Z"),
    ext: {},
    alive: true,
    queued: 0,
    handingOff: false,
    // 交接那一颗模块认领的三格（`sessionRowSchema` 之外的声明合并）：行上必在
    autoHandoff: false,
    handoffThreshold: null,
    guardThreshold: null,
    ...overrides,
  };
}

/**
 * 宿主 `workspace.list` 的一行（`cwd` 是它那台机器上的路径，时间一律 epoch 毫秒）。
 *
 * 没有「目录还在不在」那一格（宿主不报），所以第三个参数只是给用例标一下意图，不再进对象。
 */
function workspaceRow(id: string, cwd: string, name = id) {
  return { id, name, cwd, createdAt: Date.parse("2026-10-01T00:00:00.000Z") };
}

/** `workspace.reload` 的一份回执（`/reload` 那一句文案读的就是它） */
function reloadReport(overrides: Partial<WorkspaceReload> = {}): WorkspaceReload {
  return {
    workspaceId: "ws-1",
    cwd: "/tmp/one",
    live: true,
    reread: { config: true, definitions: true },
    errors: [],
    sources: [],
    available: { tools: 0, skills: 1, mcps: 2 },
    notRefreshed: [],
    ...overrides,
  };
}

/**
 * 会话那一面的替身：只造命令层真正读的那几格（其余成员由真的 `ChatSession` 提供，命令层一个
 * 都不碰）。所以这里能直接用，而不必逐个补空。
 *
 * 动作的替身会把自己那一格改掉（置顶翻了、名字换了、模型换了）：命令层上屏的那句话读的是动作之后
 * 那一刻，替身不改就等于用一个永远不变的行去验「改完说什么」。
 */
interface SessionStub {
  sessionId: string;
  name: string;
  view: SessionView;
  workspaceId: string;
  agentId: string;
  /** 那三档（`null` = 读数还没回来）：`/model` `/think` 忙时那一问看它 */
  state: SessionState | null;
  hidden: {
    pinned: boolean | null;
    modelId: string | null;
    thinkingLevel: string | null;
    alive: boolean | null;
    inboxPending: number;
    messages: AgentNS.Message[];
  };
  get pinned(): boolean | null;
  get modelId(): string | null;
  get thinkingLevel(): string | null;
  get alive(): boolean | null;
  get inboxPending(): number;
  get messages(): readonly AgentNS.Message[];
  /** 投一条消息（`/low` 走这一手）：记账留着，用例从 `calls` 里读「哪一句、哪一档」 */
  send: (content: AgentNS.MessageContent, options?: SendOptions) => Promise<SendReceipt>;
  pin: (pinned?: boolean) => Promise<void>;
  rename: (name: string) => Promise<void>;
  retitle: () => Promise<TitleOutcome>;
  rewind: (
    messageId: string,
  ) => Promise<{ content: AgentNS.MessageContent; removed: number; assetIds: readonly string[] }>;
  setModel: (request: { modelId?: string; thinkingLevel?: string | null }) => Promise<void>;
  clearInbox: () => Promise<number>;
  handoffStart: (options?: { kind?: "document" | "swap"; mode?: "self" | "summary" }) => Promise<{
    sessionId: string;
  }>;
  cost: () => Promise<{ messages: number; assets: number }>;
  remove: () => Promise<{ messages: number; assets: number; inbox: number; sessions: number }>;
  reload: () => Promise<WorkspaceReload>;
}

interface SessionOverrides extends Partial<Omit<SessionStub, "hidden">> {
  pinned?: boolean | null;
  modelId?: string | null;
  thinkingLevel?: string | null;
  alive?: boolean | null;
  inboxPending?: number;
  messages?: AgentNS.Message[];
}

function sessionStub(overrides: SessionOverrides = {}): SessionStub {
  const { pinned, modelId, thinkingLevel, alive, inboxPending, messages, ...rest } = overrides;
  const view = rest.view ?? sessionView({ id: "sess-1", name: "第一段" });
  const stub: SessionStub = {
    sessionId: "sess-1",
    name: "第一段",
    view,
    workspaceId: view.workspaceId,
    agentId: view.agentId,
    // 缺省「不知道忙不忙」：要验忙时那一问的用例自己改成 `working`
    state: null,
    hidden: {
      pinned: pinned ?? view.pinned,
      modelId: modelId === undefined ? view.modelId : modelId,
      thinkingLevel: thinkingLevel === undefined ? view.thinkingLevel : thinkingLevel,
      // 缺省这一段有活物、排队区是空的（`/kill` 那一组按需覆盖）
      alive: alive === undefined ? true : alive,
      inboxPending: inboxPending ?? 0,
      messages: messages ?? [
        { id: "u-1", createdAt: 1, role: AgentNS.Role.User, content: "第一条" },
        { id: "a-1", createdAt: 2, role: AgentNS.Role.Assistant, content: "答一" },
        { id: "u-2", createdAt: 3, role: AgentNS.Role.User, content: "第二条" },
      ],
    },
    get pinned() {
      return this.hidden.pinned;
    },
    get modelId() {
      return this.hidden.modelId;
    },
    get thinkingLevel() {
      return this.hidden.thinkingLevel;
    },
    get alive() {
      return this.hidden.alive;
    },
    get inboxPending() {
      return this.hidden.inboxPending;
    },
    get messages() {
      return this.hidden.messages;
    },
    // `/low` 那一手：投进去那一条的身份（这一层只关心递给它什么，回执给一份完整形状）
    send: vi.fn(async (_content: AgentNS.MessageContent, _options?: SendOptions) => ({
      sessionId: stub.sessionId,
      messageId: "m-sent",
      warnings: [] as string[],
    })),
    // 不给参数就是翻转（宿主那一条的口径）：替身照它办
    pin: vi.fn(async (value?: boolean) => {
      stub.hidden.pinned = value ?? !stub.hidden.pinned;
    }),
    rename: vi.fn(async (name: string) => {
      stub.name = name;
      stub.view = { ...stub.view, name, nameSource: "user" };
    }),
    retitle: vi.fn(async (): Promise<TitleOutcome> => ({ name: "新名字", nameSource: "auto" })),
    rewind: vi.fn(async () => ({ content: "第二条", removed: 2, assetIds: [] as string[] })),
    setModel: vi.fn(async (request: { modelId?: string; thinkingLevel?: string | null }) => {
      if (request.modelId !== undefined) stub.hidden.modelId = request.modelId;
      if (request.thinkingLevel !== undefined) stub.hidden.thinkingLevel = request.thinkingLevel;
    }),
    clearInbox: vi.fn(async () => 0),
    handoffStart: vi.fn(async () => ({ sessionId: "sess-1" })),
    cost: vi.fn(async () => ({ messages: 3, assets: 1 })),
    remove: vi.fn(async () => ({ messages: 3, assets: 1, inbox: 0, sessions: 1 })),
    // 缺省：盘上那几份都没变（`/reload` 那一组按需覆盖成别的形状）
    reload: vi.fn(async () => reloadReport()),
    ...rest,
  };
  return stub;
}

/**
 * 缺省打桩：一条「哪都能问一句」的路由表，单个用例按需覆盖。
 *
 * 偏好那一半是 `settings.get` / `settings.set`（新形状）：一张登记表，写一格之后那张表跟着变
 * （与真宿主同一个读数：`null` 就是恢复默认、那一行回到它的 `default`）。
 */
function baseRoutes(): Routes {
  const rows = settingRows({ defaultAgent: "default" });
  return {
    "config.get": () => ({ config: configDoc() }),
    "settings.get": () => ({ settings: rows }),
    "settings.set": (params) => {
      const { key, value } = params as { key: string; value: unknown };
      return { settings: appliedRows(rows, key, value) };
    },
    "config.agents.get": () => ({ definition: agentDoc() }),
    "config.agents.list": () => [agentDoc()],
    "config.agents.update": () => ({ definition: agentDoc() }),
    "config.mcp.list": () => discoveryDoc(),
    // `session.list` 的出参是 `{ sessions }`（顺序宿主排好：置顶优先 + 最后动过的时刻倒序）
    "session.list": () => ({
      sessions: [
        sessionView({ id: "sess-1", sessionId: "sess-1", name: "会话一" }),
        sessionView({ id: "sess-2", sessionId: "sess-2", name: "会话二" }),
      ],
    }),
    "session.open": () => ({ session: sessionView(), messages: [], inbox: [] }),
    "session.close": (params) => ({ sessionId: params.sessionId }),
    "workspace.list": () => [workspaceRow("ws-1", "/tmp/one", "项目一")],
    "workspace.ensure": () => ({ workspace: workspaceRow("ws-9", "/tmp/new", "新项目") }),
    "workspace.remove": () => ({ sessions: [], messages: 0, inbox: 0 }),
    "host.shutdown": () => ({ accepted: true }),
  };
}

function createHost(
  options: {
    session?: SessionOverrides;
    routes?: Routes;
    /** 这次连的是哪台宿主（`/ws` 靠它分辨本机与远端）；缺省本机 */
    localHost?: boolean;
    /** 这一条连接是怎么连上的（`/upgrade` 只在本机那一台上做得了）；缺省本机 */
    hostMode?: "local" | "remote";
    /** 这一台装了哪几颗模块（`host.initialize` 的快照）；缺省不给 = 全露 */
    modules?: readonly string[];
    /** 本进程挂着的会话（`/sessions` 的两处数据之一，缺省一段也没有） */
    liveSessions?: CommandLiveSession[];
  } = {},
): {
  host: ChatCommandHost;
  session: SessionStub;
  calls: CallRecord[];
  notices: Array<{ text: string; tone?: NoticeTone }>;
  logs: string[];
} {
  const notices: Array<{ text: string; tone?: NoticeTone }> = [];
  const logs: string[] = [];
  const calls: CallRecord[] = [];
  const session = sessionStub(options.session);
  const routes = { ...baseRoutes(), ...options.routes };
  let viewMode: "detailed" | "brief" = "detailed";
  const host: ChatCommandHost = {
    session: session as unknown as ChatSession,
    api: fakeApi(routes, calls),
    // 本机那几句话的去处：`/lang` 写偏好失败那一句（这一组不关心它说了什么，但要能说得出去了哪儿）
    logger: (line) => logs.push(line),
    notice: (text, tone) => notices.push({ text, tone }),
    clearTranscript: vi.fn(),
    toggleViewMode: vi.fn(() => {
      viewMode = viewMode === "brief" ? "detailed" : "brief";
      return viewMode;
    }),
    exit: vi.fn(),
    suspendTerminal: async (fn: () => void | Promise<void>) => {
      await fn();
    },
    openWizard: vi.fn(async () => {}),
    openKeyEditor: vi.fn(async () => {}),
    // 「让这个端点的密钥就位」：缺省「配不上」（`/model` 那组用例按需覆写成 `true`）
    ensureKey: vi.fn(async () => false),
    doExit: vi.fn(async () => {}),
    // 覆盖层入口是一个异步口（命令层拿不到 React setter）：默认「没人作答」，
    // 需要作答的用例自己替换它。
    pick: vi.fn(async () => null),
    showDetail: vi.fn(async () => {}),
    // 表单那个口（`/form` 用它）：默认「没有填」，需要看内容的用例自己替换
    askForm: vi.fn(async () => ({ action: "cancel" as const })),
    // 换会话的两个口子（`/new` / `/sessions`）：会话归进程所有，命令层只说「换成哪一段」
    newSession: vi.fn(async () => "conv-new"),
    liveSessions: options.liveSessions ?? [],
    // `/delete` 删完之后把这一段从登记里摘掉（注册表的口子；这一组只看它调没调、传的哪一段）
    dropSession: vi.fn(),
    setInputText: vi.fn(),
    refreshLocale: vi.fn(),
    localHost: options.localHost ?? true,
    // 这一组用例连的是本机那一台（发现文件 + 拉起）：`/upgrade` 那一支只在它上面做得了
    hostMode: options.hostMode ?? "local",
    enterWorkspace: vi.fn(async () => {}),
    ...(options.modules === undefined ? {} : { modules: options.modules }),
  };
  return { host, session, calls, notices, logs };
}

/** 接管选择器：记下标题 / 标签 / 提示 / 值并立即作答（不真弹覆盖层） */
function capturePick(host: ChatCommandHost, answer: string | null) {
  const seen = {
    title: "",
    labels: [] as string[],
    hints: [] as (string | undefined)[],
    // `value` 也记一份：有些项的值是命令层自己定的哨兵（比如「清掉」），用例要从这儿取回来，
    // 而不是把哨兵值在用例里再写一遍
    values: [] as string[],
    // 第三格（附加项）：`/sessions` 与 `/load` 拿 `initialValue` 把光标先放到当前那一段上，
    // 其余选择器不传（`undefined`）
    options: undefined as PickOptions | undefined,
  };
  host.pick = async (title, items, options) => {
    seen.title = title;
    seen.labels = items.map((item) => item.label);
    seen.hints = items.map((item) => item.hint);
    seen.values = items.map((item) => item.value);
    seen.options = options;
    return answer;
  };
  return seen;
}

/** 多级选择器：按顺序把答案交回去，并把每一级看到的东西记下来 */
function capturePicks(host: ChatCommandHost, answers: Array<string | null>) {
  const seen: Array<{
    title: string;
    labels: string[];
    hints: (string | undefined)[];
    values: string[];
    options: PickOptions | undefined;
  }> = [];
  let index = 0;
  host.pick = async (title, items, options) => {
    seen.push({
      title,
      labels: items.map((item) => item.label),
      hints: items.map((item) => item.hint),
      values: items.map((item) => item.value),
      options,
    });
    return answers[index++] ?? null;
  };
  return seen;
}

const texts = (notices: Array<{ text: string }>) => notices.map((n) => n.text).join("\n");
const methods = (calls: CallRecord[]) => calls.map((call) => call.method);

/** 界面上那个时刻（本地时区 HH:MM）：与命令层 `clockOf` 同一把尺子，不追时区 */
function clock(at: number): string {
  const date = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

describe("/new：开新的一段，不打断当前那一段", () => {
  it("向注册表要一段新的（不要原地 `reset`），并带着一句话换屏过去", async () => {
    const { host, session, notices } = createHost();

    await runCommand("new", "/new", host);

    // 开新会话的路走注册表：原地 `adopt` 会把这一段会话挪到新会话上，旧那段就丢订阅了
    expect(host.newSession).toHaveBeenCalledTimes(1);
    expect(host.clearTranscript).not.toHaveBeenCalled();
    // 换屏时把「已开始新会话」带到新屏（旧屏的通知栏跟着卸载了）
    expect(host.exit).toHaveBeenCalledWith({
      load: { sessionId: "conv-new" },
      notice: t("cmd.new.started"),
    });
    // 走重挂载这一支就不会再就地弹一句话（新屏会自己说）
    expect(notices).toEqual([]);
    // 当前那一段的会话一个动作都没被叫：没在它身上开新会话
    expect(session.setModel).not.toHaveBeenCalled();
  });
});

describe("/sessions：列会话与切换", () => {
  it("名字按来源写：占位名说「新会话 + 时刻」，存档名标一句「存档」", async () => {
    const at = Date.parse("2026-10-01T00:00:00.000Z");
    const { host } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({ id: "s-1", name: "新会话", nameSource: "default", createdAt: at }),
            sessionView({ id: "s-2", name: "交接存档", nameSource: "handoff" }),
            sessionView({ id: "s-3", name: "自己起的名", nameSource: "user" }),
          ],
        }),
      },
    });
    const seen = capturePick(host, null);

    await runCommand("sessions", "/sessions", host);

    expect(seen.labels).toEqual([
      t("cmd.sessions.untitled", { time: clock(at) }),
      t("cmd.sessions.archived", { name: "交接存档" }),
      "自己起的名",
    ]);
  });

  it("行从 `session.list` 来（按当前项目）；挂着的那一段多说出具体那一句（`phaseText`）", async () => {
    const { host, calls } = createHost({
      routes: {
        // 行上那几格是宿主现算的：`sess-2` 正在跑
        "session.list": () => ({
          sessions: [
            sessionView({ id: "sess-1", sessionId: "sess-1", name: "会话一" }),
            sessionView({ id: "sess-2", sessionId: "sess-2", name: "会话二", state: "working" }),
          ],
        }),
      },
      liveSessions: [
        {
          sessionId: "sess-2",
          name: "会话二",
          state: "working",
          alive: true,
          phaseText: "正在写回复",
          inboxPending: 2,
        },
      ],
    });
    const seen = capturePick(host, null);

    await runCommand("sessions", "/sessions", host);

    // 一次 `session.list`，入参是当前这一段的项目
    expect(calls).toEqual([
      { method: "session.list", verb: "query", params: { workspaceId: "ws-1" } },
    ]);
    // 挂着的那一段（`sess-2`）说得出正在跑的具体那一句，还有本地压着的条数
    expect(seen.hints[1]).toContain("正在写回复");
    expect(seen.hints[1]).toContain(t("cmd.sessions.inboxPending", { n: 2 }));
    // 没挂着的那一段（`sess-1`）：行上说我活着、没在干活（`state` 那一格没出现），
    // 于是状态那一段一个字也不说 —— 不猜它在干什么
    expect(seen.hints[0]).not.toContain(t("cmd.sessions.working"));
    expect(seen.hints[0]).not.toContain(t("cmd.sessions.inboxPending", { n: 2 }));
    expect(seen.hints[0]).not.toContain(t("cmd.sessions.workspace", { name: "项目一" }));
  });

  /**
   * 每一段都要说出自己此刻在干什么：事实读的是 `session.list` 那一行上现算的那几格
   * （`alive` / `state` / `queued`），不是只认本进程 enter 过的那几段（`liveSessions` 里那几段 ——
   * 没切过去过的行在那里根本没有，而它们就在表上占着一行）。
   */
  it("不在本进程那一批里的行也带状态（行上的 alive / state / queued 就是「此刻」）", async () => {
    const { host } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({ id: "s-1", name: "在跑的那段", state: "working" }),
            sessionView({ id: "s-2", name: "等活的那段", state: "pending", queued: 2 }),
            sessionView({ id: "s-3", name: "闲着的那段", state: "idle" }),
            sessionView({ id: "s-4", name: "没起来的那段", alive: false }),
            sessionView({ id: "s-5", name: "正在交接的那段", state: "idle", handingOff: true }),
          ],
        }),
      },
    });
    // `liveSessions` 是空的：这五行本进程一段都没开过
    const seen = capturePick(host, null);

    await runCommand("sessions", "/sessions", host);

    expect(seen.hints[0]).toContain(t("cmd.sessions.working"));
    expect(seen.hints[1]).toContain(t("cmd.sessions.queued"));
    // 行上那个 `queued` 就是「还压着几条」：不在本进程里的行也说得出
    expect(seen.hints[1]).toContain(t("cmd.sessions.inboxPending", { n: 2 }));
    expect(seen.hints[2]).toContain(t("cmd.sessions.idle"));
    // 没起来的那一段：说「未运行」，不说「闲着」，也不说压着几条
    expect(seen.hints[2]).not.toContain(t("cmd.sessions.dead"));
    expect(seen.hints[3]).toContain(t("cmd.sessions.dead"));
    expect(seen.hints[3]).not.toContain(t("cmd.sessions.idle"));
    expect(seen.hints[3]).not.toContain(t("cmd.sessions.inboxPending"));
    // 正在交接：借用现成那一句（没有就另造一条词的事不在这里干）
    expect(seen.hints[4]).toContain(t("phase.handoff"));
  });

  it("本地那一段带着 `phaseText` 就优先用它那句；不在本进程里的行退回通用的「处理中」", async () => {
    const { host } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({
              id: "sess-1",
              sessionId: "sess-1",
              name: "本进程那段",
              state: "working",
            }),
            sessionView({
              id: "sess-2",
              sessionId: "sess-2",
              name: "别处跑的那段",
              state: "working",
            }),
          ],
        }),
      },
      liveSessions: [
        {
          sessionId: "sess-1",
          name: "本进程那段",
          state: "working",
          alive: true,
          phaseText: "正在调用工具…",
          inboxPending: 0,
        },
      ],
    });
    const seen = capturePick(host, null);

    await runCommand("sessions", "/sessions", host);

    expect(seen.hints[0]).toContain("正在调用工具…");
    expect(seen.hints[0]).not.toContain(t("cmd.sessions.working"));
    expect(seen.hints[1]).toContain(t("cmd.sessions.working"));
  });

  it("排队条数：本地 `inboxPending > 0` 优先，否则才读行上的 `queued`", async () => {
    const { host } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({
              id: "sess-1",
              sessionId: "sess-1",
              name: "本进程那段",
              state: "working",
              queued: 5,
            }),
            sessionView({
              id: "sess-2",
              sessionId: "sess-2",
              name: "别处那段",
              state: "working",
              queued: 4,
            }),
          ],
        }),
      },
      liveSessions: [
        {
          sessionId: "sess-1",
          name: "本进程那段",
          state: "working",
          alive: true,
          phaseText: null,
          inboxPending: 2,
        },
      ],
    });
    const seen = capturePick(host, null);

    await runCommand("sessions", "/sessions", host);

    // 本地那一份比行上的快照更贴近此刻：有就报它，不把两个数都印出来
    expect(seen.hints[0]).toContain(t("cmd.sessions.inboxPending", { n: 2 }));
    expect(seen.hints[0]).not.toContain(t("cmd.sessions.inboxPending", { n: 5 }));
    // 本地压着 0 条时退回行上的 `queued`
    expect(seen.hints[1]).toContain(t("cmd.sessions.inboxPending", { n: 4 }));
  });

  /** 默认项：`/sessions` 的第三个参数里带着当前那一段的 id（光标先压在它自己身上） */
  it("默认选中当前这一段：把当前会话的 id 作为 `initialValue` 交给选择器", async () => {
    const { host, notices } = createHost();
    const seen = capturePick(host, "sess-1");

    await runCommand("sessions", "/sessions", host);

    expect(seen.options).toEqual({ initialValue: "sess-1" });
    // 回车即落在它自己身上：走「已是当前会话」那条分支，不重挂载
    expect(texts(notices)).toBe(t("cmd.sessions.already"));
    expect(host.exit).not.toHaveBeenCalled();
  });

  it("`--all` 也一样：当前那一段排在哪儿都默认压在它上面", async () => {
    const { host } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({ id: "s-1", name: "一号", workspaceId: "ws-1" }),
            sessionView({ id: "sess-1", name: "当前那段", workspaceId: "ws-1" }),
          ],
        }),
      },
    });
    const seen = capturePick(host, null);

    await runCommand("sessions", "/sessions --all", host);

    expect(seen.options).toEqual({ initialValue: "sess-1" });
  });

  it("当前那一段不在列表里时：`initialValue` 依旧是它，而它不在 `values` 里（选择器退回第一行）", async () => {
    const { host } = createHost({
      routes: {
        // 跨项目没搜到 / 它被删了：表上就是没有 `sess-1`
        "session.list": () => ({
          sessions: [
            sessionView({ id: "s-1", name: "一号" }),
            sessionView({ id: "s-2", name: "二号" }),
          ],
        }),
      },
    });
    const seen = capturePick(host, null);

    await runCommand("sessions", "/sessions", host);

    expect(seen.options?.initialValue).toBe("sess-1");
    expect(seen.values).not.toContain(seen.options?.initialValue);
  });

  /**
   * `--all` 是全库那一档：宿主那一条不给 `workspaceId` 就是全仓，而且它已经排好序（置顶优先 +
   * 最后动过的时刻倒序）。客户端只剩一件事 —— 把 `workspaceId` 换成项目名：列表上那一行要印得出
   * 人认得的名字。
   */
  it("`--all` / `-a`：一次不带项目的 `session.list` + 一次 `workspace.list`（只为取项目名），顺序照宿主给的", async () => {
    const { host, calls } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({ id: "s-1", name: "置顶的那段", workspaceId: "ws-1", pinned: true }),
            sessionView({ id: "s-2", name: "刚聊过的那段", workspaceId: "ws-2" }),
          ],
        }),
        "workspace.list": () => [
          workspaceRow("ws-1", "/tmp/one", "项目一"),
          workspaceRow("ws-2", "/tmp/two", "项目二"),
        ],
      },
    });
    const seen = capturePick(host, null);

    await runCommand("sessions", "/sessions --all", host);

    expect(calls.map((call) => `${call.method}:${JSON.stringify(call.params)}`)).toEqual([
      "session.list:{}",
      "workspace.list:{}",
    ]);
    // 顺序是宿主给的那一份，这一层一次都不排：两处各排一次，某天次序改了就只剩一处认新口径
    expect(seen.labels).toEqual(["置顶的那段", "刚聊过的那段"]);
    expect(seen.hints[0]).toContain(t("cmd.sessions.pinned"));
    expect(seen.hints[0]).toContain(t("cmd.sessions.workspace", { name: "项目一" }));
    expect(seen.hints[1]).toContain(t("cmd.sessions.workspace", { name: "项目二" }));
  });

  it("选中即切：把选中那段交给重挂载（不碰任何会话的生死）", async () => {
    const { host, session, calls } = createHost();
    capturePick(host, "sess-2");

    await runCommand("sessions", "/sessions", host);

    expect(host.exit).toHaveBeenCalledWith({ load: { sessionId: "sess-2" } });
    expect(methods(calls)).toEqual(["session.list"]);
    expect(session.remove).not.toHaveBeenCalled();
    expect(session.handoffStart).not.toHaveBeenCalled();
  });

  it("选中当前那一段：只说一声，不重挂载", async () => {
    const { host, notices } = createHost();
    capturePick(host, "sess-1");

    await runCommand("sessions", "/sessions", host);

    expect(texts(notices)).toBe(t("cmd.sessions.already"));
    expect(host.exit).not.toHaveBeenCalled();
  });

  it("Esc / 取消：只说一声，不换屏", async () => {
    const { host, notices } = createHost();
    capturePick(host, null);

    await runCommand("sessions", "/sessions", host);

    expect(texts(notices)).toBe(t("cmd.sessions.cancelled"));
    expect(host.exit).not.toHaveBeenCalled();
  });

  it("只有当前这一段：给一句人话，不弹只有一行的选择器", async () => {
    const { host, notices } = createHost({
      routes: {
        "session.list": () => ({ sessions: [sessionView({ id: "sess-1", name: "会话一" })] }),
      },
    });
    const seen = capturePick(host, null);

    await runCommand("sessions", "/sessions", host);

    expect(seen.title).toBe("");
    expect(texts(notices)).toBe(t("cmd.sessions.onlyOne"));
  });

  it("一条都没有：给一句能照着做的话（项目里 / 整台宿主两种口径）", async () => {
    for (const [raw, key] of [
      ["/sessions", "cmd.sessions.none"],
      ["/sessions --all", "cmd.sessions.noneAll"],
    ] as const) {
      const { host, notices } = createHost({
        routes: { "session.list": () => ({ sessions: [] }) },
      });
      const seen = capturePick(host, null);

      await runCommand("sessions", raw, host);

      expect(seen.title).toBe("");
      expect(texts(notices)).toBe(t(key));
    }
  });

  /** 死掉的那一段（`alive === false`）也在列表里：切过去只是看，要发话才会重新叫起来 */
  it("死掉的那一段也在列表里（切过去只是看，要发话才会重新叫起来）", async () => {
    const { host } = createHost({
      routes: {
        // 行上那几格是宿主现算的那一份：`sess-2` 没有活物
        "session.list": () => ({
          sessions: [
            sessionView({ id: "sess-1", sessionId: "sess-1", name: "会话一" }),
            sessionView({ id: "sess-2", sessionId: "sess-2", name: "会话二", alive: false }),
          ],
        }),
      },
      liveSessions: [
        {
          sessionId: "sess-2",
          name: "会话二",
          state: null,
          alive: false,
          phaseText: null,
          inboxPending: 3,
        },
      ],
    });
    const seen = capturePick(host, null);

    await runCommand("sessions", "/sessions", host);

    expect(seen.hints[1]).toContain(t("cmd.sessions.dead"));
    // 死了就没有「在干什么」那一句，但还压着几条照样说
    expect(seen.hints[1]).not.toContain(t("cmd.sessions.idle"));
    expect(seen.hints[1]).toContain(t("cmd.sessions.inboxPending", { n: 3 }));
  });

  it("别名 /ps 与 /sessions 是同一条（斜杠菜单也只列一次）", async () => {
    for (const raw of ["/sessions", "/ps"]) {
      const { host } = createHost();
      const seen = capturePick(host, null);

      await runCommand(raw.slice(1), raw, host);

      expect(seen.title).toBe(t("cmd.sessions.title"));
    }
  });
});

describe("/back：按消息 id 撤回，内容回填输入框", () => {
  it("只列用户消息、最近的在最前，选中的是**消息 id** 不是下标", async () => {
    const { host } = createHost();
    const seen = capturePick(host, null);

    await runCommand("back", "/back", host);

    expect(seen.values).toEqual(["u-2", "u-1"]);
    expect(seen.labels).toEqual(["第二条", "第一条"]);
    // 其它选择器不传默认项（第 0 行）：只有会话切换那两处（`/sessions` / `/load`）带了 `initialValue`
    expect(seen.options).toBeUndefined();
  });

  /**
   * 换屏那一格**不带**消息表：撤回的摘除是宿主随后那一片 `_message_removed` 落到镜像上的事，
   * 这一句调用那一刻的镜像还是旧的 —— 递过去等于让新屏先照它画一遍要撤回的那几条，再自己擦。
   * 新屏本来就是一个订阅者，照旧自己从镜像读。
   */
  it("撤回后重挂载：带上此刻的会话 id 与被撤回的内容，不带一份过时的消息表", async () => {
    const { host, session } = createHost();
    capturePick(host, "u-2");

    await runCommand("back", "/back", host);

    expect(session.rewind).toHaveBeenCalledWith("u-2");
    expect(host.exit).toHaveBeenCalledWith({
      restart: true,
      sessionId: "sess-1",
      initialInput: "第二条",
      initialAssetIds: [],
      // 条数用回执里那一个（删掉几条是宿主数的）
      notice: t("cmd.back.done", { n: 2 }),
    });
    // 上面那一比是逐格比的：真的多带一格 `messages` 就会红（不另写一条「没有那一格」）
  });

  it("带图的那条：素材按原顺序跟着回填一起交回输入框", async () => {
    const { host, session } = createHost({
      session: {
        messages: [
          {
            id: "u-1",
            createdAt: 1,
            role: AgentNS.Role.User,
            content: [
              { type: "text", text: "看这两张" },
              { type: "image", assetId: "a-1" },
              { type: "image", assetId: "a-2" },
            ],
          },
        ],
      },
      routes: {},
    });
    session.rewind = vi.fn(async () => ({
      content: [
        { type: "text", text: "看这两张" },
        { type: "image", assetId: "a-1" },
        { type: "image", assetId: "a-2" },
      ] as AgentNS.MessageContent,
      removed: 1,
      assetIds: ["a-1", "a-2"] as readonly string[],
    }));
    capturePick(host, "u-1");

    await runCommand("back", "/back", host);

    // 那几张的 id 由 `session.rewind` 从正文里认出来（今天正文里那一格是 `{ type: "image", assetId }`）
    expect(host.exit).toHaveBeenCalledWith({
      restart: true,
      sessionId: "sess-1",
      initialInput: "看这两张",
      initialAssetIds: ["a-1", "a-2"],
      notice: t("cmd.back.done", { n: 1 }),
    });
  });

  it("取消选择：不调撤回、不重挂载", async () => {
    const { host, session, notices } = createHost();
    capturePick(host, null);

    await runCommand("back", "/back", host);

    expect(session.rewind).not.toHaveBeenCalled();
    expect(host.exit).not.toHaveBeenCalled();
    expect(texts(notices)).toBe(t("cmd.back.cancelled"));
  });

  it("没有用户消息：报「还没有可撤回的消息」，不弹选择器", async () => {
    const { host, notices } = createHost({
      session: {
        messages: [{ id: "a-1", createdAt: 1, role: AgentNS.Role.Assistant, content: "答一" }],
      },
    });
    const seen = capturePick(host, "u-1");

    await runCommand("back", "/back", host);

    expect(seen.title).toBe("");
    expect(notices.at(-1)).toEqual({ text: t("cmd.back.empty"), tone: "error" });
  });

  it("候选一条不丢：怎么滚动是渲染层的事，命令层把全部消息都交上去", async () => {
    const messages: AgentNS.Message[] = Array.from({ length: 40 }, (_, index) => ({
      id: `u-${index}`,
      createdAt: index,
      role: AgentNS.Role.User,
      content: `第 ${index} 句`,
    }));
    const { host } = createHost({ session: { messages } });
    const seen = capturePick(host, null);

    await runCommand("back", "/back", host);

    expect(seen.values).toHaveLength(40);
  });

  it("`/revert` 是别名：落到同一个处理器", async () => {
    const { host, session } = createHost();
    capturePick(host, "u-2");

    await runCommand("revert", "/revert", host);

    expect(session.rewind).toHaveBeenCalledWith("u-2");
  });
});

describe("/load：列表来自 session.list，选中后换会话", () => {
  it("按当前项目问列表，读的是宿主给的顺序（不自己排）", async () => {
    const { host, calls } = createHost();
    const seen = capturePick(host, "sess-2");

    await runCommand("load", "/load", host);

    expect(calls).toEqual([
      { method: "session.list", verb: "query", params: { workspaceId: "ws-1" } },
    ]);
    expect(seen.values).toEqual(["sess-1", "sess-2"]);
  });

  /** 默认项：`/load`（含 `--all`）也把光标先压在当前那一段上，回车即落在它自己身上 */
  it("默认选中当前这一段：把当前会话的 id 作为 `initialValue` 交给选择器", async () => {
    for (const raw of ["/load", "/load --all", "/load -a"]) {
      const { host } = createHost();
      const seen = capturePick(host, "sess-1");

      await runCommand("load", raw, host);

      expect(seen.options).toEqual({ initialValue: "sess-1" });
    }
  });

  it("当前那一段不在列表里时：`initialValue` 依旧是它，而它不在 `values` 里（选择器退回第一行）", async () => {
    const { host } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({ id: "s-1", name: "一号" }),
            sessionView({ id: "s-2", name: "二号" }),
          ],
        }),
      },
    });
    const seen = capturePick(host, null);

    await runCommand("load", "/load", host);

    expect(seen.options?.initialValue).toBe("sess-1");
    expect(seen.values).not.toContain(seen.options?.initialValue);
  });

  it("`--all` / `-a`：一次不带项目的 `session.list` 就是全仓（宿主没有「全库列会话」这条口的年代过去了）", async () => {
    const { host, calls } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({ id: "s-1", name: "一号", workspaceId: "ws-1" }),
            sessionView({ id: "s-2", name: "二号", workspaceId: "ws-2" }),
          ],
        }),
      },
    });
    const seen = capturePick(host, null);

    await runCommand("load", "/load --all", host);

    expect(calls.map((call) => `${call.method}:${JSON.stringify(call.params)}`)).toEqual([
      "session.list:{}",
    ]);
    // 每条带上它属于哪个项目（`--all` 那一档的提示说的就是这件事）
    expect(seen.hints).toEqual([
      t("cmd.load.hintAll", { workspace: "ws-1", id: "s-1" }),
      t("cmd.load.hintAll", { workspace: "ws-2", id: "s-2" }),
    ]);
  });

  it("`--all` 但宿主上一条会话也没有：同样报「还没有会话」，不弹选择器", async () => {
    const { host, notices } = createHost({
      routes: {
        "session.list": () => ({ sessions: [] }),
        "workspace.list": () => [],
      },
    });
    const seen = capturePick(host, null);

    await runCommand("load", "/load --all", host);

    expect(seen.title).toBe("");
    expect(notices.at(-1)).toEqual({ text: t("cmd.load.none"), tone: "error" });
  });

  it("不带 `--all` 时只看这一段自己的项目（一次 session.list，不问 workspace.list）", async () => {
    const { host, calls } = createHost();

    await runCommand("load", "/load", host);

    expect(methods(calls)).toEqual(["session.list"]);
    expect(calls[0]!.params).toEqual({ workspaceId: "ws-1" });
  });

  it("选中后交给上层换会话（只给 id，消息与助手定义由新的会话自己取）", async () => {
    const { host } = createHost();
    capturePick(host, "sess-2");

    await runCommand("load", "/load", host);

    expect(host.exit).toHaveBeenCalledWith({ load: { sessionId: "sess-2" } });
  });

  it("交接另起的那段存档会话出现在候选里（列表每次现问 `session.list`，不缓存）", async () => {
    const { host, calls } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({ id: "s-1", name: "现在的", nameSource: "user" }),
            sessionView({ id: "s-2", name: "上一段", nameSource: "handoff" }),
          ],
        }),
      },
    });
    const seen = capturePick(host, null);

    await runCommand("load", "/load", host);
    await runCommand("load", "/load", host);

    expect(seen.labels).toContain(t("cmd.sessions.archived", { name: "上一段" }));
    // 每次现问：两次命令 = 两次 `session.list`
    expect(methods(calls)).toEqual(["session.list", "session.list"]);
  });

  it("没有会话：报「还没有会话」，不弹选择器", async () => {
    const { host, notices } = createHost({
      routes: { "session.list": () => ({ sessions: [] }) },
    });
    const seen = capturePick(host, null);

    await runCommand("load", "/load", host);

    expect(seen.title).toBe("");
    expect(notices.at(-1)).toEqual({ text: t("cmd.load.none"), tone: "error" });
  });

  it("会话很多也全部交给选择器（不截断，标题不再说「只显示前几条」）", async () => {
    const sessions = Array.from({ length: 60 }, (_, index) =>
      sessionView({ id: `s-${index}`, sessionId: `s-${index}`, name: `会话 ${index}` }),
    );
    const { host } = createHost({ routes: { "session.list": () => ({ sessions }) } });
    const seen = capturePick(host, null);

    await runCommand("load", "/load", host);

    expect(seen.values).toHaveLength(60);
    expect(seen.title).toBe(t("cmd.load.titleReplacing"));
  });

  it("`--all` 一样全量交上去，标题说清「所有工作区」", async () => {
    const sessions = Array.from({ length: 60 }, (_, index) =>
      sessionView({ id: `s-${index}`, sessionId: `s-${index}`, name: `会话 ${index}` }),
    );
    const { host } = createHost({ routes: { "session.list": () => ({ sessions }) } });
    const seen = capturePick(host, null);

    await runCommand("load", "/load --all", host);

    expect(seen.values).toHaveLength(60);
    expect(seen.title).toBe(t("cmd.load.titleAll"));
  });
});

/**
 * 「处理中不可用」那道门（`CommandMeta.needsIdle`）。
 *
 * 判据是**会话那一面折出来的三档**（`state`），不是流上那一片 `status`：`status` 的 `unknown` 不是
 * 「闲」，拿它判「能不能改模型」，一条看不见的会话会被放行，而宿主那一侧紧接着就会拒。
 */
describe("忙时禁用", () => {
  it("`/back` 处理中不可用：不弹选择器，一个 procedure 都不发", async () => {
    const { host, calls, notices } = createHost({
      session: {
        state: "working",
        messages: [{ id: "u-1", createdAt: 1, role: AgentNS.Role.User, content: "第一句" }],
      },
    });

    await runCommand("back", "/back", host);

    expect(host.pick).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(texts(notices)).toBe(t("cmd.needsIdle", { name: "/back" }));
  });

  it("`/handoff` 与 `/migrate` 处理中不可用：宿主本来就会拒，别让人先走完选择器", async () => {
    for (const [name, raw] of [
      ["handoff", "/handoff"],
      ["migrate", "/migrate"],
    ] as const) {
      const { host, calls, notices } = createHost({
        session: {
          state: "working",
          messages: [{ id: "u-1", createdAt: 1, role: AgentNS.Role.User, content: "第一句" }],
        },
      });

      await runCommand(name, raw, host);

      expect(calls).toEqual([]);
      expect(texts(notices)).toBe(t("cmd.needsIdle", { name: `/${name}` }));
    }
  });

  it("`/new` 忙时照旧可用（新开一段不动运行中的那一段）", async () => {
    const { host, calls } = createHost({ session: { state: "working" } });

    await runCommand("new", "/new", host);

    expect(host.newSession).toHaveBeenCalledTimes(1);
    expect(host.exit).toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  /**
   * `pending` 不是闲着：本批收口了，但队列里那几条还没被取走 —— 它们下一批就会拿新参数去跑。
   * 所以这几条命令在 `pending` 上与 `working` 同一道门，一条规则，不按命令再分一次。
   *（这一档旧版叫 `queued`，内核今天叫 `pending`。）
   */
  it("有活压着没跑（state 是 pending）时同样拦：不是「闲着」", async () => {
    for (const [name, raw] of [
      ["back", "/back"],
      ["handoff", "/handoff"],
      ["model", "/model"],
      ["think", "/think"],
    ] as const) {
      const { host, calls, notices } = createHost({
        session: {
          state: "pending",
          messages: [{ id: "u-1", createdAt: 1, role: AgentNS.Role.User, content: "第一句" }],
        },
      });

      await runCommand(name, raw, host);

      expect(calls).toEqual([]);
      expect(texts(notices)).toBe(t("cmd.needsIdle", { name: `/${name}` }));
    }
  });

  it("`/clear` 忙时照旧可用（只清屏，上下文一个字不动）", async () => {
    const { host } = createHost({ session: { state: "working" } });

    await runCommand("clear", "/clear", host);

    expect(host.clearTranscript).toHaveBeenCalledTimes(1);
  });

  it("`/ws` 忙时照旧可用（换的是「下一段会话开在哪」）", async () => {
    const { host, notices } = createHost({ session: { state: "working" } });
    const seen = capturePick(host, "ws-1");

    await runCommand("ws", "/ws", host);

    // 没被那道门拦住：选择器真弹了，也确实切了
    expect(seen.values).toEqual(["ws-1"]);
    expect(texts(notices)).toContain(t("cmd.ws.switched", { name: "项目一", path: "/tmp/one" }));
  });
});

/**
 * `/pin` 只碰 `pinned` 一个格子：列表怎么排（置顶优先 + 最后动过的时刻倒序）是宿主的事。
 *
 * 不给参数就是**翻转**（宿主那一条的口径）：所以今天这一条不再先读一遍当前行再传反值 ——
 * 那一次读是旧版为了自己算反值才有的。
 */
describe("/pin：仅生成 pinned 一个字段，顺序归宿主", () => {
  it("无参：交给宿主的翻转（`pin()` 不带参数），不先读一遍现状", async () => {
    const { host, session, calls } = createHost();

    await runCommand("pin", "/pin", host);

    expect(session.pin).toHaveBeenCalledWith(undefined);
    // 一个 procedure 都不发：这一条落的是会话那一面的一手
    expect(calls).toEqual([]);
    // 替身照宿主的翻转办（false → true）：上屏那一句读的是动作之后那一刻的行
    expect(session.pinned).toBe(true);
  });

  it("已经置顶时无参：翻成未置顶，报「已取消置顶」", async () => {
    const { host, notices } = createHost({ session: { pinned: true } });

    await runCommand("pin", "/pin", host);

    expect(texts(notices)).toBe(t("cmd.pin.undone", { name: "第一段" }));
  });

  it("写了 on / off 就把那一格照发（不是「一律翻转」）", async () => {
    const { host, session } = createHost();

    await runCommand("pin", "/pin on", host);
    await runCommand("pin", "/pin off", host);

    // `on` 与 `off` 各发一次自己的值：`undefined` 才是翻转
    expect(session.pin).toHaveBeenNthCalledWith(1, true);
    expect(session.pin).toHaveBeenNthCalledWith(2, false);
  });

  it("参数非法：一个动作都不调，报出可选值", async () => {
    const { host, session, calls, notices } = createHost();

    await runCommand("pin", "/pin maybe", host);

    expect(session.pin).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(notices.at(-1)).toEqual({
      text: t("cmd.pin.unknown", { value: "maybe" }),
      tone: "error",
    });
  });

  it("宿主拒绝：走 runCommand 的兜底出口，不炸进程", async () => {
    const { host, session, notices } = createHost();
    session.pin = vi.fn(async () => {
      throw new Error("connection lost");
    });

    await runCommand("pin", "/pin on", host);

    expect(notices.at(-1)).toEqual({
      text: t("cmd.failed", { name: "pin", error: "connection lost" }),
      tone: "error",
    });
  });
});

/**
 * `/low`：把正文按**低优先级**投出去（`SendOptions.priority`：等手上这一轮跑完再取）。
 *
 * 只钉三件事：正文就是 `/low` 后面那串、档位那一格是 `"low"`；空正文一条请求都不发（也不退回普通
 * 发送）；发送失败原话上屏（走 `runCommand` 那道兜底，不吞）。
 */
describe("/low：正文按低优先级投出", () => {
  it('`/low 内容`：`session.send` 收到（正文，`{ priority: "low" }`），宿主一条过程都不发', async () => {
    const { host, session, calls } = createHost();

    await runCommand("low", "/low 等一下再看这个", host);

    // 正文就是后面那串；档位那一格只给 `priority`（不另带 source / idempotencyKey 那些）
    expect(session.send).toHaveBeenCalledTimes(1);
    expect(session.send).toHaveBeenCalledWith("等一下再看这个", { priority: "low" });
    // 回执 / 镜像 / baseline 都在 `session.send` 那一层：命令层不再多发一条过程
    expect(calls).toEqual([]);
  });

  it("正文里的空白按同一个尺子拼回来（与 `/rename` 一样：`args` 按空白切过再拼）", async () => {
    const { host, session } = createHost();

    await runCommand("low", "/low   先看一眼   再说  ", host);

    expect(session.send).toHaveBeenCalledWith("先看一眼 再说", { priority: "low" });
  });

  it("空正文（`/low`）／只有空白：只说一句提示，一条请求都不发（不退回普通发送）", async () => {
    for (const raw of ["/low", "/low   "]) {
      const { host, session, notices, calls } = createHost();

      await runCommand("low", raw, host);

      expect(session.send, `${raw} 不该投出任何东西`).not.toHaveBeenCalled();
      expect(calls).toEqual([]);
      expect(texts(notices)).toBe(t("cmd.low.empty"));
    }
  });

  it("发送抛错：原话上屏（走 runCommand 那道兜底），不吞", async () => {
    const { host, session, notices } = createHost();
    session.send = vi.fn(async () => {
      throw new Error("connection lost");
    });

    await runCommand("low", "/low 等一下再看这个", host);

    expect(notices.at(-1)).toEqual({
      text: t("cmd.failed", { name: "low", error: "connection lost" }),
      tone: "error",
    });
  });
});

/**
 * 思考档位那几趟读：档位表在配置的模型行上（`reasoningLevels`），「这一段选中的是哪一档」在会话行
 * 上。定义那一侧的判据在 `reasoning-effort.ts` 的 `agentThinkingOf` 一处，会话那一侧把行上那一格
 * 摆成定义那一格的形状交给它（见 `handlers.ts` 的 `sessionThinkingOf`）。
 */
function effortRoutes(definition: AgentDefinition) {
  const config = configDoc({
    models: [
      modelDoc("m1", "模型一", { reasoningLevels: ["low", "high"] }),
      modelDoc("m2", "模型二"),
    ],
  });
  return {
    "config.get": () => ({ config }),
    "config.agents.get": () => ({ definition }),
    "config.agents.update": () => ({ definition }),
  };
}

describe("/model：三档作用级别各写各的那一层", () => {
  it("默认（会话级）：写会话行，不改定义也不改全局兜底", async () => {
    const { host, session, calls, notices } = createHost();

    await runCommand("model", "/model m2", host);

    // 两件事今天是一条过程，只给模型那一格（档位那一格不动）
    expect(session.setModel).toHaveBeenCalledWith({ modelId: "m2" });
    // 读那四条各一次（三份清单各一条 + 偏好那条），没有另外改 AgentDefinition 或全局兜底
    expect(methods(calls).sort()).toEqual([
      "models.endpoints.list",
      "models.image.list",
      "models.text.list",
      "settings.get",
    ]);
    expect(notices.at(-1)).toEqual({
      text: t("cmd.model.done", {
        scope: t("cmd.model.scope.session"),
        name: "模型二",
        id: "m2",
      }),
      tone: "info",
    });
  });

  /**
   * 写定义那一趟**不**再重读这一段：今天 `ChatSession.reload` 是 `workspace.reload`（项目那一档的
   * 事），而「改了定义之后那几段活会话怎么办」归宿主 —— `config.agents.update` 自己把用着这条定义
   * 的会话重装一遍。
   */
  it("--agent / -a：写助手定义，客户端不再自己刷这一段", async () => {
    const { host, session, calls } = createHost();

    await runCommand("model", "/model -a m2", host);

    expect(calls.filter((call) => call.method === "config.agents.update")).toEqual([
      {
        method: "config.agents.update",
        verb: "mutate",
        params: { agentId: "default", change: { modelId: "m2" } },
      },
    ]);
    expect(session.setModel).not.toHaveBeenCalled();
    expect(session.reload).not.toHaveBeenCalled();
  });

  it("--global / -g：仅生成全局兜底（`defaultModel`），同样不刷这一段", async () => {
    const { host, session, calls } = createHost();

    await runCommand("model", "/model -g m2", host);

    expect(calls.filter((call) => call.method === "settings.set")).toEqual([
      {
        method: "settings.set",
        verb: "mutate",
        params: { key: "defaultModel", value: "m2" },
      },
    ]);
    expect(session.setModel).not.toHaveBeenCalled();
    expect(session.reload).not.toHaveBeenCalled();
  });

  it("未知模型：一档都不写，只报错并列出可选项", async () => {
    const { host, session, calls, notices } = createHost();

    await runCommand("model", "/model nope", host);

    expect(session.setModel).not.toHaveBeenCalled();
    expect(methods(calls).sort()).toEqual([
      "models.endpoints.list",
      "models.image.list",
      "models.text.list",
      "settings.get",
    ]);
    expect(notices.at(-1)).toEqual({
      text: t("cmd.model.unknown", { id: "nope", options: "m1 / m2" }),
      tone: "error",
    });
  });

  it("已经是这一档的模型：不写，说清模型其实来自哪一档", async () => {
    const { host, session, calls, notices } = createHost();

    await runCommand("model", "/model m1", host);

    expect(session.setModel).not.toHaveBeenCalled();
    // 行上那一格与定义上那一格是同一个 → 这一段用的是助手定义那一档
    expect(notices.at(-1)).toEqual({
      text: t("cmd.model.already", { scope: t("cmd.model.scope.agent"), id: "m1" }),
      tone: "info",
    });
    expect(calls.some((call) => call.verb === "mutate")).toBe(false);
  });

  it("选择器两级：先选供应商（带模型数），再选那一家底下的模型", async () => {
    const { host } = createHost();
    const seen = capturePicks(host, ["ep-main", "m2"]);

    await runCommand("model", "/model", host);

    expect(seen).toHaveLength(2);
    expect(seen[0]!.values).toEqual(["ep-main"]);
    expect(seen[0]!.hints).toEqual([t("cmd.model.endpointHint", { count: 2 })]);
    expect(seen[1]!.values).toEqual(["m1", "m2"]);
    // 当前那一台挂着「现在」这一句
    expect(seen[1]!.labels[0]).toBe(`模型一${t("common.current")}`);
  });

  it("供应商那一级取消：整体取消，一个字节都不写", async () => {
    const { host, session, notices } = createHost();
    capturePicks(host, [null]);

    await runCommand("model", "/model", host);

    expect(session.setModel).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({ text: t("cmd.model.cancelled"), tone: "info" });
  });

  it("端点顺序跟配置走，只列有模型的那几家", async () => {
    const { host } = createHost({
      routes: {
        "config.get": () => ({
          config: configDoc({
            endpoints: [
              endpointDoc({ id: "ep-empty", name: "空端点" }),
              endpointDoc({ id: "ep-main", name: "主端点" }),
            ],
          }),
        }),
      },
    });
    const seen = capturePicks(host, [null]);

    await runCommand("model", "/model", host);

    expect(seen[0]!.values).toEqual(["ep-main"]);
  });

  it("配置里没有模型：报错并指路 /config", async () => {
    const { host, notices } = createHost({
      routes: { "config.get": () => ({ config: configDoc({ models: [] }) }) },
    });

    await runCommand("model", "/model", host);

    expect(notices.at(-1)).toEqual({ text: t("cmd.model.noModels"), tone: "error" });
  });

  it("这一段在忙：整条 `/model` 不可用，一个字节都不写、也不弹选择器", async () => {
    const { host, session, calls, notices } = createHost({ session: { state: "working" } });

    await runCommand("model", "/model m2", host);

    expect(calls).toEqual([]);
    expect(session.setModel).not.toHaveBeenCalled();
    expect(texts(notices)).toBe(t("cmd.needsIdle", { name: "/model" }));
  });

  it("闲下来之后同一条 `/model` 照旧能用（门只看忙闲那一格）", async () => {
    const { host, session } = createHost({ session: { state: "idle" } });

    await runCommand("model", "/model m2", host);

    expect(session.setModel).toHaveBeenCalledWith({ modelId: "m2" });
  });
});

describe("/model：供应商没配密钥时先配，配不成就不切", () => {
  const noKeyRoutes = {
    "config.get": () => ({
      config: configDoc({
        endpoints: [endpointDoc({ apiKey: "" })],
      }),
    }),
  };

  it("用户放弃配密钥：一个字节都不写，并说清是没钥匙", async () => {
    const { host, session, notices } = createHost({ routes: noKeyRoutes });
    host.ensureKey = vi.fn(async () => false);

    await runCommand("model", "/model m2", host);

    expect(host.ensureKey).toHaveBeenCalledWith("ep-main");
    expect(session.setModel).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({
      text: t("cmd.model.keyCancelled", { model: "模型二", endpoint: "主端点" }),
      tone: "error",
    });
  });

  it("配好了钥匙：照常切（密钥那一步不吞掉原本的动作）", async () => {
    const { host, session } = createHost({ routes: noKeyRoutes });
    host.ensureKey = vi.fn(async () => true);

    await runCommand("model", "/model m2", host);

    expect(session.setModel).toHaveBeenCalledWith({ modelId: "m2" });
  });

  it("密钥本来就配好了：不问那一屏，直接切", async () => {
    const { host, session } = createHost();

    await runCommand("model", "/model m2", host);

    expect(host.ensureKey).not.toHaveBeenCalled();
    expect(session.setModel).toHaveBeenCalledWith({ modelId: "m2" });
  });
});

describe("/think：会话行与助手定义两个作用级别", () => {
  it("默认写会话行（那一条过程只带档位那一格）", async () => {
    const { host, session, calls } = createHost({ routes: effortRoutes(agentDoc()) });

    await runCommand("think", "/think high", host);

    expect(session.setModel).toHaveBeenCalledWith({ thinkingLevel: "high" });
    expect(calls.some((call) => call.method === "config.agents.update")).toBe(false);
  });

  it("`/think default`：会话行写 null（回到助手定义上那份）", async () => {
    const { host, session } = createHost({
      session: { thinkingLevel: "low" },
      routes: effortRoutes(agentDoc()),
    });

    await runCommand("think", "/think default", host);

    // `null` 在 `session.setModel` 那一路有明确的意思（跟随定义上那个档位），所以它必须照发
    expect(session.setModel).toHaveBeenCalledWith({ thinkingLevel: null });
  });

  it("-a / --agent：写助手定义，客户端不再自己刷这一段", async () => {
    const { host, session, calls } = createHost({ routes: effortRoutes(agentDoc()) });

    await runCommand("think", "/think -a high", host);

    expect(calls.filter((call) => call.method === "config.agents.update")).toEqual([
      {
        method: "config.agents.update",
        verb: "mutate",
        params: { agentId: "default", change: { modelParams: { reasoningLevel: "high" } } },
      },
    ]);
    expect(session.setModel).not.toHaveBeenCalled();
    expect(session.reload).not.toHaveBeenCalled();
  });

  it("未知档位：一档都不写，可选档位来自模型行上的 levels", async () => {
    const { host, session, notices } = createHost({ routes: effortRoutes(agentDoc()) });

    await runCommand("think", "/think turbo", host);

    expect(session.setModel).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({
      text: t("cmd.think.unknown", { level: "turbo", options: "low / high" }),
      tone: "error",
    });
  });

  it("这个模型的档位不可调（levels 为空）：直接说不可调，不弹选择器", async () => {
    const { host, notices } = createHost({
      session: { modelId: "m2" },
      routes: effortRoutes(agentDoc({ modelId: "m2" })),
    });
    const seen = capturePick(host, null);

    await runCommand("think", "/think", host);

    expect(seen.title).toBe("");
    expect(notices.at(-1)).toEqual({
      text: t("cmd.think.notAdjustable", { id: "m2" }),
      tone: "error",
    });
  });

  it("已经是这一档：判「未变化」，不写", async () => {
    const { host, session, notices } = createHost({
      session: { thinkingLevel: "high" },
      routes: effortRoutes(agentDoc()),
    });

    await runCommand("think", "/think high", host);

    expect(session.setModel).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({ text: t("cmd.think.unchanged"), tone: "info" });
  });

  it("选择器把「跟随默认」标在会话级那一条上，助手定义级不出现它", async () => {
    const { host } = createHost({ routes: effortRoutes(agentDoc()) });
    const sessionScope = capturePicks(host, [null]);

    await runCommand("think", "/think", host);

    expect(sessionScope[0]!.values).toEqual(["default", "low", "high"]);

    const { host: hostAgent } = createHost({ routes: effortRoutes(agentDoc()) });
    const agentScope = capturePicks(hostAgent, [null]);

    await runCommand("think", "/think -a", hostAgent);

    expect(agentScope[0]!.values).toEqual(["__clear__", "low", "high"]);
  });

  it("标题印出作用级别：会话级是「这一段」、助手定义级是「这个助手定义」", async () => {
    for (const [raw, key] of [
      ["/think", "cmd.think.titleSession"],
      ["/think -a", "cmd.think.titleAgent"],
    ] as const) {
      const { host } = createHost({ routes: effortRoutes(agentDoc()) });
      const seen = capturePicks(host, [null]);

      await runCommand("think", raw, host);

      // 档位现状那一句在标题里（`thinkingView` 交出来的那一个词）
      expect(seen[0]!.title).toBe(t(key, { level: t("effort.default") }));
    }
  });

  it("-a 的选择器里有一项「清掉助手定义上的思考参数」", async () => {
    const { host } = createHost({ routes: effortRoutes(agentDoc()) });
    const seen = capturePicks(host, [null]);

    await runCommand("think", "/think -a", host);

    expect(seen[0]!.labels[0]).toContain(t("cmd.think.followDefault"));
    expect(seen[0]!.hints[0]).toBe(t("cmd.think.clearHintAgent"));
  });

  it("-a 选中「清掉」：写 `modelParams` 的空表", async () => {
    const { host, calls } = createHost({
      routes: effortRoutes(agentDoc({ modelParams: { reasoningLevel: "high" } })),
    });
    capturePicks(host, ["__clear__"]);

    await runCommand("think", "/think -a", host);

    expect(calls.filter((call) => call.method === "config.agents.update")).toEqual([
      {
        method: "config.agents.update",
        verb: "mutate",
        params: { agentId: "default", change: { modelParams: {} } },
      },
    ]);
  });

  it("-a 的「清掉」在手写参数上也算真改动（参数还在，只是凑不成一档）", async () => {
    const { host, calls } = createHost({
      routes: effortRoutes(agentDoc({ modelParams: { reasoningLevel: "low", temperature: 0.3 } })),
    });
    capturePicks(host, ["__clear__"]);

    await runCommand("think", "/think -a", host);

    expect(calls.some((call) => call.method === "config.agents.update")).toBe(true);
  });

  it("这一段在忙：整条 `/think` 不可用，不弹选择器、不写会话行", async () => {
    const { host, session, calls, notices } = createHost({
      session: { state: "working" },
      routes: effortRoutes(agentDoc()),
    });

    await runCommand("think", "/think high", host);

    expect(calls).toEqual([]);
    expect(session.setModel).not.toHaveBeenCalled();
    expect(texts(notices)).toBe(t("cmd.needsIdle", { name: "/think" }));
  });

  it("闲下来之后照旧能用：写会话行", async () => {
    const { host, session } = createHost({
      session: { state: "idle" },
      routes: effortRoutes(agentDoc()),
    });

    await runCommand("think", "/think high", host);

    expect(session.setModel).toHaveBeenCalledWith({ thinkingLevel: "high" });
  });
});

describe("/agent：选「以后的会话用哪个助手定义」（写默认助手定义）", () => {
  it("选中之后仅生成 defaultAgent 这一个字段", async () => {
    const { host, calls } = createHost({
      routes: {
        "config.agents.list": () => [
          agentDoc({ id: "default", name: "默认 Agent" }),
          agentDoc({ id: "writer", name: "写作 Agent" }),
        ],
      },
    });
    capturePick(host, "writer");

    await runCommand("agent", "/agent", host);

    expect(calls.filter((call) => call.method === "settings.set")).toEqual([
      { method: "settings.set", verb: "mutate", params: { key: "defaultAgent", value: "writer" } },
    ]);
  });

  it("当前会话已使用该助手：补一句「已在该助手」，不重挂载", async () => {
    const { host, notices } = createHost();

    await runCommand("agent", "/agent default", host);

    expect(notices.at(-1)?.text).toContain(t("cmd.agent.alreadyOn", { summary: "" }).trim());
  });

  it("没有主助手定义：报错并指路 /config", async () => {
    const { host, notices } = createHost({
      routes: { "config.agents.list": () => [] },
    });

    await runCommand("agent", "/agent", host);

    expect(notices.at(-1)).toEqual({ text: t("cmd.agent.noAgents"), tone: "error" });
  });
});

describe("/mcp：入口作用域看 mcp.list 的 scope", () => {
  it("项目层有条目时默认进项目层（workspace）", async () => {
    const { host, calls } = createHost();

    await runCommand("mcp", "/mcp", host);

    expect(calls).toEqual([
      { method: "config.mcp.list", verb: "query", params: { workspaceId: "ws-1" } },
    ]);
    expect(host.openWizard).toHaveBeenCalledWith({ kind: "mcp", scope: "workspace" });
  });

  it("项目层为空时默认进用户层（user）", async () => {
    const { host } = createHost({
      routes: {
        "config.mcp.list": () => ({
          servers: [mcpEntry("user", { id: "pty", transport: "stdio", command: "npx" })],
        }),
      },
    });

    await runCommand("mcp", "/mcp", host);

    expect(host.openWizard).toHaveBeenCalledWith({ kind: "mcp", scope: "user" });
  });

  it("显式作用域不做发现（直接进那一屏）", async () => {
    const { host, calls } = createHost();

    await runCommand("mcp", "/mcp user", host);

    expect(calls).toEqual([]);
    expect(host.openWizard).toHaveBeenCalledWith({ kind: "mcp", scope: "user" });
  });

  it("旧词 global：与 `/mcp user` 走同一条路（先是全局/用户级）", async () => {
    const { host } = createHost();

    await runCommand("mcp", "/mcp global", host);

    expect(host.openWizard).toHaveBeenCalledWith({ kind: "mcp", scope: "user" });
  });

  it("旧词 project：与 `/mcp workspace` 走同一条路（先是项目级）", async () => {
    const { host } = createHost();

    await runCommand("mcp", "/mcp project", host);

    expect(host.openWizard).toHaveBeenCalledWith({ kind: "mcp", scope: "workspace" });
  });

  it("作用域写错：报错并列出可选值", async () => {
    const { host, notices } = createHost();

    await runCommand("mcp", "/mcp nope", host);

    expect(host.openWizard).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({
      text: t("cmd.mcp.unknownScope", { scope: "nope" }),
      tone: "error",
    });
  });

  /**
   * 这条过程调不到的时候：宿主没装 `mcp` 那一颗（`procedure-missing`），或者这一版不认得那张表。
   *
   * 断的是「**宿主那一句话上了屏、向导一个都没弹**」这一件事 —— 不是失败的类型名。走表之后那一次失败
   * 是 `ClientError`（有分类、有码、有宿主给的成品句子），`runCommand` 把它原句折进「命令失败」那一句。
   *
   * 入口该不该先露出来是菜单的事（`HostHandles.modules` 那一份快照）：没装那一颗时用户不该先看见
   * `/mcp`、按下去才撞上这一句。那一格不在命令层（命令层没有快照），记在这一包的答复里。
   */
  it("宿主没有这一条过程（没装 mcp 那一颗）：那句话说上屏，向导不弹", async () => {
    const { host, notices } = createHost({
      routes: {
        "config.mcp.list": () => {
          throw new ClientError(
            "not-found",
            "procedure-missing",
            "这台宿主上没有「config.mcp.list」这一条过程：宿主那一侧没装 mcp 那一颗插件",
          );
        },
      },
    });

    await runCommand("mcp", "/mcp", host);

    expect(host.openWizard).not.toHaveBeenCalled();
    expect(notices).toEqual([
      {
        text: t("cmd.failed", {
          name: "mcp",
          error: "这台宿主上没有「config.mcp.list」这一条过程：宿主那一侧没装 mcp 那一颗插件",
        }),
        tone: "error",
      },
    ]);
  });
});

describe("/lang：语言是用户的属性，不是连接的属性", () => {
  afterEach(() => {
    // 这一组会把界面语言真切到对面去：切完还原（`/lang` 走的是 `setLocale`）
    setLocale(DEFAULT_LOCALE);
    vi.restoreAllMocks();
  });

  it("/lang en：只打一次 settings.set，本机偏好取回执里那一格", async () => {
    const { host, calls } = createHost();

    await runCommand("lang", "/lang en", host);

    expect(calls).toEqual([
      { method: "settings.set", verb: "mutate", params: { key: "language", value: "en" } },
    ]);
    expect(host.refreshLocale).toHaveBeenCalledTimes(1);
  });

  it("/lang zh：同一个写口，本机偏好回到中文", async () => {
    const { host, calls } = createHost();

    await runCommand("lang", "/lang zh", host);

    expect(calls).toEqual([
      { method: "settings.set", verb: "mutate", params: { key: "language", value: "zh" } },
    ]);
  });

  it("无参时切到当前这一门的对面", async () => {
    const { host, calls } = createHost();

    await runCommand("lang", "/lang", host);

    expect(calls).toEqual([
      { method: "settings.set", verb: "mutate", params: { key: "language", value: "en" } },
    ]);
  });

  it("回执里那一格是本版认不出的语言：不拿打算写的那个值顶上", async () => {
    const { host, notices } = createHost({
      routes: { "settings.set": () => ({ settings: settingRows({ language: "fr" }) }) },
    });

    await runCommand("lang", "/lang en", host);

    expect(host.refreshLocale).not.toHaveBeenCalled();
    expect(notices).toEqual([]);
  });

  it("候选集外的语言当场拒绝，一个宿主往返都不发", async () => {
    const { host, calls, notices } = createHost();

    await runCommand("lang", "/lang fr", host);

    expect(calls).toEqual([]);
    expect(notices.at(-1)).toEqual({
      text: t("cmd.lang.unknown", { lang: "fr" }),
      tone: "error",
    });
  });

  it("宿主拒绝时把那句话如实上屏，本机偏好不动", async () => {
    const { host, notices } = createHost({
      routes: {
        "settings.set": () => {
          throw new Error("settings.json 写不进去");
        },
      },
    });

    await runCommand("lang", "/lang en", host);

    expect(notices.at(-1)).toEqual({
      text: t("cmd.failed", { name: "lang", error: "settings.json 写不进去" }),
      tone: "error",
    });
    expect(host.refreshLocale).not.toHaveBeenCalled();
  });
});

describe("/handoff 与 /migrate：同一条过程，两种后续，不写 mode 就先问一句", () => {
  it("/handoff 不写 mode：先弹本地选择器问一句，选 `self` 后显式发 mode，回执「开始了」", async () => {
    const { host, session, notices } = createHost();
    const seen = capturePick(host, "self");

    await runCommand("handoff", "/handoff", host);

    expect(seen.title).toBe(t("cmd.handoff.modeTitle"));
    expect(seen.labels).toEqual([t("cmd.handoff.modeSelf"), t("cmd.handoff.modeSummary")]);
    expect(seen.values).toEqual(["self", "summary"]);
    expect(session.handoffStart).toHaveBeenCalledWith({ kind: "document", mode: "self" });
    expect(notices.at(-1)).toEqual({ text: t("cmd.handoff.started"), tone: "info" });
    expect(host.exit).not.toHaveBeenCalled();
  });

  it("/handoff 不写 mode：选 `summary` 时发的是独立交接，且不再套第二次问", async () => {
    const { host, session } = createHost();
    const picks = capturePicks(host, ["summary"]);

    await runCommand("handoff", "/handoff", host);

    expect(picks).toHaveLength(1);
    expect(session.handoffStart).toHaveBeenCalledWith({ kind: "document", mode: "summary" });
  });

  it("/handoff 不写 mode：选择器按 Esc 就等于取消 —— 一次交接都不调", async () => {
    const { host, session, notices } = createHost();
    capturePick(host, null);

    await runCommand("handoff", "/handoff", host);

    expect(session.handoffStart).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({ text: t("cmd.handoff.cancelled"), tone: "info" });
  });

  it("/handoff 选好执行者（`self` / `summary`）：显式发 mode，不问选择器，回执「开始了」", async () => {
    const { host, session, notices } = createHost();

    await runCommand("handoff", "/handoff summary", host);

    expect(host.pick).not.toHaveBeenCalled();
    expect(session.handoffStart).toHaveBeenCalledWith({ kind: "document", mode: "summary" });
    expect(notices.at(-1)).toEqual({ text: t("cmd.handoff.started"), tone: "info" });
  });

  it("/migrate 走同一条过程，但发的是换手那一档（显式给的 mode 照发）", async () => {
    const { host, session, notices } = createHost();

    await runCommand("migrate", "/migrate self", host);

    expect(host.pick).not.toHaveBeenCalled();
    expect(session.handoffStart).toHaveBeenCalledWith({ kind: "swap", mode: "self" });
    expect(notices.at(-1)).toEqual({ text: t("cmd.migrate.started"), tone: "info" });
  });

  it("/migrate 不写 mode 时也先问一句：选完发的是 `swap` + 选的那一档", async () => {
    const { host, session } = createHost();
    capturePick(host, "summary");

    await runCommand("migrate", "/migrate", host);

    expect(session.handoffStart).toHaveBeenCalledWith({ kind: "swap", mode: "summary" });
  });

  it("/migrate 不写 mode 时按 Esc：一次交接都不调", async () => {
    const { host, session, notices } = createHost();
    capturePick(host, null);

    await runCommand("migrate", "/migrate", host);

    expect(session.handoffStart).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({ text: t("cmd.handoff.cancelled"), tone: "info" });
  });

  it("真失败：报失败原因，且不重置显示起点", async () => {
    const { host, session, notices } = createHost();
    session.handoffStart = vi.fn(async () => {
      throw new Error("没有活物，交接开不了");
    });

    await runCommand("handoff", "/handoff summary", host);

    expect(notices.at(-1)).toEqual({
      text: t("cmd.failed", { name: "handoff", error: "没有活物，交接开不了" }),
      tone: "error",
    });
    expect(host.exit).not.toHaveBeenCalled();
  });

  it("真失败：报失败原因，且不重置显示起点", async () => {
    const { host, session, notices } = createHost();
    session.handoffStart = vi.fn(async () => {
      throw new Error("没有活物，交接开不了");
    });

    await runCommand("handoff", "/handoff summary", host);

    expect(notices.at(-1)).toEqual({
      text: t("cmd.failed", { name: "handoff", error: "没有活物，交接开不了" }),
      tone: "error",
    });
    expect(host.exit).not.toHaveBeenCalled();
  });

  it("执行者参数非法：完全不调交接", async () => {
    const { host, session, notices } = createHost();

    await runCommand("handoff", "/handoff other", host);

    expect(session.handoffStart).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({
      text: t("cmd.handoff.unknownMode", { who: "other" }),
      tone: "error",
    });
  });

  it("没有可交接的内容：一次交接都不调", async () => {
    const { host, session, notices } = createHost({
      session: {
        messages: [{ id: "a-1", createdAt: 1, role: AgentNS.Role.Assistant, content: "答一" }],
      },
    });

    await runCommand("handoff", "/handoff", host);

    expect(session.handoffStart).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({ text: t("cmd.handoff.empty"), tone: "error" });
  });
});

describe("/help：说明就是命令表里的本地词条", () => {
  it("一次宿主调用都不发，逐条印本地说明", async () => {
    const { host, notices, calls } = createHost();

    await runCommand("help", "/help", host);

    expect(calls).toEqual([]);
    const text = texts(notices);
    expect(text).toContain(t("cmd.help.title"));
    expect(text).toContain(t("cmd.new.desc"));
    // 别名也印出来（`/back /revert` 是一行）
    expect(text).toContain(t("cmd.new.desc"));
    expect(text).toMatch(/\/back \/revert/);
  });

  /**
   * `/help` 与斜杠菜单是同一份：两处各筛一次，就会有一处把宿主没装的那几条印出来。
   * 快照那一格的来源是 `HostHandles.modules`（拼 `ChatCommandHost` 那一处递进来）。
   */
  it("按宿主的模块快照印：没装 handoff 那一颗时不印 /handoff，/mcp 照样在", async () => {
    const { host, notices } = createHost({ modules: ["mcp"] });

    await runCommand("help", "/help", host);

    const text = texts(notices);
    expect(text).toMatch(/\/mcp/);
    expect(text).not.toMatch(/\/handoff/);
    expect(text).not.toMatch(/\/migrate/);
    // 客户端自己的那几条一条都不少（`/help` 自己也在里面）
    expect(text).toMatch(/\/help/);
    expect(text).toMatch(/\/new/);
  });
});

describe("/version：客户端内联的那一版 + 宿主那一份读数", () => {
  /**
   * 宿主那三格（host / sdk / core）由 `host-status.ts` 的 `readHostStatus` 读（与 `--server-status`
   * 同一份读数）：这一份数据根上没有宿主，所以那一支走的是「问不到」—— 三格写「未知」，命令不失败。
   */
  it("问不到宿主：那三格写「未知」，命令不失败", async () => {
    const { host, notices } = createHost();

    await runCommand("version", "/version", host);

    expect(notices).toHaveLength(1);
    expect(notices[0]!.tone).toBe("info");
    expect(notices[0]!.text).toBe(
      t("cmd.version.line", {
        cli: CLI_VERSION,
        host: t("cmd.version.hostUnknown"),
        sdk: t("cmd.version.hostUnknown"),
        core: t("cmd.version.hostUnknown"),
      }),
    );
  });
});

describe("/reload：让宿主重新读这个项目，再把回执说给人听", () => {
  /**
   * 回执与旧版那三个数（`total` / `refreshed` / `failed`）不是同一份：今天一条只对一个项目，答的是
   * 「这一趟实际看见什么」。上屏的是两句成品话：有没有东西被重装（`live`）与核心自己那两份读成了
   * 没有（`errors`）；模块自己那几份不在回执里（它自己的事归它自己说）。
   */
  it("刷新成了：一句成品话，没有别的行", async () => {
    const { host, session, notices } = createHost();

    await runCommand("reload", "/reload", host);

    expect(session.reload).toHaveBeenCalledTimes(1);
    expect(texts(notices)).toBe(t("cmd.reload.done"));
  });

  it("这个项目此刻没有活物：说清下次用到时按新配置装配，不让人对着一个空回执猜", async () => {
    const { host, session, notices } = createHost();
    session.reload = vi.fn(async () => reloadReport({ live: false }));

    await runCommand("reload", "/reload", host);

    expect(texts(notices)).toBe(t("cmd.reload.idle"));
  });

  it("别的项目这一趟没刷：有活物的那几个点名出来（仍按旧配置跑），没活物的不提", async () => {
    const { host, session, notices } = createHost();
    session.reload = vi.fn(async () =>
      reloadReport({
        notRefreshed: [
          { workspaceId: "ws-2", cwd: "/tmp/two", live: true },
          { workspaceId: "ws-3", cwd: "/tmp/three", live: false },
        ],
      }),
    );

    await runCommand("reload", "/reload", host);

    const text = texts(notices);
    expect(text).toContain(t("cmd.reload.done"));
    expect(text).toContain(t("cmd.reload.stale", { cwds: "/tmp/two" }));
    expect(text).not.toContain("/tmp/three");
  });

  it("盘上那一份没读成：说清没读成的那几份与原因", async () => {
    const { host, session, notices } = createHost();
    const reason = "config.json 解不开：Unexpected token";
    session.reload = vi.fn(async () =>
      reloadReport({
        reread: { config: false, definitions: true },
        errors: [{ stage: "config" as const, reason }],
      }),
    );

    await runCommand("reload", "/reload", host);

    // 两句：这一趟刷了（`done`）与没读成的那一份为什么 —— 一份读不动不是整条失败，所以不上 error 色
    const text = texts(notices);
    expect(text).toContain(t("cmd.reload.done"));
    expect(text).toContain(t("cmd.reload.errors", { reasons: reason }));
    // 没读成的那两份一起，只出那一行、一条原因也不丢
    expect(text.split("\n")).toHaveLength(2);
  });

  it("两份都没读成：两条原因各说各的，不折成一句", async () => {
    const { host, session, notices } = createHost();
    const reasons = ["config.json 解不开：Unexpected token", "agents 目录读不了：EACCES"];
    session.reload = vi.fn(async () =>
      reloadReport({
        reread: { config: false, definitions: false },
        errors: [
          { stage: "config" as const, reason: reasons[0]! },
          { stage: "definitions" as const, reason: reasons[1]! },
        ],
      }),
    );

    await runCommand("reload", "/reload", host);

    expect(texts(notices)).toContain(t("cmd.reload.errors", { reasons: reasons.join("；") }));
  });

  it("刷新本身失败（宿主拒了这条调用）：报失败，不说刷成了", async () => {
    const { host, session, notices } = createHost();
    session.reload = vi.fn(async () => {
      throw new Error("project not found");
    });

    await runCommand("reload", "/reload", host);

    expect(notices.at(-1)).toEqual({
      text: t("cmd.failed", { name: "reload", error: "project not found" }),
      tone: "error",
    });
  });
});

describe("宿主拒绝：一条通知，不是一条未处理的 rejection", () => {
  it("/load 取不到会话列表 → 通知里说清是哪条命令 + 宿主原话", async () => {
    const { host, notices } = createHost({
      routes: {
        "session.list": () => {
          throw new Error("connection lost");
        },
      },
    });

    await runCommand("load", "/load", host);

    expect(notices.at(-1)).toEqual({
      text: t("cmd.failed", { name: "load", error: "connection lost" }),
      tone: "error",
    });
  });

  it("/new 的宿主动作失败 → 同样走通知，不炸进程", async () => {
    const { host, notices } = createHost();
    host.newSession = vi.fn(async () => {
      throw new Error("workspace missing");
    });

    await runCommand("new", "/new", host);

    expect(notices.at(-1)).toEqual({
      text: t("cmd.failed", { name: "new", error: "workspace missing" }),
      tone: "error",
    });
    // 没开成就没有「换屏」这回事
    expect(host.exit).not.toHaveBeenCalled();
  });

  describe("/error：把上过屏的那次失败摊开", () => {
    const hostFrame = (message: string, data: Record<string, unknown>): Error =>
      Object.assign(new Error(message), { data: { code: "INTERNAL_SERVER_ERROR", ...data } });

    beforeEach(() => forgetFailures());

    it("刚失败过 → 展开里说得出哪一步、原文与分类", async () => {
      const { host } = createHost();
      const shown: Array<{ title: string; lines: string[] }> = [];
      host.showDetail = async (title, lines) => {
        shown.push({ title, lines: [...lines] });
      };

      failureText(
        hostFrame("宿主返回的数据不符合契约，这是宿主自己的问题：0.nameSource: Invalid option", {
          hostCode: "output_invalid",
          path: "session.list",
          original: '0.nameSource: Invalid option: expected one of "openai"',
          errorName: "ZodError",
          issues: ["0.nameSource: Invalid option"],
        }),
      );
      await runCommand("error", "/error", host);

      expect(shown).toHaveLength(1);
      expect(shown[0]!.title).toBe(
        t("cmd.error.title", { index: 1, total: recentFailures().length }),
      );
      const text = shown[0]!.lines.join("\n");
      expect(text).toContain("session.list");
      expect(text).toContain("output_invalid");
      expect(text).toContain("ZodError");
      expect(text).toContain('0.nameSource: Invalid option: expected one of "openai"');
    });

    it("还没失败过 → 说一句没有，不弹一块空白", async () => {
      const { host, notices } = createHost();

      await runCommand("error", "/error", host);

      expect(texts(notices)).toContain(t("cmd.error.none"));
      expect(host.showDetail).not.toHaveBeenCalled();
    });

    it("序号越界 → 说清手里只有几条", async () => {
      const { host, notices } = createHost();
      failureText(new Error("第一次"));

      await runCommand("error", "/error 3", host);

      expect(texts(notices)).toContain(t("cmd.error.range", { n: 1 }));
      expect(host.showDetail).not.toHaveBeenCalled();
    });
  });

  it("未知命令指向帮助", async () => {
    const { host, notices } = createHost();

    await runCommand("nope", "/nope", host);

    expect(notices.at(-1)).toEqual({
      text: t("cmd.unknown", { cmd: "/nope" }),
      tone: "error",
    });
  });
});

describe("/ws：列 / 选 / 新建", () => {
  beforeEach(() => {
    // 记忆是落盘的：每条用例从「本机没记过」开始
    rmSync(pathsFor(zen.dir).cliDir, { recursive: true, force: true });
  });

  it("无参：列出宿主的工作区（目录来自宿主），选中就交给上层（本机记忆 + 下一段会话的项目）", async () => {
    const { host, calls, notices } = createHost();
    const seen = capturePick(host, "ws-1");

    await runCommand("ws", "/ws", host);

    expect(calls).toEqual([{ method: "workspace.list", verb: "query", params: {} }]);
    expect(seen.values).toEqual(["ws-1"]);
    expect(seen.hints).toEqual(["/tmp/one"]);
    expect(host.enterWorkspace).toHaveBeenCalledWith("ws-1");
    expect(texts(notices)).toContain(t("cmd.ws.switched", { name: "项目一", path: "/tmp/one" }));
  });

  it("当前那一段挂着的项目标一句「现在」", async () => {
    const { host } = createHost({
      routes: {
        "workspace.list": () => [
          workspaceRow("ws-1", "/tmp/one", "项目一"),
          workspaceRow("ws-2", "/tmp/two", "项目二"),
        ],
      },
    });
    const seen = capturePick(host, null);

    await runCommand("ws", "/ws", host);

    expect(seen.labels[0]).toBe(`项目一${t("common.current")}`);
    expect(seen.labels[1]).toBe("项目二");
  });

  it("无参 + 取消：什么都不切", async () => {
    const { host, notices } = createHost();
    capturePick(host, null);

    await runCommand("ws", "/ws", host);

    expect(host.enterWorkspace).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({ text: t("cmd.ws.cancelled"), tone: "info" });
  });

  it("无参 + 宿主上一个都没有：说清怎么建（本机 / 远端两句话不一样）", async () => {
    for (const [localHost, key] of [
      [true, "cmd.ws.newHintLocal"],
      [false, "cmd.ws.newHintRemote"],
    ] as const) {
      const { host, notices } = createHost({
        localHost,
        routes: { "workspace.list": () => [] },
      });

      await runCommand("ws", "/ws", host);

      expect(notices).toEqual([
        { text: t("cmd.ws.none"), tone: "error" },
        { text: t(key), tone: "info" },
      ]);
    }
  });

  it("`new` 本机不带路径：用当前目录去认（`workspace.ensure` 一躺往返就够）", async () => {
    const { host, calls, notices } = createHost();

    await runCommand("ws", "/ws new", host);

    expect(calls).toEqual([
      { method: "workspace.ensure", verb: "mutate", params: { cwd: process.cwd() } },
    ]);
    expect(host.enterWorkspace).toHaveBeenCalledWith("ws-9");
    expect(texts(notices)).toContain(t("cmd.ws.switched", { name: "新项目", path: "/tmp/new" }));
  });

  it("`new` 远端不带路径：拒绝并指路（绝不拿本机目录凑一个）", async () => {
    const { host, calls, notices } = createHost({ localHost: false });

    await runCommand("ws", "/ws new", host);

    expect(calls).toEqual([]);
    expect(notices.at(-1)).toEqual({ text: t("cmd.ws.newNeedsPath"), tone: "error" });
  });

  it("`new <绝对路径>` 远端：就登记宿主上的那个目录", async () => {
    const { host, calls } = createHost({ localHost: false });

    await runCommand("ws", "/ws new /srv/app", host);

    expect(calls).toEqual([
      { method: "workspace.ensure", verb: "mutate", params: { cwd: "/srv/app" } },
    ]);
  });

  it("`new` 被宿主拒绝：一句对症的话，不是一条未处理的 rejection", async () => {
    const { host, notices } = createHost({
      routes: {
        "workspace.ensure": () => {
          throw new Error("目录不存在");
        },
      },
    });

    await runCommand("ws", "/ws new /srv/gone", host);

    expect(notices.at(-1)).toEqual({
      text: t("cmd.failed", { name: "ws", error: "目录不存在" }),
      tone: "error",
    });
  });

  it("不认识的参数：回显它，并给用法", async () => {
    const { host, calls, notices } = createHost();

    await runCommand("ws", "/ws nope", host);

    expect(calls).toEqual([]);
    expect(notices.at(-1)).toEqual({
      text: t("cmd.ws.unknownArg", { arg: "nope" }),
      tone: "error",
    });
  });
});

describe("/ws delete：先摆代价、再一次确认、连带删会话", () => {
  const routesWithSessions = () => ({
    "workspace.list": () => [workspaceRow("ws-1", "/tmp/one", "项目一")],
    "session.list": () => ({
      sessions: [
        sessionView({ id: "sess-1", sessionId: "sess-1", workspaceId: "ws-1" }),
        sessionView({ id: "s-2", sessionId: "s-2", workspaceId: "ws-1" }),
      ],
    }),
    "workspace.remove": () => ({ sessions: ["sess-1", "s-2"], messages: 4, inbox: 0 }),
  });

  it("确认之前一次写都没有，选「否」就说一句", async () => {
    const { host, calls, notices } = createHost({ routes: routesWithSessions() });
    capturePick(host, "no");

    await runCommand("ws", "/ws delete 项目一", host);

    expect(methods(calls)).toEqual(["workspace.list", "session.list"]);
    expect(host.dropSession).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({ text: t("cmd.ws.deleteCancelled"), tone: "info" });
  });

  it("代价里带着名下会话的段数，并点到那个目录", async () => {
    const { host } = createHost({ routes: routesWithSessions() });
    const seen = capturePick(host, null);

    await runCommand("ws", "/ws delete 项目一", host);

    expect(seen.title).toBe(
      t("cmd.ws.deleteTitle", { name: "项目一", path: "/tmp/one", sessions: 2 }),
    );
    expect(seen.values).toEqual(["yes", "no"]);
  });

  it("参数认名字也认 ID", async () => {
    const { host } = createHost({ routes: routesWithSessions() });
    const seen = capturePick(host, null);

    await runCommand("ws", "/ws delete ws-1", host);

    expect(seen.title).toContain("项目一");
  });

  it("认不出来就指路（一次写都没有）", async () => {
    const { host, calls, notices } = createHost({ routes: routesWithSessions() });

    await runCommand("ws", "/ws delete 没有这个", host);

    expect(methods(calls)).toEqual(["workspace.list"]);
    expect(notices.at(-1)).toEqual({
      text: t("cmd.ws.deleteUnknown", { arg: "没有这个" }),
      tone: "error",
    });
  });

  it("不带参数：给用法，一条过程都不发", async () => {
    const { host, calls, notices } = createHost();

    await runCommand("ws", "/ws delete", host);

    expect(calls).toEqual([]);
    expect(notices.at(-1)).toEqual({ text: t("cmd.ws.deleteUsage"), tone: "error" });
  });

  it("删的是别的项目：登记里那几段照样摘掉，这一屏不受影响", async () => {
    const { host, notices } = createHost({
      routes: {
        ...routesWithSessions(),
        "workspace.list": () => [
          workspaceRow("ws-2", "/tmp/two", "项目二"),
          workspaceRow("ws-1", "/tmp/one", "项目一"),
        ],
        "session.list": () => ({ sessions: [sessionView({ id: "sess-1", workspaceId: "ws-1" })] }),
        "workspace.remove": () => ({ sessions: ["s-x"], messages: 1, inbox: 0 }),
      },
      // 当前那一段挂在 ws-1 上，删的是 ws-2
      session: { view: sessionView({ id: "sess-1", workspaceId: "ws-1" }) },
    });
    capturePick(host, "yes");

    await runCommand("ws", "/ws delete 项目二", host);

    expect(host.dropSession).toHaveBeenCalledWith("s-x");
    expect(host.exit).not.toHaveBeenCalled();
    expect(texts(notices)).toContain(
      t("cmd.ws.deleteDone", { name: "项目二", sessions: 1, path: "/tmp/two" }),
    );
  });

  it("删的是当前这一段所在的项目：换到别的项目里最近的一段", async () => {
    const { host } = createHost({
      routes: {
        ...routesWithSessions(),
        "session.list": () => ({
          sessions: [sessionView({ id: "s-other", sessionId: "s-other", workspaceId: "ws-2" })],
        }),
        "workspace.remove": () => ({ sessions: ["sess-1"], messages: 2, inbox: 0 }),
      },
    });
    capturePick(host, "yes");

    await runCommand("ws", "/ws delete 项目一", host);

    expect(host.exit).toHaveBeenCalledWith({
      load: { sessionId: "s-other" },
      notice: expect.stringContaining(t("cmd.delete.switched", { name: "会话一" })),
    });
  });

  it("删的是当前这一段所在的项目、别处一段都不剩：回连接屏并说清可以用 /new", async () => {
    const { host } = createHost({
      routes: {
        ...routesWithSessions(),
        "session.list": () => ({ sessions: [] }),
        "workspace.remove": () => ({ sessions: ["sess-1"], messages: 2, inbox: 0 }),
      },
    });
    capturePick(host, "yes");

    await runCommand("ws", "/ws delete 项目一", host);

    expect(host.exit).toHaveBeenCalledWith({
      backToConnect: expect.stringContaining(t("cmd.ws.deleteNoSessionLeft")),
    });
  });

  it("宿主把删除拒了：原话上屏，登记一个字不动", async () => {
    const { host, notices } = createHost({
      routes: {
        ...routesWithSessions(),
        "workspace.remove": () => {
          throw new Error("busy: 还有会话在用");
        },
      },
    });
    capturePick(host, "yes");

    await runCommand("ws", "/ws delete 项目一", host);

    expect(host.dropSession).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({
      text: t("cmd.failed", { name: "ws", error: "busy: 还有会话在用" }),
      tone: "error",
    });
  });
});

describe("moveAfterGone：一段会话没了之后往哪儿去", () => {
  it("同一项目里还有别的段：换过去，并说一句这一段已经被删掉了", async () => {
    const { host, notices } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [sessionView({ id: "s-2", sessionId: "s-2", name: "剩下的那段" })],
        }),
      },
    });

    await moveAfterGone(
      { api: host.api, notice: host.notice, exit: host.exit },
      {
        gone: ["sess-1"],
        scope: { workspaceId: "ws-1" },
        notice: "已删除",
        emptyHint: "没有别的会话了",
        whenEmpty: "stay",
      },
    );

    expect(host.exit).toHaveBeenCalledWith({
      load: { sessionId: "s-2" },
      notice: `已删除\n${t("cmd.delete.switched", { name: "剩下的那段" })}`,
    });
    expect(notices).toEqual([]);
  });

  it("同项目里没有其他会话了：回连接屏，并说清可以用 /new 开一段", async () => {
    const { host } = createHost({
      routes: { "session.list": () => ({ sessions: [] }) },
    });

    await moveAfterGone(
      { api: host.api, notice: host.notice, exit: host.exit },
      {
        gone: ["sess-1"],
        scope: { workspaceId: "ws-1" },
        notice: "已删除",
        emptyHint: "用 /new 开一段",
        whenEmpty: "connect",
      },
    );

    expect(host.exit).toHaveBeenCalledWith({
      backToConnect: "已删除\n用 /new 开一段",
    });
  });

  it("`whenEmpty: stay`（`/delete` 的口径）：两句都进通知栏，不换屏", async () => {
    const { host, notices } = createHost({
      routes: { "session.list": () => ({ sessions: [] }) },
    });

    await moveAfterGone(
      { api: host.api, notice: host.notice, exit: host.exit },
      {
        gone: ["sess-1"],
        scope: { workspaceId: "ws-1" },
        notice: "已删除",
        emptyHint: "用 /new 开一段",
        whenEmpty: "stay",
      },
    );

    expect(host.exit).not.toHaveBeenCalled();
    expect(notices.map((notice) => notice.text)).toEqual(["已删除", "用 /new 开一段"]);
  });

  it("跨项目找（`/ws delete` 那一路）：一次全仓 `session.list`，顺序照宿主给的", async () => {
    const { host, calls } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({ id: "s-1", sessionId: "s-1", name: "没删掉的" }),
            sessionView({ id: "s-2", sessionId: "s-2", name: "也在" }),
          ],
        }),
      },
    });

    await moveAfterGone(
      { api: host.api, notice: host.notice, exit: host.exit },
      {
        gone: ["s-1"],
        scope: "anywhere",
        notice: "已删除",
        emptyHint: "没有别的会话了",
        whenEmpty: "connect",
      },
    );

    // 一次不带项目的 `session.list` 就够（项目名这一档用不上，`/load --all` 把项目印在提示里的那一格是 id）
    expect(methods(calls)).toEqual(["session.list"]);
    expect(calls[0]!.params).toEqual({});
    expect(host.exit).toHaveBeenCalledWith({
      load: { sessionId: "s-2" },
      notice: `已删除\n${t("cmd.delete.switched", { name: "也在" })}`,
    });
  });
});

/**
 * `/kill` 关掉的是**任意一段**（带 id 或名字时不是当前这一段），所以它落的是命令层的
 * `session.close` 那一条过程，不是 `ChatSession.close()` 那一手。
 */
describe("/kill：先摆代价、再关那一段、不换屏", () => {
  it("不带参数 = 关当前这一段：代价说清排队区几条会作废，并且只调 `session.close`", async () => {
    const { host, session, calls, notices } = createHost({
      session: { alive: true, inboxPending: 3 },
    });
    const seen = capturePick(host, "yes");

    await runCommand("kill", "/kill", host);

    expect(seen.title).toBe(t("cmd.kill.title", { name: "第一段", pending: 3 }));
    expect(calls).toEqual([
      { method: "session.close", verb: "mutate", params: { sessionId: "sess-1" } },
    ]);
    expect(session.remove).not.toHaveBeenCalled();
    expect(host.exit).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({
      text: t("cmd.kill.done", { name: "第一段" }),
      tone: "info",
    });
  });

  it("选「否」/ Esc：一次写都没有", async () => {
    const { host, calls, notices } = createHost({ session: { alive: true } });
    capturePick(host, "no");

    await runCommand("kill", "/kill", host);

    expect(calls).toEqual([]);
    expect(notices.at(-1)).toEqual({ text: t("cmd.kill.cancelled"), tone: "info" });
  });

  it("带 id 前缀：认得出是哪一段，关的是那一段（不是当前这一段）", async () => {
    const { host, calls } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({ id: "sess-1", sessionId: "sess-1" }),
            sessionView({ id: "kill-me-001", sessionId: "kill-me-001", name: "要停的" }),
          ],
        }),
      },
    });
    capturePick(host, "yes");

    await runCommand("kill", "/kill kill-me", host);

    expect(calls.filter((call) => call.verb === "mutate")).toEqual([
      { method: "session.close", verb: "mutate", params: { sessionId: "kill-me-001" } },
    ]);
  });

  it("带名字也认，代价从 `session.open` 那份快照里现数（本进程没挂着那一段）", async () => {
    const { host, calls } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({ id: "sess-1", sessionId: "sess-1" }),
            sessionView({ id: "other-1", sessionId: "other-1", name: "别的那段" }),
          ],
        }),
        "session.open": () => ({
          session: sessionView({ id: "other-1", sessionId: "other-1", name: "别的那段" }),
          messages: [],
          inbox: [
            { messageId: "m-1", createdAt: 1, priority: "high", content: "压着的" },
            { messageId: "m-2", createdAt: 2, priority: "high", content: "也压着" },
          ],
        }),
      },
    });
    const seen = capturePick(host, null);

    await runCommand("kill", "/kill 别的那段", host);

    expect(seen.title).toBe(t("cmd.kill.title", { name: "别的那段", pending: 2 }));
    // 那一份快照就是「问它此刻的样子」那一次往返
    expect(calls.filter((call) => call.method === "session.open")).toHaveLength(1);
  });

  it("不认识的名字：指路到 /sessions，一个写都不发（不猜最近那一段）", async () => {
    const { host, calls, notices } = createHost();

    await runCommand("kill", "/kill 谁也不是", host);

    expect(calls.filter((call) => call.verb === "mutate")).toEqual([]);
    expect(notices.at(-1)).toEqual({
      text: t("cmd.kill.unknown", { arg: "谁也不是" }),
      tone: "error",
    });
  });

  it("前缀对得上好几段：把对得上的那几个列出来，不自己挑一段", async () => {
    const { host, notices } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({ id: "sess-1", sessionId: "sess-1", name: "会话一" }),
            sessionView({ id: "dead-aaa11111", sessionId: "dead-aaa11111" }),
            sessionView({ id: "dead-bbb22222", sessionId: "dead-bbb22222" }),
          ],
        }),
      },
    });

    await runCommand("kill", "/kill dead-", host);

    expect(notices.at(-1)).toEqual({
      text: t("cmd.kill.ambiguous", {
        arg: "dead-",
        n: 2,
        ids: `dead-aaa${t("common.listSeparator")}dead-bbb`,
      }),
      tone: "error",
    });
  });

  it("已经死了的那一段：不问「几条会作废」，并说一句它已经不在跑了", async () => {
    const { host, calls, notices } = createHost({ session: { alive: false } });
    const seen = capturePick(host, "yes");

    await runCommand("kill", "/kill", host);

    expect(seen.title).toBe("");
    expect(calls).toEqual([]);
    expect(notices.at(-1)).toEqual({
      text: t("cmd.kill.alreadyDead", { name: "第一段" }),
      tone: "info",
    });
  });

  it("宿主拒了：原话上屏，不重试、不兜底", async () => {
    const { host, calls, notices } = createHost({
      routes: {
        "session.close": () => {
          throw new Error("not-found: session-missing");
        },
      },
    });
    capturePick(host, "yes");

    await runCommand("kill", "/kill", host);

    // 只递了一次，没有重试
    expect(calls.filter((call) => call.method === "session.close")).toHaveLength(1);
    expect(notices.at(-1)).toEqual({
      text: t("cmd.failed", { name: "kill", error: "not-found: session-missing" }),
      tone: "error",
    });
  });
});

describe("/delete：先摆代价、再硬删、然后换一段", () => {
  it("代价问宿主（`session.cost`）：消息条数与素材份数，然后问一次", async () => {
    const { host, session } = createHost();
    session.cost = vi.fn(async () => ({ messages: 7, assets: 2 }));
    const seen = capturePick(host, null);

    await runCommand("delete", "/delete", host);

    expect(session.cost).toHaveBeenCalledTimes(1);
    expect(seen.title).toBe(t("cmd.delete.title", { name: "第一段", messages: 7, assets: 2 }));
    expect(seen.values).toEqual(["yes", "no"]);
  });

  it("选「否」/ Esc：一次删除都没有，这一段还在", async () => {
    const { host, session, notices } = createHost();
    capturePick(host, "no");

    await runCommand("delete", "/delete", host);

    expect(session.remove).not.toHaveBeenCalled();
    expect(host.dropSession).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({ text: t("cmd.delete.cancelled"), tone: "info" });
  });

  it("确认：调 `session.remove`，上屏的数字用回执里的（不用自己数的那一份）", async () => {
    const { host, session, notices } = createHost({
      // 这一项目里只剩它一段：`whenEmpty: stay` 那两支都进通知栏
      routes: { "session.list": () => ({ sessions: [] }) },
    });
    session.cost = vi.fn(async () => ({ messages: 3, assets: 1 }));
    session.remove = vi.fn(async () => ({ messages: 4, assets: 2, inbox: 1, sessions: 1 }));
    capturePick(host, "yes");

    await runCommand("delete", "/delete", host);

    // 上屏用的是回执里那几个数（4 / 2），不是代价那一趟问来的（3 / 1）
    expect(texts(notices)).toContain(t("cmd.delete.done", { messages: 4, assets: 2 }));
  });

  it("删完之后换到同一个项目里最近的那一段（宿主已排好序，这里只取第一条）", async () => {
    const { host, session } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({ id: "s-2", sessionId: "s-2", name: "最近的" }),
            sessionView({ id: "s-3", sessionId: "s-3", name: "更早的" }),
          ],
        }),
      },
    });
    session.remove = vi.fn(async () => ({ messages: 3, assets: 1, inbox: 0, sessions: 1 }));
    capturePick(host, "yes");

    await runCommand("delete", "/delete", host);

    expect(host.exit).toHaveBeenCalledWith({
      load: { sessionId: "s-2" },
      notice: expect.stringContaining(t("cmd.delete.switched", { name: "最近的" })),
    });
  });

  it("删成功之后先把这一段从本进程的登记里摘掉，再换屏", async () => {
    const { host, session } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [sessionView({ id: "s-2", sessionId: "s-2", name: "剩下的那段" })],
        }),
      },
    });
    session.remove = vi.fn(async () => ({ messages: 3, assets: 1, inbox: 0, sessions: 1 }));
    const order: string[] = [];
    host.dropSession = vi.fn(() => order.push("drop"));
    host.exit = vi.fn(() => order.push("exit"));
    capturePick(host, "yes");

    await runCommand("delete", "/delete", host);

    expect(order).toEqual(["drop", "exit"]);
  });

  it("这个项目里只剩它一段：登记照样摘（不因为没地方换就不摘）", async () => {
    const { host, session } = createHost({
      routes: { "session.list": () => ({ sessions: [] }) },
    });
    session.remove = vi.fn(async () => ({ messages: 3, assets: 1, inbox: 0, sessions: 1 }));
    capturePick(host, "yes");

    await runCommand("delete", "/delete", host);

    expect(host.dropSession).toHaveBeenCalledWith("sess-1");
    expect(host.exit).not.toHaveBeenCalled();
  });

  it("宿主把删除拒了：登记一个字不动（那一段还在）", async () => {
    const { host, session, notices } = createHost();
    session.remove = vi.fn(async () => {
      throw new Error("internal: 库锁着");
    });
    capturePick(host, "yes");

    await runCommand("delete", "/delete", host);

    expect(host.dropSession).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({
      text: t("cmd.failed", { name: "delete", error: "internal: 库锁着" }),
      tone: "error",
    });
  });

  it("这个项目里只剩它一段：说清用 /new 开一段，不替用户开、也不换屏", async () => {
    const { host, session } = createHost({
      routes: { "session.list": () => ({ sessions: [] }) },
    });
    session.remove = vi.fn(async () => ({ messages: 3, assets: 1, inbox: 0, sessions: 1 }));
    capturePick(host, "yes");

    await runCommand("delete", "/delete", host);

    expect(host.exit).not.toHaveBeenCalled();
    expect(host.newSession).not.toHaveBeenCalled();
  });
});

describe("/shutdown：一次二次确认，确认之后回连接屏", () => {
  it("确认框把「会踢掉别人」说清楚，且只有一条确认项", async () => {
    const { host } = createHost();
    const seen = capturePick(host, "no");

    await runCommand("shutdown", "/shutdown", host);

    expect(seen.title).toBe(t("cmd.shutdown.title"));
    expect(seen.values).toEqual(["yes", "no"]);
  });

  it("取消（Esc 也是这一支）：一个过程都不调，不换屏", async () => {
    const { host, calls, notices } = createHost();
    capturePick(host, null);

    await runCommand("shutdown", "/shutdown", host);

    expect(calls).toEqual([]);
    expect(host.exit).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({ text: t("cmd.shutdown.cancelled"), tone: "info" });
  });

  it("确认：调 host.shutdown（无入参），并带着那句话回连接屏", async () => {
    const { host, calls } = createHost();
    capturePick(host, "yes");

    await runCommand("shutdown", "/shutdown", host);

    expect(calls).toEqual([{ method: "host.shutdown", verb: "mutate", params: {} }]);
    expect(host.exit).toHaveBeenCalledWith({
      backToConnect: t("cmd.shutdown.done"),
    });
  });

  it("宿主拒绝（报错）：原话上屏、走兜底出口，不回连接屏", async () => {
    const { host, notices } = createHost({
      routes: {
        "host.shutdown": () => {
          throw new Error("unsupported: lifecycle-missing");
        },
      },
    });
    capturePick(host, "yes");

    await runCommand("shutdown", "/shutdown", host);

    expect(notices.at(-1)).toEqual({
      text: t("cmd.failed", { name: "shutdown", error: "unsupported: lifecycle-missing" }),
      tone: "error",
    });
    expect(host.exit).not.toHaveBeenCalled();
  });
});

describe("/clear：只清屏", () => {
  it("屏幕起点后移一次，不碰排队区", async () => {
    const { host, session } = createHost();

    await runCommand("clear", "/clear", host);

    expect(host.clearTranscript).toHaveBeenCalledTimes(1);
    expect(session.clearInbox).not.toHaveBeenCalled();
  });
});

describe("/brief：翻简洁 / 详细模式并落到宿主设置", () => {
  it("每按一次翻一档，写一次宿主 `settings.set`，并把翻完之后的档位说一句出来", async () => {
    const { host, notices, calls } = createHost();

    await runCommand("brief", "/brief", host);

    expect(host.toggleViewMode).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([
      { method: "settings.set", verb: "mutate", params: { key: "viewMode", value: "brief" } },
    ]);
    expect(notices.at(-1)).toEqual({ text: t("cmd.brief.brief"), tone: "info" });

    await runCommand("brief", "/brief", host);

    expect(host.toggleViewMode).toHaveBeenCalledTimes(2);
    expect(calls.filter((call) => call.method === "settings.set")).toEqual([
      { method: "settings.set", verb: "mutate", params: { key: "viewMode", value: "brief" } },
      { method: "settings.set", verb: "mutate", params: { key: "viewMode", value: "detailed" } },
    ]);
    expect(notices.at(-1)).toEqual({ text: t("cmd.brief.detailed"), tone: "info" });
  });

  it("写宿主设置失败：本地档位照翻，但报一句失败（不当成已落盘的成功）", async () => {
    const { host, notices } = createHost({
      routes: {
        "settings.set": () => {
          throw new Error("宿主拒了");
        },
      },
    });

    await runCommand("brief", "/brief", host);

    expect(host.toggleViewMode).toHaveBeenCalledTimes(1);
    expect(notices.at(-1)).toEqual({
      text: t("cmd.brief.saveFailed", { mode: t("cmd.brief.brief"), error: "宿主拒了" }),
      tone: "error",
    });
  });

  it("忙时也能切（档位只是这一屏的画法，不改本轮请求）", async () => {
    const { host, calls } = createHost({ session: { state: "working" } });

    await runCommand("brief", "/brief", host);

    expect(host.toggleViewMode).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([
      { method: "settings.set", verb: "mutate", params: { key: "viewMode", value: "brief" } },
    ]);
  });
});

describe("/free：清排队区", () => {
  it("调一次 `clearInbox`，清掉几条就说几条", async () => {
    const { host, session, notices } = createHost();
    session.clearInbox = vi.fn(async () => 3);

    await runCommand("free", "/free", host);

    expect(session.clearInbox).toHaveBeenCalledTimes(1);
    expect(notices.at(-1)).toEqual({
      text: t("cmd.free.inboxCleared", { n: 3 }),
      tone: "info",
    });
  });

  it("本来就没排队（0 条）：什么都不说", async () => {
    const { host, notices } = createHost();

    await runCommand("free", "/free", host);

    expect(notices).toEqual([]);
  });

  it("清失败（连接断了）：走兜底出口，不假装清干净了", async () => {
    const { host, session, notices } = createHost();
    session.clearInbox = vi.fn(async () => {
      throw new Error("connection lost");
    });

    await runCommand("free", "/free", host);

    expect(notices.at(-1)).toEqual({
      text: t("cmd.failed", { name: "free", error: "connection lost" }),
      tone: "error",
    });
  });
});

describe("/rename：给这一段起个自己能认出的名字（PRD 1.5）", () => {
  it("带名字：写会话行，并把改成了什么说出来", async () => {
    const { host, session, notices } = createHost();

    await runCommand("rename", "/rename 周报汇总", host);

    expect(session.rename).toHaveBeenCalledWith("周报汇总");
    expect(notices.at(-1)).toEqual({
      text: t("cmd.rename.done", { name: "周报汇总" }),
      tone: "info",
    });
  });

  it("名字里有空格：整串交过去，不按空格切碎", async () => {
    const { host, session } = createHost();

    await runCommand("rename", "/rename 2026 年 第四季 复盘", host);

    expect(session.rename).toHaveBeenCalledWith("2026 年 第四季 复盘");
  });

  it("不带名字：说出现在叫什么，一个字节都不写", async () => {
    const { host, session, notices } = createHost();

    await runCommand("rename", "/rename", host);

    expect(session.rename).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({
      text: t("cmd.rename.usage", { name: "第一段" }),
      tone: "info",
    });
  });

  it("`/save <名字>` 走同一条路（旧肌肉记忆，那半动作还在）", async () => {
    const { host, session } = createHost();

    await runCommand("save", "/save 新名字", host);

    expect(session.rename).toHaveBeenCalledWith("新名字");
  });
});

describe("/title：让模型给这一段重新起个名字", () => {
  it("成了：一次 `retitle`，把新名字说出来", async () => {
    const { host, session, notices } = createHost();
    session.retitle = vi.fn(async () => ({ name: "报表明细", nameSource: "auto" as const }));

    await runCommand("title", "/title", host);

    expect(session.retitle).toHaveBeenCalledTimes(1);
    expect(notices.at(-1)).toEqual({
      text: t("cmd.title.done", { name: "报表明细" }),
      tone: "info",
    });
  });

  it("模型没给出名字：直说没换，不当成失败", async () => {
    const { host, session, notices } = createHost();
    session.retitle = vi.fn(async () => ({ name: null, why: "model-gave-nothing" as const }));

    await runCommand("title", "/title", host);

    expect(notices.at(-1)).toEqual({ text: t("cmd.title.unchanged"), tone: "info" });
  });

  /**
   * 回执的另一支：没起成的原因是「这几秒里行变了」（那期间用户自己改了名）。它与「模型没给出名字」
   * 是两件事，不能合成一句 —— 说成模型没给，用户会以为是模型不行。
   */
  it("没起成的原因是行变了：与「模型没给名字」分开说", async () => {
    const { host, session, notices } = createHost();
    session.retitle = vi.fn(async () => ({ name: null, why: "row-changed" as const }));

    await runCommand("title", "/title", host);

    expect(notices.at(-1)?.tone).toBe("info");
    expect(notices.at(-1)?.text).toBe(t("cmd.title.rowChanged"));
  });

  it("宿主拒了（例如没有起名模型）：把它的原话上屏，语气是 error", async () => {
    const { host, session, notices } = createHost();
    session.retitle = vi.fn(async () => {
      throw new Error("没有可用的起名模型");
    });

    await runCommand("title", "/title", host);

    expect(notices.at(-1)).toEqual({
      text: t("cmd.failed", { name: "title", error: "没有可用的起名模型" }),
      tone: "error",
    });
  });
});

describe("/form：把每一种表单项摆出来（调试入口）", () => {
  it("七种字段都在表里：文本 / 邮箱 / 单选 / 数字 / 整数 / 布尔 / 多选", async () => {
    const { host } = createHost();
    const seen: Array<string[]> = [];
    host.askForm = async (_title, schema) => {
      seen.push(Object.keys(schema.properties ?? {}));
      return null;
    };

    await runCommand("form", "/form", host);

    expect(seen).toEqual([["title", "mail", "mode", "count", "whole", "flag", "tags"]]);
  });

  it("填完了：把内容念一遍（多选用 / 连起来，空的写「（空）」）", async () => {
    const { host, notices } = createHost();
    host.askForm = async () => ({
      action: "accept" as const,
      content: { title: "", mode: "self", tags: ["a", "b"] },
    });

    await runCommand("form", "/form", host);

    expect(notices.at(-1)).toEqual({
      text: t("cmd.form.done", {
        fields: [
          `${t("cmd.form.fieldText")}=${t("cmd.form.empty")}`,
          `${t("cmd.form.fieldEnum")}=self`,
          `${t("cmd.form.fieldMulti")}=a/b`,
        ].join(" · "),
      }),
      tone: "info",
    });
  });

  it("关掉面板：说一句没填，不编一份空内容出来", async () => {
    const { host, notices } = createHost();

    await runCommand("form", "/form", host);

    expect(notices.at(-1)).toEqual({ text: t("cmd.form.skipped"), tone: "info" });
  });
});
