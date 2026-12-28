import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rmSync } from "node:fs";
import { pathsFor } from "@ai-zen/agents-sdk";
import { AgentNS } from "@ai-zen/agents-core";
import type { SessionView, TitleOutcome } from "@ai-zen/agents-sdk";
import { runCommand, moveAfterGone, type ChatCommandHost } from "./handlers.js";
import { failureText } from "../failure.js";
import { forgetFailures, recentFailures } from "../failure-ledger.js";
import { DEFAULT_LOCALE, setLocale, t } from "../i18n/index.js";
import { theme } from "../tui/theme.js";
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
import type { CommandClient, CommandLiveSession, PickOptions } from "./types.js";
import { appliedRows, settingRows } from "../test-support/settings.js";
import { fakeClient } from "../test-support/fake-client.js";
import { hostError } from "../test-support/host-error.js";
import { useTempAiZenDir } from "../test-support/temp-dir.js";

const zen = useTempAiZenDir("aiz-cmd-test-");
beforeEach(() => {
  zen.pin();
  setLocale("zh");
});
afterEach(() => setLocale(DEFAULT_LOCALE));
afterAll(() => zen.cleanup());

interface CallRecord {
  method: string;
  verb: "query" | "mutate";
  params: Record<string, unknown>;
}

type Routes = Record<string, (params: Record<string, unknown>) => unknown>;

function stubClient(routes: Routes, calls: CallRecord[]): CommandClient {
  const listRouteOf = (
    method: string,
  ): ((params: Record<string, unknown>) => unknown) | undefined => {
    const keys =
      method === "models.endpoints.list"
        ? (["endpoints", "endpoints"] as const)
        : method === "models.text_models.list"
          ? (["text_models", "models"] as const)
          : method === "models.image_models.list"
            ? (["image_models", "image_models"] as const)
            : undefined;
    if (keys === undefined) return undefined;
    const document = routes["config.get"];
    if (document === undefined) return undefined;
    return () => {
      const doc = document({}) as { config?: Record<string, unknown> };
      return { [keys[0]]: doc.config?.[keys[1]] ?? [] };
    };
  };
  const send = async (method: string, verb: "query" | "mutate", input: unknown) => {
    const params = { ...((input ?? {}) as Record<string, unknown>) };
    calls.push({ method, verb, params });
    const route = routes[method] ?? listRouteOf(method);
    if (!route) throw new Error(`用例没给 ${method} 打桩`);
    return route(params);
  };
  const { client } = fakeClient((procedure, verb, input) =>
    verb === "subscribe" ? undefined : send(procedure, verb, input),
  );
  return client as CommandClient;
}

function modelDoc(id: string, name: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name,
    endpoint_id: "ep-main",
    family: "deepseek-chat",
    default_params: {},
    ...overrides,
  };
}

function endpointDoc(overrides: Record<string, unknown> = {}) {
  return {
    id: "ep-main",
    name: "主端点",
    base_url: "https://example.test/v1",
    api_key: "sk-live-1234",
    ...overrides,
  };
}

function configDoc(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    endpoints: [endpointDoc()],
    models: [modelDoc("m1", "模型一"), modelDoc("m2", "模型二")],
    image_models: [],
    ...PREFERENCES(),
    ...overrides,
  };
}

function PREFERENCES() {
  return {
    language: "en",
    auto_title: true,
    max_tool_output: 32768,
    aborted_strategy: "keep",
    default_agent: "default",
    default_model: null,
    default_image_model: null,
    default_migration_model: null,
    naming_model: null,
    view_mode: "detailed",
    bell_on_idle: true,
  } as const;
}

function agentDoc(overrides: Partial<AgentDefinition> = {}): AgentDefinition {
  return {
    id: "default",
    name: "默认 Agent",
    messages: [],
    model_id: "m1",
    token_thresholds: { handoff: 1000, guard: 2000 },
    model_params: {},
    custom: false,
    created_at: "2026-10-01T00:00:00.000Z",
    updated_at: "2026-10-01T00:00:00.000Z",
    ...overrides,
  };
}

function mcpEntry(scope: string, server: Record<string, unknown>) {
  return { scope, server };
}

function discoveryDoc(): { servers: ReturnType<typeof mcpEntry>[] } {
  return {
    servers: [mcpEntry("workspaceAiZen", { id: "pty", transport: "stdio", command: "npx" })],
  };
}

function sessionView(overrides: Partial<SessionView> = {}): SessionView {
  return {
    id: "sess-1",

    workspace_id: "ws-1",
    name: "会话一",
    name_source: "user",
    pinned: false,
    agent_id: "default",
    model_id: "m1",
    reasoning_level: null,
    lineage: null,
    created_at: Date.parse("2026-10-01T00:00:00.000Z"),
    updated_at: Date.parse("2026-10-01T00:00:00.000Z"),
    ext: {},
    alive: true,
    queued: 0,
    handing_off: false,
    attended: false,
    auto_handoff: "smart",
    handoff_threshold: null,
    guard_threshold: null,
    ...overrides,
  };
}

function workspaceRow(id: string, cwd: string, name = id) {
  return { id, name, cwd, created_at: Date.parse("2026-10-01T00:00:00.000Z") };
}

function reloadReport(overrides: Partial<WorkspaceReload> = {}): WorkspaceReload {
  return {
    workspace_id: "ws-1",
    cwd: "/tmp/one",
    live: true,
    reread: { models: true, agents: true },
    errors: [],
    sources: [],
    available: { tools: 0, skills: 1, mcps: 2 },
    not_refreshed: [],
    ...overrides,
  };
}

interface SessionStub {
  session_id: string;
  name: string;
  view: SessionView;
  workspace_id: string;
  agent_id: string;
  state: SessionState | null;
  hidden: {
    pinned: boolean | null;
    model_id: string | null;
    reasoning_level: string | null;
    alive: boolean | null;
    inboxPending: number;
    messages: AgentNS.Message[];
  };
  get pinned(): boolean | null;
  get model_id(): string | null;
  get reasoning_level(): string | null;
  get alive(): boolean | null;
  get inboxPending(): number;
  get messages(): readonly AgentNS.Message[];
  send: (content: AgentNS.MessageContent, options?: SendOptions) => Promise<SendReceipt>;
  pin: (pinned?: boolean) => Promise<void>;
  rename: (name: string) => Promise<void>;
  retitle: () => Promise<TitleOutcome>;
  rewind: (
    message_id: string,
  ) => Promise<{ content: AgentNS.MessageContent; removed: number; asset_ids: readonly string[] }>;
  setModel: (request: { model_id?: string; reasoning_level?: string | null }) => Promise<void>;
  setAutoHandoff: (mode: SessionView["auto_handoff"]) => Promise<void>;
  clearInbox: () => Promise<number>;
  handoffStart: (options?: { kind?: "document" | "swap"; mode?: "self" | "summary" }) => Promise<{
    session_id: string;
  }>;
  cost: () => Promise<{ message_count: number; asset_count: number }>;
  remove: () => Promise<{
    message_count: number;
    asset_count: number;
    inbox_count: number;
    session_count: number;
  }>;
  reload: () => Promise<WorkspaceReload>;
}

interface SessionOverrides extends Partial<Omit<SessionStub, "hidden">> {
  pinned?: boolean | null;
  model_id?: string | null;
  reasoning_level?: string | null;
  alive?: boolean | null;
  inboxPending?: number;
  messages?: AgentNS.Message[];
}

function sessionStub(overrides: SessionOverrides = {}): SessionStub {
  const { pinned, model_id, reasoning_level, alive, inboxPending, messages, ...rest } = overrides;
  const view = rest.view ?? sessionView({ id: "sess-1", name: "第一段" });
  const stub: SessionStub = {
    session_id: "sess-1",
    name: "第一段",
    view,
    workspace_id: view.workspace_id,
    agent_id: view.agent_id,
    state: null,
    hidden: {
      pinned: pinned ?? view.pinned,
      model_id: model_id === undefined ? view.model_id : model_id,
      reasoning_level: reasoning_level === undefined ? view.reasoning_level : reasoning_level,
      alive: alive === undefined ? true : alive,
      inboxPending: inboxPending ?? 0,
      messages: messages ?? [
        { id: "u-1", created_at: 1, role: AgentNS.Role.User, content: "第一条" },
        { id: "a-1", created_at: 2, role: AgentNS.Role.Assistant, content: "答一" },
        { id: "u-2", created_at: 3, role: AgentNS.Role.User, content: "第二条" },
      ],
    },
    get pinned() {
      return this.hidden.pinned;
    },
    get model_id() {
      return this.hidden.model_id;
    },
    get reasoning_level() {
      return this.hidden.reasoning_level;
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
    send: vi.fn(async (_content: AgentNS.MessageContent, _options?: SendOptions) => ({
      session_id: stub.session_id,
      message_id: "m-sent",
      warnings: [] as string[],
    })),
    pin: vi.fn(async (value?: boolean) => {
      stub.hidden.pinned = value ?? !stub.hidden.pinned;
    }),
    rename: vi.fn(async (name: string) => {
      stub.name = name;
      stub.view = { ...stub.view, name, name_source: "user" };
    }),
    retitle: vi.fn(async (): Promise<TitleOutcome> => ({ name: "新名字", name_source: "auto" })),
    rewind: vi.fn(async () => ({ content: "第二条", removed: 2, asset_ids: [] as string[] })),
    setModel: vi.fn(async (request: { model_id?: string; reasoning_level?: string | null }) => {
      if (request.model_id !== undefined) stub.hidden.model_id = request.model_id;
      if (request.reasoning_level !== undefined)
        stub.hidden.reasoning_level = request.reasoning_level;
    }),
    setAutoHandoff: vi.fn(async (mode: SessionView["auto_handoff"]) => {
      stub.view = { ...stub.view, auto_handoff: mode };
    }),
    clearInbox: vi.fn(async () => 0),
    handoffStart: vi.fn(async () => ({ session_id: "sess-1" })),
    cost: vi.fn(async () => ({ message_count: 3, asset_count: 1 })),
    remove: vi.fn(async () => ({
      message_count: 3,
      asset_count: 1,
      inbox_count: 0,
      session_count: 1,
    })),
    reload: vi.fn(async () => reloadReport()),
    ...rest,
  };
  return stub;
}

function baseRoutes(): Routes {
  const rows = settingRows({ default_agent: "default" });
  return {
    "config.get": () => ({ config: configDoc() }),
    "settings.get": () => ({ settings: rows }),
    "settings.set": (params) => {
      const { key, value } = params as { key: string; value: unknown };
      const settings = appliedRows(rows, key, value);
      return { setting: settings.find((row) => row.key === key)! };
    },
    "agents.get": () => ({ agent: agentDoc() }),
    "agents.list": () => ({ agents: [agentDoc()] }),
    "agents.update": () => ({ agent: agentDoc() }),
    "mcp.servers.list": () => discoveryDoc(),
    "session.list": () => ({
      sessions: [
        sessionView({ id: "sess-1", name: "会话一" }),
        sessionView({ id: "sess-2", name: "会话二" }),
      ],
    }),
    "session.open": () => ({ session: sessionView(), messages: [], inbox: [] }),
    "session.close": (params) => ({
      session: sessionView({ id: (params as { session_id: string }).session_id }),
    }),
    "workspace.list": () => ({ workspaces: [workspaceRow("ws-1", "/tmp/one", "项目一")] }),
    "workspace.ensure": () => ({ workspace: workspaceRow("ws-9", "/tmp/new", "新项目") }),
    "workspace.remove": () => ({ sessions: [], messages: 0, inbox: 0 }),
    "host.shutdown": () => ({ accepted: true }),
  };
}

function createHost(
  options: {
    session?: SessionOverrides;
    routes?: Routes;
    localHost?: boolean;
    hostMode?: "local" | "remote";
    modules?: readonly string[];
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
  let view_mode: "detailed" | "brief" = "detailed";
  const host: ChatCommandHost = {
    session: session as unknown as ChatSession,
    client: stubClient(routes, calls),
    logger: (line) => logs.push(line),
    notice: (text, tone) => notices.push({ text, tone }),
    clearTranscript: vi.fn(),
    toggleViewMode: vi.fn(() => {
      view_mode = view_mode === "brief" ? "detailed" : "brief";
      return view_mode;
    }),
    exit: vi.fn(),
    suspendTerminal: async (fn: () => void | Promise<void>) => {
      await fn();
    },
    openWizard: vi.fn(async () => {}),
    openKeyEditor: vi.fn(async () => {}),
    ensureKey: vi.fn(async () => false),
    doExit: vi.fn(async () => {}),
    pick: vi.fn(async () => null),
    showDetail: vi.fn(async () => {}),
    askForm: vi.fn(async () => ({ action: "cancel" as const })),
    newSession: vi.fn(async () => "conv-new"),
    liveSessions: options.liveSessions ?? [],
    dropSession: vi.fn(),
    setInputText: vi.fn(),
    refreshLocale: vi.fn(),
    localHost: options.localHost ?? true,
    hostMode: options.hostMode ?? "local",
    enterWorkspace: vi.fn(async () => {}),
    ...(options.modules === undefined ? {} : { modules: options.modules }),
  };
  return { host, session, calls, notices, logs };
}

function capturePick(host: ChatCommandHost, answer: string | null) {
  const seen = {
    title: "",
    labels: [] as string[],
    hints: [] as (string | undefined)[],
    values: [] as string[],
    tones: [] as (string | undefined)[],
    options: undefined as PickOptions | undefined,
  };
  host.pick = async (title, items, options) => {
    seen.title = title;
    seen.labels = items.map((item) => item.label);
    seen.hints = items.map((item) => item.hint);
    seen.values = items.map((item) => item.value);
    seen.tones = items.map((item) => item.tone);
    seen.options = options;
    return answer;
  };
  return seen;
}

function capturePicks(host: ChatCommandHost, answers: Array<string | null>) {
  const seen: Array<{
    title: string;
    labels: string[];
    hints: (string | undefined)[];
    values: string[];
    tones: (string | undefined)[];
    options: PickOptions | undefined;
  }> = [];
  let index = 0;
  host.pick = async (title, items, options) => {
    seen.push({
      title,
      labels: items.map((item) => item.label),
      hints: items.map((item) => item.hint),
      values: items.map((item) => item.value),
      tones: items.map((item) => item.tone),
      options,
    });
    return answers[index++] ?? null;
  };
  return seen;
}

const texts = (notices: Array<{ text: string }>) => notices.map((n) => n.text).join("\n");
const methods = (calls: CallRecord[]) => calls.map((call) => call.method);

function clock(at: number): string {
  const date = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

describe("/new：开新的一段，不打断当前那一段", () => {
  it("向注册表要一段新的（不要原地 `reset`），并带着一句话换屏过去", async () => {
    const { host, session, notices } = createHost();

    await runCommand("new", "/new", host);

    expect(host.newSession).toHaveBeenCalledTimes(1);
    expect(host.clearTranscript).not.toHaveBeenCalled();
    expect(host.exit).toHaveBeenCalledWith({
      load: { session_id: "conv-new" },
      notice: t("cmd.new.started"),
    });
    expect(notices).toEqual([]);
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
            sessionView({ id: "s-1", name: "新会话", name_source: "default", created_at: at }),
            sessionView({ id: "s-2", name: "交接存档", name_source: "handoff" }),
            sessionView({ id: "s-3", name: "自己起的名", name_source: "user" }),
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
        "session.list": () => ({
          sessions: [
            sessionView({ id: "sess-1", name: "会话一" }),
            sessionView({ id: "sess-2", name: "会话二", state: "working" }),
          ],
        }),
      },
      liveSessions: [
        {
          session_id: "sess-2",
          name: "会话二",
          state: "working",
          alive: true,
          errored: false,
          phaseText: "正在写回复",
          inboxPending: 2,
        },
      ],
    });
    const seen = capturePick(host, null);

    await runCommand("sessions", "/sessions", host);

    expect(calls).toEqual([
      { method: "session.list", verb: "query", params: { workspace_id: "ws-1" } },
    ]);
    expect(seen.hints[1]).toContain("正在写回复");
    expect(seen.hints[1]).toContain(t("cmd.sessions.inboxPending", { n: 2 }));
    expect(seen.hints[0]).not.toContain(t("cmd.sessions.working"));
    expect(seen.hints[0]).not.toContain(t("cmd.sessions.inboxPending", { n: 2 }));
    expect(seen.hints[0]).not.toContain(t("cmd.sessions.workspace", { name: "项目一" }));
  });

  it("不在本进程那一批里的行也带状态（行上的 alive / state / queued 就是「此刻」）", async () => {
    const { host } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({ id: "s-1", name: "在跑的那段", state: "working" }),
            sessionView({ id: "s-2", name: "等活的那段", state: "pending", queued: 2 }),
            sessionView({ id: "s-3", name: "闲着的那段", state: "idle" }),
            sessionView({ id: "s-4", name: "没起来的那段", alive: false }),
            sessionView({ id: "s-5", name: "正在交接的那段", state: "idle", handing_off: true }),
          ],
        }),
      },
    });
    const seen = capturePick(host, null);

    await runCommand("sessions", "/sessions", host);

    expect(seen.hints[0]).toContain(t("cmd.sessions.working"));
    expect(seen.hints[1]).toContain(t("cmd.sessions.queued"));
    expect(seen.hints[1]).toContain(t("cmd.sessions.inboxPending", { n: 2 }));
    expect(seen.hints[2]).toContain(t("cmd.sessions.idle"));
    expect(seen.hints[2]).not.toContain(t("cmd.sessions.dead"));
    expect(seen.hints[3]).toContain(t("cmd.sessions.dead"));
    expect(seen.hints[3]).not.toContain(t("cmd.sessions.idle"));
    expect(seen.hints[3]).not.toContain(t("cmd.sessions.inboxPending"));
    expect(seen.hints[4]).toContain(t("phase.handoff"));
    expect(seen.tones).toEqual([theme.running, theme.warn, theme.ok, theme.dim, theme.ok]);
  });

  it("列表每行左侧带状态颜色：死掉灰、报错红，其余按 state 取色，未知给淡灰", async () => {
    const { host } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({ id: "s-1", name: "在跑", state: "working" }),
            sessionView({ id: "s-2", name: "待处理", state: "pending" }),
            sessionView({ id: "s-3", name: "空闲", state: "idle" }),
            sessionView({ id: "s-4", name: "没了", state: "idle", alive: false }),
            sessionView({ id: "s-5", name: "未知" }),
            sessionView({ id: "s-6", name: "报错", state: "idle" }),
          ],
        }),
      },
      liveSessions: [
        {
          session_id: "s-6",
          name: "报错",
          state: "idle",
          alive: true,
          errored: true,
          phaseText: null,
          inboxPending: 0,
        },
      ],
    });
    const seen = capturePick(host, null);

    await runCommand("sessions", "/sessions", host);

    expect(seen.tones).toEqual([
      theme.running,
      theme.warn,
      theme.ok,
      theme.dim,
      theme.faint,
      theme.error,
    ]);
  });

  it("本地那一段带着 `phaseText` 就优先用它那句；不在本进程里的行退回通用的「处理中」", async () => {
    const { host } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({
              id: "sess-1",

              name: "本进程那段",
              state: "working",
            }),
            sessionView({
              id: "sess-2",

              name: "别处跑的那段",
              state: "working",
            }),
          ],
        }),
      },
      liveSessions: [
        {
          session_id: "sess-1",
          name: "本进程那段",
          state: "working",
          alive: true,
          errored: false,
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

              name: "本进程那段",
              state: "working",
              queued: 5,
            }),
            sessionView({
              id: "sess-2",

              name: "别处那段",
              state: "working",
              queued: 4,
            }),
          ],
        }),
      },
      liveSessions: [
        {
          session_id: "sess-1",
          name: "本进程那段",
          state: "working",
          alive: true,
          errored: false,
          phaseText: null,
          inboxPending: 2,
        },
      ],
    });
    const seen = capturePick(host, null);

    await runCommand("sessions", "/sessions", host);

    expect(seen.hints[0]).toContain(t("cmd.sessions.inboxPending", { n: 2 }));
    expect(seen.hints[0]).not.toContain(t("cmd.sessions.inboxPending", { n: 5 }));
    expect(seen.hints[1]).toContain(t("cmd.sessions.inboxPending", { n: 4 }));
  });

  it("默认选中当前这一段：把当前会话的 id 作为 `initialValue` 交给选择器", async () => {
    const { host, notices } = createHost();
    const seen = capturePick(host, "sess-1");

    await runCommand("sessions", "/sessions", host);

    expect(seen.options).toEqual({ initialValue: "sess-1" });
    expect(texts(notices)).toBe(t("cmd.sessions.already"));
    expect(host.exit).not.toHaveBeenCalled();
  });

  it("`a` 也一样：当前那一段排在哪儿都默认压在它上面", async () => {
    const { host } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({ id: "s-1", name: "一号", workspace_id: "ws-1" }),
            sessionView({ id: "sess-1", name: "当前那段", workspace_id: "ws-1" }),
          ],
        }),
      },
    });
    const seen = capturePick(host, null);

    await runCommand("sessions", "/sessions a", host);

    expect(seen.options).toEqual({ initialValue: "sess-1" });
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

    await runCommand("sessions", "/sessions", host);

    expect(seen.options?.initialValue).toBe("sess-1");
    expect(seen.values).not.toContain(seen.options?.initialValue);
  });

  it("`a`：一次不带项目的 `session.list` + 一次 `workspace.list`（只为取项目名），顺序照宿主给的", async () => {
    const { host, calls } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({ id: "s-1", name: "置顶的那段", workspace_id: "ws-1", pinned: true }),
            sessionView({ id: "s-2", name: "刚聊过的那段", workspace_id: "ws-2" }),
          ],
        }),
        "workspace.list": () => ({
          workspaces: [
            workspaceRow("ws-1", "/tmp/one", "项目一"),
            workspaceRow("ws-2", "/tmp/two", "项目二"),
          ],
        }),
      },
    });
    const seen = capturePick(host, null);

    await runCommand("sessions", "/sessions a", host);

    expect(calls.map((call) => `${call.method}:${JSON.stringify(call.params)}`)).toEqual([
      "session.list:{}",
      "workspace.list:{}",
    ]);
    expect(seen.labels).toEqual(["置顶的那段", "刚聊过的那段"]);
    expect(seen.hints[0]).toContain(t("cmd.sessions.pinned"));
    expect(seen.hints[0]).toContain(t("cmd.sessions.workspace", { name: "项目一" }));
    expect(seen.hints[1]).toContain(t("cmd.sessions.workspace", { name: "项目二" }));
  });

  it("选中即切：把选中那段交给重挂载（不碰任何会话的生死）", async () => {
    const { host, session, calls } = createHost();
    capturePick(host, "sess-2");

    await runCommand("sessions", "/sessions", host);

    expect(host.exit).toHaveBeenCalledWith({ load: { session_id: "sess-2" } });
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
      ["/sessions a", "cmd.sessions.noneAll"],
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

  it("死掉的那一段也在列表里（切过去只是看，要发话才会重新叫起来）", async () => {
    const { host } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({ id: "sess-1", name: "会话一" }),
            sessionView({ id: "sess-2", name: "会话二", alive: false }),
          ],
        }),
      },
      liveSessions: [
        {
          session_id: "sess-2",
          name: "会话二",
          state: null,
          alive: false,
          errored: false,
          phaseText: null,
          inboxPending: 3,
        },
      ],
    });
    const seen = capturePick(host, null);

    await runCommand("sessions", "/sessions", host);

    expect(seen.hints[1]).toContain(t("cmd.sessions.dead"));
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
    expect(seen.options).toBeUndefined();
  });

  it("撤回后重挂载：带上此刻的会话 id 与被撤回的内容，不带一份过时的消息表", async () => {
    const { host, session } = createHost();
    capturePick(host, "u-2");

    await runCommand("back", "/back", host);

    expect(session.rewind).toHaveBeenCalledWith("u-2");
    expect(host.exit).toHaveBeenCalledWith({
      restart: true,
      session_id: "sess-1",
      initialInput: "第二条",
      initialAssetIds: [],
      notice: t("cmd.back.done", { n: 2 }),
    });
  });

  it("带图的那条：素材按原顺序跟着回填一起交回输入框", async () => {
    const { host, session } = createHost({
      session: {
        messages: [
          {
            id: "u-1",
            created_at: 1,
            role: AgentNS.Role.User,
            content: [
              { type: "text", text: "看这两张" },
              { type: "image", asset_id: "a-1" },
              { type: "image", asset_id: "a-2" },
            ],
          },
        ],
      },
      routes: {},
    });
    session.rewind = vi.fn(async () => ({
      content: [
        { type: "text", text: "看这两张" },
        { type: "image", asset_id: "a-1" },
        { type: "image", asset_id: "a-2" },
      ] as AgentNS.MessageContent,
      removed: 1,
      asset_ids: ["a-1", "a-2"] as readonly string[],
    }));
    capturePick(host, "u-1");

    await runCommand("back", "/back", host);

    expect(host.exit).toHaveBeenCalledWith({
      restart: true,
      session_id: "sess-1",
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
        messages: [{ id: "a-1", created_at: 1, role: AgentNS.Role.Assistant, content: "答一" }],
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
      created_at: index,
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
      { method: "session.list", verb: "query", params: { workspace_id: "ws-1" } },
    ]);
    expect(seen.values).toEqual(["sess-1", "sess-2"]);
  });

  it("默认选中当前这一段：把当前会话的 id 作为 `initialValue` 交给选择器", async () => {
    for (const raw of ["/load", "/load a"]) {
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

  it("每行也带状态颜色：死掉灰、报错红，其余按 state 取色，没有 live 记录不标错", async () => {
    const { host } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({ id: "s-1", name: "一号", state: "working" }),
            sessionView({ id: "s-2", name: "二号", state: "pending" }),
            sessionView({ id: "s-3", name: "三号", state: "idle" }),
            sessionView({ id: "s-4", name: "四号", state: "idle", alive: false }),
            sessionView({ id: "s-5", name: "五号" }),
            sessionView({ id: "s-6", name: "六号", state: "idle" }),
          ],
        }),
      },
      liveSessions: [
        {
          session_id: "s-6",
          name: "六号",
          state: "idle",
          alive: true,
          errored: true,
          phaseText: null,
          inboxPending: 0,
        },
      ],
    });
    const seen = capturePick(host, null);

    await runCommand("load", "/load", host);

    expect(seen.tones).toEqual([
      theme.running,
      theme.warn,
      theme.ok,
      theme.dim,
      theme.faint,
      theme.error,
    ]);
  });

  it("`a`：一次不带项目的 `session.list` 就是全仓（宿主没有「全库列会话」这条口的年代过去了）", async () => {
    const { host, calls } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({ id: "s-1", name: "一号", workspace_id: "ws-1" }),
            sessionView({ id: "s-2", name: "二号", workspace_id: "ws-2" }),
          ],
        }),
      },
    });
    const seen = capturePick(host, null);

    await runCommand("load", "/load a", host);

    expect(calls.map((call) => `${call.method}:${JSON.stringify(call.params)}`)).toEqual([
      "session.list:{}",
    ]);
    expect(seen.hints).toEqual([
      t("cmd.load.hintAll", { workspace: "ws-1", id: "s-1" }),
      t("cmd.load.hintAll", { workspace: "ws-2", id: "s-2" }),
    ]);
  });

  it("`a` 但宿主上一条会话也没有：同样报「还没有会话」，不弹选择器", async () => {
    const { host, notices } = createHost({
      routes: {
        "session.list": () => ({ sessions: [] }),
        "workspace.list": () => ({ workspaces: [] }),
      },
    });
    const seen = capturePick(host, null);

    await runCommand("load", "/load a", host);

    expect(seen.title).toBe("");
    expect(notices.at(-1)).toEqual({ text: t("cmd.load.none"), tone: "error" });
  });

  it("不带 `a` 时只看这一段自己的项目（一次 session.list，不问 workspace.list）", async () => {
    const { host, calls } = createHost();

    await runCommand("load", "/load", host);

    expect(methods(calls)).toEqual(["session.list"]);
    expect(calls[0]!.params).toEqual({ workspace_id: "ws-1" });
  });

  it("选中后交给上层换会话（只给 id，消息与助手定义由新的会话自己取）", async () => {
    const { host } = createHost();
    capturePick(host, "sess-2");

    await runCommand("load", "/load", host);

    expect(host.exit).toHaveBeenCalledWith({ load: { session_id: "sess-2" } });
  });

  it("交接另起的那段存档会话出现在候选里（列表每次现问 `session.list`，不缓存）", async () => {
    const { host, calls } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({ id: "s-1", name: "现在的", name_source: "user" }),
            sessionView({ id: "s-2", name: "上一段", name_source: "handoff" }),
          ],
        }),
      },
    });
    const seen = capturePick(host, null);

    await runCommand("load", "/load", host);
    await runCommand("load", "/load", host);

    expect(seen.labels).toContain(t("cmd.sessions.archived", { name: "上一段" }));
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
      sessionView({ id: `s-${index}`, name: `会话 ${index}` }),
    );
    const { host } = createHost({ routes: { "session.list": () => ({ sessions }) } });
    const seen = capturePick(host, null);

    await runCommand("load", "/load", host);

    expect(seen.values).toHaveLength(60);
    expect(seen.title).toBe(t("cmd.load.titleReplacing"));
  });

  it("`a` 一样全量交上去，标题说清「所有工作区」", async () => {
    const sessions = Array.from({ length: 60 }, (_, index) =>
      sessionView({ id: `s-${index}`, name: `会话 ${index}` }),
    );
    const { host } = createHost({ routes: { "session.list": () => ({ sessions }) } });
    const seen = capturePick(host, null);

    await runCommand("load", "/load a", host);

    expect(seen.values).toHaveLength(60);
    expect(seen.title).toBe(t("cmd.load.titleAll"));
  });
});

describe("忙时禁用", () => {
  it("`/back` 处理中不可用：不弹选择器，一个 procedure 都不发", async () => {
    const { host, calls, notices } = createHost({
      session: {
        state: "working",
        messages: [{ id: "u-1", created_at: 1, role: AgentNS.Role.User, content: "第一句" }],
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
          messages: [{ id: "u-1", created_at: 1, role: AgentNS.Role.User, content: "第一句" }],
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
          messages: [{ id: "u-1", created_at: 1, role: AgentNS.Role.User, content: "第一句" }],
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

    expect(seen.values).toEqual(["ws-1"]);
    expect(texts(notices)).toContain(t("cmd.ws.switched", { name: "项目一", path: "/tmp/one" }));
  });
});

describe("/pin：仅生成 pinned 一个字段，顺序归宿主", () => {
  it("无参：交给宿主的翻转（`pin()` 不带参数），不先读一遍现状", async () => {
    const { host, session, calls } = createHost();

    await runCommand("pin", "/pin", host);

    expect(session.pin).toHaveBeenCalledWith(undefined);
    expect(calls).toEqual([]);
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

describe("/low：正文按低优先级投出", () => {
  it('`/low 内容`：`session.send` 收到（正文，`{ priority: "low" }`），宿主一条过程都不发', async () => {
    const { host, session, calls } = createHost();

    await runCommand("low", "/low 等一下再看这个", host);

    expect(session.send).toHaveBeenCalledTimes(1);
    expect(session.send).toHaveBeenCalledWith("等一下再看这个", { priority: "low" });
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

function effortRoutes(definition: AgentDefinition) {
  const config = configDoc({
    models: [
      modelDoc("m1", "模型一", { reasoning_levels: ["low", "high"] }),
      modelDoc("m2", "模型二"),
    ],
  });
  return {
    "config.get": () => ({ config }),
    "agents.get": () => ({ agent: definition }),
    "agents.update": () => ({ agent: definition }),
  };
}

describe("/model：三档作用级别各写各的那一层", () => {
  it("默认（会话级）：写会话行，不改定义也不改全局兜底", async () => {
    const { host, session, calls, notices } = createHost();

    await runCommand("model", "/model m2", host);

    expect(session.setModel).toHaveBeenCalledWith({ model_id: "m2" });
    expect(methods(calls).sort()).toEqual([
      "models.endpoints.list",
      "models.image_models.list",
      "models.text_models.list",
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

  it("--agent / -a：写助手定义，客户端不再自己刷这一段", async () => {
    const { host, session, calls } = createHost();

    await runCommand("model", "/model -a m2", host);

    expect(calls.filter((call) => call.method === "agents.update")).toEqual([
      {
        method: "agents.update",
        verb: "mutate",
        params: { agent_id: "default", change: { model_id: "m2" } },
      },
    ]);
    expect(session.setModel).not.toHaveBeenCalled();
    expect(session.reload).not.toHaveBeenCalled();
  });

  it("--global / -g：仅生成全局兜底（`default_model`），同样不刷这一段", async () => {
    const { host, session, calls } = createHost();

    await runCommand("model", "/model -g m2", host);

    expect(calls.filter((call) => call.method === "settings.set")).toEqual([
      {
        method: "settings.set",
        verb: "mutate",
        params: { key: "default_model", value: "m2" },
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
      "models.image_models.list",
      "models.text_models.list",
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
    expect(notices.at(-1)).toEqual({
      text: t("cmd.model.already", { scope: t("cmd.model.scope.session"), id: "m1" }),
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

    expect(session.setModel).toHaveBeenCalledWith({ model_id: "m2" });
  });
});

describe("/model：供应商没配密钥时先配，配不成就不切", () => {
  const noKeyRoutes = {
    "config.get": () => ({
      config: configDoc({
        endpoints: [endpointDoc({ api_key: "" })],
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

    expect(session.setModel).toHaveBeenCalledWith({ model_id: "m2" });
  });

  it("密钥本来就配好了：不问那一屏，直接切", async () => {
    const { host, session } = createHost();

    await runCommand("model", "/model m2", host);

    expect(host.ensureKey).not.toHaveBeenCalled();
    expect(session.setModel).toHaveBeenCalledWith({ model_id: "m2" });
  });
});

describe("/model -r：把所有与当前会话同模型的会话一并换掉", () => {
  const routesWith = (sessions: SessionView[]): Routes => ({
    "session.list": () => ({ sessions }),
    "session.setModel": (params) => ({
      session: sessionView({
        id: params.session_id as string,
        model_id: params.model_id as string,
      }),
    }),
  });

  it("只换 model_id 与当前会话相同的那几段，当前会话走会话自己的那一条", async () => {
    const { host, session, calls, notices } = createHost({
      routes: routesWith([
        sessionView({ id: "sess-1", model_id: "m1", alive: true, state: "idle" }),
        sessionView({ id: "sess-2", model_id: "m1", alive: true, state: "idle" }),
        sessionView({ id: "sess-3", model_id: "m2", alive: true, state: "idle" }),
      ]),
    });

    await runCommand("model", "/model -r m2", host);

    expect(session.setModel).toHaveBeenCalledWith({ model_id: "m2" });
    expect(
      calls.filter((call) => call.method === "session.setModel").map((call) => call.params),
    ).toEqual([{ session_id: "sess-2", model_id: "m2" }]);
    expect(notices.at(-1)).toEqual({
      text: t("cmd.model.replaced", { n: 2, name: "模型二", id: "m2" }),
      tone: "info",
    });
  });

  it("正在运行的那些不切，回执里说清跳过了几个", async () => {
    const { host, session, calls, notices } = createHost({
      routes: routesWith([
        sessionView({ id: "sess-1", model_id: "m1", alive: true, state: "working" }),
        sessionView({ id: "sess-2", model_id: "m1", alive: true, state: "idle" }),
        sessionView({ id: "sess-3", model_id: "m1", alive: false }),
      ]),
    });

    await runCommand("model", "/model -r m2", host);

    expect(session.setModel).not.toHaveBeenCalled();
    expect(
      calls.filter((call) => call.method === "session.setModel").map((call) => call.params),
    ).toEqual([
      { session_id: "sess-2", model_id: "m2" },
      { session_id: "sess-3", model_id: "m2" },
    ]);
    expect(notices.at(-1)).toEqual({
      text: t("cmd.model.replacedSkipped", {
        n: 2,
        skipped: 1,
        name: "模型二",
        id: "m2",
      }),
      tone: "info",
    });
  });

  it("目标就是当前模型：一个字节都不写", async () => {
    const { host, session, calls, notices } = createHost({
      routes: routesWith([sessionView({ id: "sess-1", model_id: "m1", alive: true })]),
    });

    await runCommand("model", "/model -r m1", host);

    expect(session.setModel).not.toHaveBeenCalled();
    expect(calls.some((call) => call.verb === "mutate")).toBe(false);
    expect(notices.at(-1)).toEqual({
      text: t("cmd.model.allAlready", { name: "模型一", id: "m1" }),
      tone: "info",
    });
  });

  it("不带模型 id：选择器的标题标明这是同模型会话那一档，选完才批量落地", async () => {
    const { host, session } = createHost({
      routes: routesWith([
        sessionView({ id: "sess-1", model_id: "m1", alive: true, state: "idle" }),
        sessionView({ id: "sess-2", model_id: "m1", alive: true, state: "idle" }),
      ]),
    });
    const seen = capturePicks(host, ["ep-main", "m2"]);

    await runCommand("model", "/model -r", host);

    expect(seen[0]!.title).toContain(t("cmd.model.scope.matching"));
    expect(session.setModel).toHaveBeenCalledWith({ model_id: "m2" });
  });
});

describe("/think：会话行与助手定义两个作用级别", () => {
  it("默认写会话行（那一条过程只带档位那一格）", async () => {
    const { host, session, calls } = createHost({ routes: effortRoutes(agentDoc()) });

    await runCommand("think", "/think high", host);

    expect(session.setModel).toHaveBeenCalledWith({ reasoning_level: "high" });
    expect(calls.some((call) => call.method === "agents.update")).toBe(false);
  });

  it("`/think default`：会话行写 null（回到助手定义上那份）", async () => {
    const { host, session } = createHost({
      session: { reasoning_level: "low" },
      routes: effortRoutes(agentDoc()),
    });

    await runCommand("think", "/think default", host);

    expect(session.setModel).toHaveBeenCalledWith({ reasoning_level: null });
  });

  it("-a / --agent：写助手定义，客户端不再自己刷这一段", async () => {
    const { host, session, calls } = createHost({ routes: effortRoutes(agentDoc()) });

    await runCommand("think", "/think -a high", host);

    expect(calls.filter((call) => call.method === "agents.update")).toEqual([
      {
        method: "agents.update",
        verb: "mutate",
        params: { agent_id: "default", change: { model_params: { reasoning_level: "high" } } },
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
      session: { model_id: "m2" },
      routes: effortRoutes(agentDoc({ model_id: "m2" })),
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
      session: { reasoning_level: "high" },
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

  it("-a 选中「清掉」：写 `model_params` 的空表", async () => {
    const { host, calls } = createHost({
      routes: effortRoutes(agentDoc({ model_params: { reasoning_level: "high" } })),
    });
    capturePicks(host, ["__clear__"]);

    await runCommand("think", "/think -a", host);

    expect(calls.filter((call) => call.method === "agents.update")).toEqual([
      {
        method: "agents.update",
        verb: "mutate",
        params: { agent_id: "default", change: { model_params: {} } },
      },
    ]);
  });

  it("-a 的「清掉」在手写参数上也算真改动（参数还在，只是凑不成一档）", async () => {
    const { host, calls } = createHost({
      routes: effortRoutes(
        agentDoc({ model_params: { reasoning_level: "low", temperature: 0.3 } }),
      ),
    });
    capturePicks(host, ["__clear__"]);

    await runCommand("think", "/think -a", host);

    expect(calls.some((call) => call.method === "agents.update")).toBe(true);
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

    expect(session.setModel).toHaveBeenCalledWith({ reasoning_level: "high" });
  });
});

describe("/agent：选「以后的会话用哪个助手定义」（写默认助手定义）", () => {
  it("选中之后仅生成 default_agent 这一个字段", async () => {
    const { host, calls } = createHost({
      routes: {
        "agents.list": () => ({
          agents: [
            agentDoc({ id: "default", name: "默认 Agent" }),
            agentDoc({ id: "writer", name: "写作 Agent" }),
          ],
        }),
      },
    });
    capturePick(host, "writer");

    await runCommand("agent", "/agent", host);

    expect(calls.filter((call) => call.method === "settings.set")).toEqual([
      { method: "settings.set", verb: "mutate", params: { key: "default_agent", value: "writer" } },
    ]);
  });

  it("当前会话已使用该助手：补一句「已在该助手」，不重挂载", async () => {
    const { host, notices } = createHost();

    await runCommand("agent", "/agent default", host);

    expect(notices.at(-1)?.text).toContain(t("cmd.agent.alreadyOn", { summary: "" }).trim());
  });

  it("没有主助手定义：报错并指路 /config", async () => {
    const { host, notices } = createHost({
      routes: { "agents.list": () => ({ agents: [] }) },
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
      { method: "mcp.servers.list", verb: "query", params: { workspace_id: "ws-1" } },
    ]);
    expect(host.openWizard).toHaveBeenCalledWith({ kind: "mcp", scope: "workspace" });
  });

  it("项目层为空时默认进用户层（user）", async () => {
    const { host } = createHost({
      routes: {
        "mcp.servers.list": () => ({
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

  it("宿主没有这一条过程（没装 mcp 那一颗）：那句话说上屏，向导不弹", async () => {
    const { host, notices } = createHost({
      routes: {
        "mcp.servers.list": () => {
          throw hostError(
            "这台宿主上没有「mcp.servers.list」这一条过程：宿主那一侧没装 mcp 那一颗插件",
            "procedure-missing",
            "not-found",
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
          error:
            "[procedure-missing]：这台宿主上没有「mcp.servers.list」这一条过程：宿主那一侧没装 mcp 那一颗插件",
        }),
        tone: "error",
      },
    ]);
  });
});

describe("/lang：语言是用户的属性，不是连接的属性", () => {
  afterEach(() => {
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
      routes: {
        "settings.set": () => ({
          setting: settingRows({ language: "fr" }).find((row) => row.key === "language")!,
        }),
      },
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
        messages: [{ id: "a-1", created_at: 1, role: AgentNS.Role.Assistant, content: "答一" }],
      },
    });

    await runCommand("handoff", "/handoff", host);

    expect(session.handoffStart).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({ text: t("cmd.handoff.empty"), tone: "error" });
  });
});

describe("/help：说明就是命令表里的本地词条", () => {
  it("一次宿主调用都不发，按分组逐条印用法与说明", async () => {
    const { host, notices, calls } = createHost();

    await runCommand("help", "/help", host);

    expect(calls).toEqual([]);
    const text = texts(notices);
    expect(text).toContain(t("cmd.help.title"));
    expect(text).toContain(t("cmd.new.desc"));
    expect(text).toMatch(/\/back \/revert/);
    expect(text).toContain(t("cmd.group.session"));
    expect(text).toContain(t("cmd.group.other"));
    expect(text).toContain(t("cmd.help.footer"));
    expect(text).toContain(t("cmd.model.syntax"));
  });

  it("`/help <命令>` 印这一条的用法、说明、别名与属性；别名也认", async () => {
    const { host, notices, calls } = createHost();

    await runCommand("help", "/help model", host);

    expect(calls).toEqual([]);
    const text = texts(notices);
    expect(text).toContain(t("cmd.help.usage", { usage: `/model ${t("cmd.model.syntax")}` }));
    expect(text).toContain(t("cmd.model.desc"));
    expect(text).toContain(t("cmd.model.help").split("\n")[0]!);
    expect(text).toContain(t("cmd.help.needsIdle"));
    expect(text).not.toContain(t("cmd.help.footer"));

    await runCommand("help", "/help effort", host);
    expect(texts(notices)).toContain(t("cmd.help.aliases", { list: "/effort" }));
  });

  it("`/help <未知>` 报未知命令（错误调）", async () => {
    const { host, notices } = createHost();

    await runCommand("help", "/help zzz", host);

    expect(notices.at(-1)).toEqual({ text: t("cmd.unknown", { cmd: "zzz" }), tone: "error" });
  });

  it("按宿主的模块快照印：没装 handoff 那一颗时不印 /handoff，/mcp 照样在", async () => {
    const { host, notices } = createHost({ modules: ["mcp"] });

    await runCommand("help", "/help", host);

    const text = texts(notices);
    expect(text).toMatch(/\/mcp/);
    expect(text).not.toMatch(/\/handoff/);
    expect(text).not.toMatch(/\/migrate/);
    expect(text).toMatch(/\/help/);
    expect(text).toMatch(/\/new/);
  });
});

describe("/version：客户端内联的那一版 + 宿主那一份读数", () => {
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
        not_refreshed: [
          { workspace_id: "ws-2", cwd: "/tmp/two", live: true },
          { workspace_id: "ws-3", cwd: "/tmp/three", live: false },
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
        reread: { models: false, agents: true },
        errors: [{ stage: "models" as const, reason }],
      }),
    );

    await runCommand("reload", "/reload", host);

    const text = texts(notices);
    expect(text).toContain(t("cmd.reload.done"));
    expect(text).toContain(t("cmd.reload.errors", { reasons: reason }));
    expect(text.split("\n")).toHaveLength(2);
  });

  it("两份都没读成：两条原因各说各的，不折成一句", async () => {
    const { host, session, notices } = createHost();
    const reasons = ["config.json 解不开：Unexpected token", "agents 目录读不了：EACCES"];
    session.reload = vi.fn(async () =>
      reloadReport({
        reread: { models: false, agents: false },
        errors: [
          { stage: "models" as const, reason: reasons[0]! },
          { stage: "agents" as const, reason: reasons[1]! },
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
        hostFrame("宿主返回的数据不符合契约，这是宿主自己的问题：0.name_source: Invalid option", {
          hostCode: "output_invalid",
          path: "session.list",
          original: '0.name_source: Invalid option: expected one of "openai"',
          errorName: "ZodError",
          issues: ["0.name_source: Invalid option"],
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
      expect(text).toContain('0.name_source: Invalid option: expected one of "openai"');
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
    rmSync(join(pathsFor(zen.dir).generationDir, "cli"), { recursive: true, force: true });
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
        "workspace.list": () => ({
          workspaces: [
            workspaceRow("ws-1", "/tmp/one", "项目一"),
            workspaceRow("ws-2", "/tmp/two", "项目二"),
          ],
        }),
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
        routes: { "workspace.list": () => ({ workspaces: [] }) },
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
    "workspace.list": () => ({ workspaces: [workspaceRow("ws-1", "/tmp/one", "项目一")] }),
    "session.list": () => ({
      sessions: [
        sessionView({ id: "sess-1", workspace_id: "ws-1" }),
        sessionView({ id: "s-2", workspace_id: "ws-1" }),
      ],
    }),
    "workspace.remove": () => ({ sessions: ["sess-1", "s-2"], message_count: 4, inbox_count: 0 }),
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
        "workspace.list": () => ({
          workspaces: [
            workspaceRow("ws-2", "/tmp/two", "项目二"),
            workspaceRow("ws-1", "/tmp/one", "项目一"),
          ],
        }),
        "session.list": () => ({ sessions: [sessionView({ id: "sess-1", workspace_id: "ws-1" })] }),
        "workspace.remove": () => ({ sessions: ["s-x"], messages: 1, inbox: 0 }),
      },
      session: { view: sessionView({ id: "sess-1", workspace_id: "ws-1" }) },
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
          sessions: [sessionView({ id: "s-other", workspace_id: "ws-2" })],
        }),
        "workspace.remove": () => ({ sessions: ["sess-1"], messages: 2, inbox: 0 }),
      },
    });
    capturePick(host, "yes");

    await runCommand("ws", "/ws delete 项目一", host);

    expect(host.exit).toHaveBeenCalledWith({
      load: { session_id: "s-other" },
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
          sessions: [sessionView({ id: "s-2", name: "剩下的那段" })],
        }),
      },
    });

    await moveAfterGone(
      { client: host.client, notice: host.notice, exit: host.exit },
      {
        gone: ["sess-1"],
        scope: { workspace_id: "ws-1" },
        notice: "已删除",
        emptyHint: "没有别的会话了",
        whenEmpty: "stay",
      },
    );

    expect(host.exit).toHaveBeenCalledWith({
      load: { session_id: "s-2" },
      notice: `已删除\n${t("cmd.delete.switched", { name: "剩下的那段" })}`,
    });
    expect(notices).toEqual([]);
  });

  it("同项目里没有其他会话了：回连接屏，并说清可以用 /new 开一段", async () => {
    const { host } = createHost({
      routes: { "session.list": () => ({ sessions: [] }) },
    });

    await moveAfterGone(
      { client: host.client, notice: host.notice, exit: host.exit },
      {
        gone: ["sess-1"],
        scope: { workspace_id: "ws-1" },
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
      { client: host.client, notice: host.notice, exit: host.exit },
      {
        gone: ["sess-1"],
        scope: { workspace_id: "ws-1" },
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
            sessionView({ id: "s-1", name: "没删掉的" }),
            sessionView({ id: "s-2", name: "也在" }),
          ],
        }),
      },
    });

    await moveAfterGone(
      { client: host.client, notice: host.notice, exit: host.exit },
      {
        gone: ["s-1"],
        scope: "anywhere",
        notice: "已删除",
        emptyHint: "没有别的会话了",
        whenEmpty: "connect",
      },
    );

    expect(methods(calls)).toEqual(["session.list"]);
    expect(calls[0]!.params).toEqual({});
    expect(host.exit).toHaveBeenCalledWith({
      load: { session_id: "s-2" },
      notice: `已删除\n${t("cmd.delete.switched", { name: "也在" })}`,
    });
  });
});

describe("/kill：先摆代价、再关那一段、不换屏", () => {
  it("不带参数 = 关当前这一段：代价说清排队区几条会作废，并且只调 `session.close`", async () => {
    const { host, session, calls, notices } = createHost({
      session: { alive: true, inboxPending: 3 },
    });
    const seen = capturePick(host, "yes");

    await runCommand("kill", "/kill", host);

    expect(seen.title).toBe(t("cmd.kill.title", { name: "第一段", pending: 3 }));
    expect(calls).toEqual([
      { method: "session.close", verb: "mutate", params: { session_id: "sess-1" } },
    ]);
    expect(host.dropSession).toHaveBeenCalledWith("sess-1");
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
    expect(host.dropSession).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({ text: t("cmd.kill.cancelled"), tone: "info" });
  });

  it("带 id 前缀：认得出是哪一段，关的是那一段（不是当前这一段）", async () => {
    const { host, calls } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({ id: "sess-1" }),
            sessionView({ id: "kill-me-001", name: "要停的" }),
          ],
        }),
      },
    });
    capturePick(host, "yes");

    await runCommand("kill", "/kill kill-me", host);

    expect(calls.filter((call) => call.verb === "mutate")).toEqual([
      { method: "session.close", verb: "mutate", params: { session_id: "kill-me-001" } },
    ]);
    expect(host.dropSession).toHaveBeenCalledWith("kill-me-001");
  });

  it("带名字也认，代价从 `session.open` 那份快照里现数（本进程没挂着那一段）", async () => {
    const { host, calls } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({ id: "sess-1" }),
            sessionView({ id: "other-1", name: "别的那段" }),
          ],
        }),
        "session.open": () => ({
          session: sessionView({ id: "other-1", name: "别的那段" }),
          messages: [],
          inbox: [
            { message_id: "m-1", created_at: 1, priority: "high", content: "压着的" },
            { message_id: "m-2", created_at: 2, priority: "high", content: "也压着" },
          ],
        }),
      },
    });
    const seen = capturePick(host, null);

    await runCommand("kill", "/kill 别的那段", host);

    expect(seen.title).toBe(t("cmd.kill.title", { name: "别的那段", pending: 2 }));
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
            sessionView({ id: "sess-1", name: "会话一" }),
            sessionView({ id: "dead-aaa11111" }),
            sessionView({ id: "dead-bbb22222" }),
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
    session.cost = vi.fn(async () => ({ message_count: 7, asset_count: 2 }));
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
      routes: { "session.list": () => ({ sessions: [] }) },
    });
    session.cost = vi.fn(async () => ({ message_count: 3, asset_count: 1 }));
    session.remove = vi.fn(async () => ({
      message_count: 4,
      asset_count: 2,
      inbox_count: 1,
      session_count: 1,
    }));
    capturePick(host, "yes");

    await runCommand("delete", "/delete", host);

    expect(texts(notices)).toContain(t("cmd.delete.done", { messages: 4, assets: 2 }));
  });

  it("删完之后换到同一个项目里最近的那一段（宿主已排好序，这里只取第一条）", async () => {
    const { host, session } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [
            sessionView({ id: "s-2", name: "最近的" }),
            sessionView({ id: "s-3", name: "更早的" }),
          ],
        }),
      },
    });
    session.remove = vi.fn(async () => ({
      message_count: 3,
      asset_count: 1,
      inbox_count: 0,
      session_count: 1,
    }));
    capturePick(host, "yes");

    await runCommand("delete", "/delete", host);

    expect(host.exit).toHaveBeenCalledWith({
      load: { session_id: "s-2" },
      notice: expect.stringContaining(t("cmd.delete.switched", { name: "最近的" })),
    });
  });

  it("删成功之后先把这一段从本进程的登记里摘掉，再换屏", async () => {
    const { host, session } = createHost({
      routes: {
        "session.list": () => ({
          sessions: [sessionView({ id: "s-2", name: "剩下的那段" })],
        }),
      },
    });
    session.remove = vi.fn(async () => ({
      message_count: 3,
      asset_count: 1,
      inbox_count: 0,
      session_count: 1,
    }));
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
    session.remove = vi.fn(async () => ({
      message_count: 3,
      asset_count: 1,
      inbox_count: 0,
      session_count: 1,
    }));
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
    session.remove = vi.fn(async () => ({
      message_count: 3,
      asset_count: 1,
      inbox_count: 0,
      session_count: 1,
    }));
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
      { method: "settings.set", verb: "mutate", params: { key: "view_mode", value: "brief" } },
    ]);
    expect(notices.at(-1)).toEqual({ text: t("cmd.brief.brief"), tone: "info" });

    await runCommand("brief", "/brief", host);

    expect(host.toggleViewMode).toHaveBeenCalledTimes(2);
    expect(calls.filter((call) => call.method === "settings.set")).toEqual([
      { method: "settings.set", verb: "mutate", params: { key: "view_mode", value: "brief" } },
      { method: "settings.set", verb: "mutate", params: { key: "view_mode", value: "detailed" } },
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
      { method: "settings.set", verb: "mutate", params: { key: "view_mode", value: "brief" } },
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
    session.retitle = vi.fn(async () => ({ name: "报表明细", name_source: "auto" as const }));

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

describe("/delete-history：按天数与主/子清掉过期会话", () => {
  const DAY = 86_400_000;
  const ago = (days: number) => Date.now() - days * DAY;
  const routesFor = (sessions: SessionView[]): Routes => ({
    "session.list": () => ({ sessions }),
    "session.delete": (params) => ({
      message_count: 2,
      asset_count: 1,
      inbox_count: 0,
      session_count: 1,
      deleted: params.session_id,
    }),
  });
  const deletedIds = (calls: CallRecord[]): string[] =>
    calls
      .filter((call) => call.method === "session.delete")
      .map((call) => String(call.params.session_id));

  it("不带参数：只清三天前的子会话，主会话与近期的子会话都不动", async () => {
    const { host, calls, notices } = createHost({
      routes: routesFor([
        sessionView({ id: "s-root-old", created_at: ago(10) }),
        sessionView({ id: "s-root-new", created_at: ago(1) }),
        sessionView({ id: "s-child-old", lineage: "s-root-old", created_at: ago(5) }),
        sessionView({ id: "s-child-new", lineage: "s-root-old", created_at: ago(1) }),
      ]),
    });
    capturePick(host, "yes");

    await runCommand("delete-history", "/delete-history", host);

    expect(deletedIds(calls)).toEqual(["s-child-old"]);
    expect(texts(notices)).toContain(
      t("cmd.deleteHistory.done", { sessions: 1, messages: 2, assets: 1 }),
    );
    expect(host.dropSession).toHaveBeenCalledWith("s-child-old");
    expect(host.exit).not.toHaveBeenCalled();
  });

  it("天数与标记：`7 m` 只清七天前的主会话，`sm` 两种都清，`ms` 同理", async () => {
    const sessions = [
      sessionView({ id: "s-root-old", created_at: ago(10) }),
      sessionView({ id: "s-root-new", created_at: ago(4) }),
      sessionView({ id: "s-child-old", lineage: "s-root-old", created_at: ago(10) }),
      sessionView({ id: "s-child-new", lineage: "s-root-old", created_at: ago(4) }),
    ];

    const mainOnly = createHost({ routes: routesFor(sessions) });
    capturePick(mainOnly.host, "yes");
    await runCommand("delete-history", "/delete-history 7 m", mainOnly.host);
    expect(deletedIds(mainOnly.calls)).toEqual(["s-root-old"]);

    const both = createHost({ routes: routesFor(sessions) });
    capturePick(both.host, "yes");
    await runCommand("delete-history", "/delete-history 7 sm", both.host);
    expect(deletedIds(both.calls)).toEqual(["s-root-old", "s-child-old"]);

    const reversed = createHost({ routes: routesFor(sessions) });
    capturePick(reversed.host, "yes");
    await runCommand("delete-history", "/delete-history 7 ms", reversed.host);
    expect(deletedIds(reversed.calls)).toEqual(["s-root-old", "s-child-old"]);
  });

  it("确认之前一次删除都没有；选「否」只说一句", async () => {
    const { host, calls, notices } = createHost({
      routes: routesFor([sessionView({ id: "s-child-old", lineage: "s-root", created_at: ago(5) })]),
    });
    capturePick(host, "no");

    await runCommand("delete-history", "/delete-history", host);

    expect(deletedIds(calls)).toEqual([]);
    expect(notices.at(-1)).toEqual({ text: t("cmd.deleteHistory.cancelled"), tone: "info" });
  });

  it("认不出的参数：回显它并指路，一条会话过程都不发", async () => {
    const { host, calls, notices } = createHost();
    await runCommand("delete-history", "/delete-history weeks", host);
    expect(calls).toEqual([]);
    expect(notices.at(-1)).toEqual({
      text: t("cmd.deleteHistory.badArg", { arg: "weeks" }),
      tone: "error",
    });
  });

  it("没有符合范围的会话：说一句，不问确认也不删", async () => {
    const { host, calls, notices } = createHost({
      routes: routesFor([sessionView({ id: "s-child-new", lineage: "s-root", created_at: ago(1) })]),
    });
    const seen = capturePick(host, "yes");

    await runCommand("delete-history", "/delete-history 9", host);

    expect(seen.title).toBe("");
    expect(deletedIds(calls)).toEqual([]);
    expect(notices.at(-1)).toEqual({
      text: t("cmd.deleteHistory.nothing", { days: 9 }),
      tone: "info",
    });
  });

  it("清掉了当前会话：摘掉登记后换到宿主上剩下的会话", async () => {
    const { host, calls } = createHost({
      routes: routesFor([
        sessionView({ id: "sess-1", name: "当前这段", created_at: ago(5) }),
        sessionView({ id: "s-other", name: "剩下的这段", created_at: ago(1) }),
      ]),
    });
    capturePick(host, "yes");

    await runCommand("delete-history", "/delete-history 3 sm", host);

    expect(deletedIds(calls)).toEqual(["sess-1"]);
    expect(host.dropSession).toHaveBeenCalledWith("sess-1");
    expect(host.exit).toHaveBeenCalledWith({
      load: { session_id: "s-other" },
      notice: expect.stringContaining(t("cmd.delete.switched", { name: "剩下的这段" })),
    });
  });
});

describe("/gc：立即回收空闲的非主子会话", () => {
  it("调 `session.gc`，把回收数报出来", async () => {
    const { host, calls, notices } = createHost({ routes: { "session.gc": () => ({ reclaimed: 3 }) } });

    await runCommand("gc", "/gc", host);

    expect(methods(calls)).toEqual(["session.gc"]);
    expect(notices.at(-1)).toEqual({ text: t("cmd.gc.done", { count: 3 }), tone: "info" });
  });

  it("一个也没回收时说一句", async () => {
    const { host, notices } = createHost({ routes: { "session.gc": () => ({ reclaimed: 0 }) } });

    await runCommand("gc", "/gc", host);

    expect(notices.at(-1)).toEqual({ text: t("cmd.gc.none"), tone: "info" });
  });

  it("带参数：只给用法，一条宿主过程都不发", async () => {
    const { host, calls, notices } = createHost();

    await runCommand("gc", "/gc 5", host);

    expect(calls).toEqual([]);
    expect(notices.at(-1)).toEqual({ text: t("cmd.gc.usage"), tone: "error" });
  });
});

describe("/auto-handoff：设置当前会话的自动交接开关", () => {
  it("给取值：直接设，并报出新的档", async () => {
    const { host, session, notices } = createHost({
      session: { view: sessionView({ auto_handoff: "off" }) },
    });

    await runCommand("auto-handoff", "/auto-handoff smart", host);

    expect(session.setAutoHandoff).toHaveBeenCalledWith("smart");
    expect(notices.at(-1)).toEqual({
      text: t("cmd.autoHandoff.done", { mode: t("cmd.autoHandoff.smart") }),
      tone: "info",
    });
  });

  it("不带参数：弹出三档选择，初值是当前开关，选完设上", async () => {
    const { host, session } = createHost({
      session: { view: sessionView({ auto_handoff: "on" }) },
    });
    const seen = capturePick(host, "off");

    await runCommand("auto-handoff", "/auto-handoff", host);

    expect(seen.title).toBe(t("cmd.autoHandoff.title"));
    expect(seen.values).toEqual(["off", "on", "smart"]);
    expect(seen.hints).toEqual([
      t("cmd.autoHandoff.offHint"),
      t("cmd.autoHandoff.onHint"),
      t("cmd.autoHandoff.smartHint"),
    ]);
    expect(seen.options?.initialValue).toBe("on");
    expect(session.setAutoHandoff).toHaveBeenCalledWith("off");
  });

  it("选择取消：不改开关", async () => {
    const { host, session, notices } = createHost();
    capturePick(host, null);

    await runCommand("auto-handoff", "/auto-handoff", host);

    expect(session.setAutoHandoff).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({ text: t("cmd.autoHandoff.cancelled"), tone: "info" });
  });

  it("未知取值：回显它并给出可选值，不改开关", async () => {
    const { host, session, notices } = createHost();

    await runCommand("auto-handoff", "/auto-handoff maybe", host);

    expect(session.setAutoHandoff).not.toHaveBeenCalled();
    expect(notices.at(-1)).toEqual({
      text: t("cmd.autoHandoff.unknown", { value: "maybe" }),
      tone: "error",
    });
  });
});
