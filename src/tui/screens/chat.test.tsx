import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathsFor } from "@ai-zen/agents-sdk";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, waitUntilRenderFlush } from "../../test-support/ink.js";
import { AgentNS } from "@ai-zen/agents-core";
import type { SessionUpdate } from "@ai-zen/agents-sdk";
import type { HostHandles } from "../../server-client/index.js";
import {
  fakeHost,
  noticeRow,
  sessionRow,
  type FakeFormRow,
  type FakeHost,
  type FakeSessionRow,
} from "../../test-support/fake-connection.js";
import { useTempAiZenDir } from "../../test-support/temp-dir.js";
import { DEFAULT_LOCALE, setLocale, t } from "../../i18n/index.js";
import { SessionRegistry } from "../../sessions-registry.js";
import { recallSession, rememberSession } from "../../workspace.js";
import { matchCommandHints } from "../../commands/registry.js";
import type { CommandClient } from "../../commands/types.js";
import type { ClipboardImage, readClipboardText } from "../../clipboard.js";

type ClipboardTextResult = Awaited<ReturnType<typeof readClipboardText>>;
import { Chat, type ChatDeps, type ChatScreenProps } from "./chat.js";
import { publishFatalNotice } from "../fatal-notices.js";
import { cachedMessageToLines, messageToLines } from "./messages-view.js";
import { benchClock, until as benchUntil, type BenchClock } from "../../test-support/clock.js";
import { settingRows } from "../../test-support/settings.js";
import { fakeClient } from "../../test-support/fake-client.js";
import { hostError } from "../../test-support/host-error.js";
import { ansiCells, withAnsiColors } from "../../test-support/ansi.js";
import { chatInputWidth } from "./input.js";
import { applyThemePreference, setDetectedTheme, syntax, theme } from "../../theme.js";

const zen = useTempAiZenDir("aiz-chat-test-");

const clipboardMock = vi.hoisted(() => ({
  image: { kind: "none" } as {
    kind: string;
    image?: ClipboardImage;
    bytes?: number;
  },
  text: { kind: "unavailable" } as ClipboardTextResult,
  maxBytes: 0,
}));

const chatClock: BenchClock = { now: benchClock.now, wait: () => waitUntilRenderFlush() };

const waitFor = (predicate: () => boolean, ms = 10_000): Promise<void> =>
  benchUntil(predicate, predicate.toString(), ms, 1, chatClock);

const rowOf = (frame: string, needle: string) =>
  frame.split("\n").findIndex((row) => row.includes(needle));

const inputRowOf = (frame: string): number => rowOf(frame, MODEL_NAME) - 1;

const inputLineOf = (frame: string): string => frame.split("\n")[inputRowOf(frame)] ?? "";

const normalised = (frame: string): string => frame.replace(/\u00a0/g, " ");

const countOf = (frame: string, needle: string): number => frame.split(needle).length - 1;

const waitUntilEditable = async (
  stdin: { write: (data: string) => void },
  lastFrame: () => string | undefined,
) => {
  await waitReady(lastFrame);
  await waitFor(() => rowOf(lastFrame() ?? "", MODEL_NAME) >= 0);
  for (let attempt = 0; attempt < 30; attempt++) {
    stdin.write("z");
    for (let spin = 0; spin < 12; spin++) {
      await waitUntilRenderFlush();
      if (inputLineOf(lastFrame() ?? "").includes("z")) {
        stdin.write("\u007f");
        await waitUntilRenderFlush();
        return;
      }
    }
  }
};

const MODEL_ID = "test-model";
const MODEL_NAME = "测试模型";

function configDoc(overrides: Record<string, unknown> = {}) {
  return {
    endpoints: [
      { id: "ep-1", name: "端点一", base_url: "https://example.test/v1", api_key: "sk-x" },
    ],
    models: [
      {
        id: MODEL_ID,
        name: MODEL_NAME,
        endpoint_id: "ep-1",
        family: "deepseek-chat",
        default_params: {},
      },
    ],
    image_models: [],
    default_model: MODEL_ID,
    default_agent: "default",
    ...overrides,
  };
}

function definitionDoc(id = "default") {
  return {
    id,
    name: "Default",
    messages: [],
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  };
}

interface CommandCall {
  readonly method: string;
  readonly verb: "query" | "mutate";
  readonly params: Record<string, unknown>;
}

function fakeCommandApi(
  routes: Record<string, (params: Record<string, unknown>) => unknown>,
  calls: CommandCall[],
): CommandClient {
  const send = async (method: string, verb: "query" | "mutate", input: unknown) => {
    const params = { ...((input ?? {}) as Record<string, unknown>) };
    calls.push({ method, verb, params });
    const route = routes[method];
    if (!route) throw new Error(`用例没给 ${method} 打桩`);
    return route(params);
  };
  const { client } = fakeClient((procedure, verb, input) =>
    verb === "subscribe" ? undefined : send(procedure, verb, input),
  );
  return client as CommandClient;
}

interface RigOptions {
  row?: Partial<FakeSessionRow>;
  sessions?: readonly FakeSessionRow[];
  reply?: (procedure: string, params: unknown) => unknown;
  config?: Record<string, unknown>;
  settings?: Record<string, unknown>;
}

interface Rig {
  readonly host: FakeHost;
  readonly handles: HostHandles;
  readonly sessions: SessionRegistry;
  readonly commandApi: CommandClient;
  readonly commandCalls: CommandCall[];
  readonly session_id: string;
  readonly emit: (update: SessionUpdate) => void;
  readonly procedures: () => string[];
  readonly lastParams: (procedure: string) => unknown;
}

function makeRig(options: RigOptions = {}): Rig {
  const sessions = options.sessions ?? [sessionRow("sess-1", options.row ?? {})];
  const config = options.config ?? configDoc();
  const settings = options.settings ?? { default_model: MODEL_ID, default_agent: "default" };
  const host = fakeHost({
    sessions,
    reply: (procedure, params) => {
      const fromTest = options.reply?.(procedure, params);
      if (fromTest !== undefined) return fromTest;
      switch (procedure) {
        case "models.endpoints.list":
          return { endpoints: config.endpoints };
        case "models.text_models.list":
          return { text_models: config.models };
        case "models.image_models.list":
          return { image_models: config.image_models };
        case "settings.get":
          return { settings: settingRows(settings) };
        case "agents.get":
          return {
            agent: definitionDoc((params as { agent_id?: string }).agent_id ?? "default"),
          };
        case "agents.list":
          return { agents: [definitionDoc()] };
        case "mcp.servers.list":
          return { servers: [] };
        case "session.list":
          return { sessions: [] };
        case "workspace.files":
          return { state: "ready", files: ["README.md", "src/tui/screens/chat.tsx"] };
        case "asset.upload":
          return {
            asset: {
              id: "a-new",
              sha256: "sha-new",
              mime: (params as { mime?: string }).mime ?? "image/png",
              size: 3,
              created_at: 1,
            },
          };
        default:
          return undefined;
      }
    },
  });

  const handles = {
    client: host.handles.client,
    url: "ws://127.0.0.1:8790",
    version: "9.9.9",
    modules: ["handoff", "guard", "mcp", "upgrades"],
    procedures: [],
    gone: false,
    close: async () => {},
  } as unknown as HostHandles;

  const commandCalls: CommandCall[] = [];
  const commandApi = fakeCommandApi(
    {
      "session.list": () => ({ sessions: [] }),
      "workspace.list": () => ({ workspaces: [] }),
      "settings.set": () => ({ setting: settingRows().find((row) => row.key === "view_mode")! }),
    },
    commandCalls,
  );

  const registry = new SessionRegistry(handles, () => {});
  const session_id = sessions[0]!.id;

  return {
    host,
    handles,
    sessions: registry,
    commandApi,
    commandCalls,
    session_id,
    emit: (update) => host.emit(session_id, update),
    procedures: () => host.procedures(),
    lastParams: (procedure) => {
      const found = [...host.calls].reverse().find((call) => call.procedure === procedure);
      return found?.params;
    },
  };
}

interface MountOptions {
  rig?: Rig;
  props?: Partial<ChatScreenProps>;
  deps?: Partial<ChatDeps>;
  size?: { columns?: number; rows?: number };
}

function mountChat(options: MountOptions = {}) {
  const rig = options.rig ?? makeRig();
  const deps = {
    connection: rig.handles,
    commandApi: rig.commandApi,
    sessions: rig.sessions,
    logger: () => {},
    readClipboardImage: async (_deps: unknown, maxBytes?: number) => {
      clipboardMock.maxBytes = maxBytes ?? 0;
      return clipboardMock.image as never;
    },
    readClipboardText: async () => clipboardMock.text,
    ...options.deps,
  } as ChatDeps;
  const view = render(
    <Chat
      agent_id="default"
      workspace_id="ws-1"
      session_id={rig.session_id}
      deps={deps}
      {...options.props}
    />,
    options.size ?? {},
  );
  return { ...view, rig };
}

const waitReady = async (lastFrame: () => string | undefined) => {
  await waitFor(() => {
    const frame = lastFrame() ?? "";
    return (
      frame.includes(t("input.hint.ready")) ||
      frame.includes(t("input.hint.working")) ||
      frame.includes(t("input.hint.paused")) ||
      frame.includes(t("input.hint.scrolling")) ||
      frame.includes(t("chat.noSession"))
    );
  });
};

const submit = async (
  stdin: { write: (data: string) => void },
  lastFrame: () => string | undefined,
  text: string,
) => {
  await waitReady(lastFrame);
  stdin.write(text);
  await waitUntilRenderFlush();
  stdin.write("\r");
  await waitUntilRenderFlush();
};

const erase = async (stdin: { write: (data: string) => void }, n: number) => {
  for (let i = 0; i < n; i += 1) {
    stdin.write("\u007f");
    await waitUntilRenderFlush();
  }
};

beforeEach(() => {
  zen.pin();
  setLocale("zh");
  clipboardMock.image = { kind: "none" };
  clipboardMock.text = { kind: "unavailable" };
  clipboardMock.maxBytes = 0;
});

afterEach(() => setLocale(DEFAULT_LOCALE));
afterAll(() => zen.cleanup());

describe("就绪与渲染", () => {
  it("会话就绪后渲染输入占位与状态栏身份块", async () => {
    const { lastFrame, unmount } = mountChat();
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    const frame = lastFrame() ?? "";
    expect(frame).toContain("输入消息");
    expect(frame).toContain(MODEL_NAME);
    expect(frame).not.toContain(MODEL_ID);
    unmount();
  });

  it("提示行以当前工作区路径开头，家目录下的路径缩为 ~", async () => {
    const rig = makeRig({
      reply: (procedure) =>
        procedure === "workspace.list"
          ? {
              workspaces: [
                { id: "ws-1", cwd: join(homedir(), "proj"), name: "proj", created_at: 0 },
              ],
            }
          : undefined,
    });
    const { lastFrame, unmount } = mountChat({ rig });
    await waitReady(lastFrame);
    const frame = lastFrame() ?? "";
    expect(frame).toContain("~/proj");
    expect(frame).toContain(t("input.hint.ready"));
    unmount();
  });

  it("窄屏下路径与键位提示分两行：提示整块挪到下一行，不拆到一半", async () => {
    const rig = makeRig({
      reply: (procedure) =>
        procedure === "workspace.list"
          ? {
              workspaces: [
                { id: "ws-1", cwd: join(homedir(), "proj"), name: "proj", created_at: 0 },
              ],
            }
          : undefined,
    });
    const { lastFrame, unmount } = mountChat({
      rig,
      size: { columns: 60, rows: 20 },
    });
    await waitReady(lastFrame);
    const rows = (lastFrame() ?? "").split("\n");
    const pathRow = rows.find((row) => row.includes("~/proj"));
    expect(pathRow).toBeDefined();
    expect(pathRow).not.toContain("Enter");
    expect(rows.some((row) => row.includes(t("input.hint.ready")))).toBe(true);
    unmount();
  });

  it("启动期已经知道开不出来（没有可用助手）：摆成一条提示，输入行照旧在，且不再去开一次会话", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({
      rig,
      props: { bootError: "无可用助手定义，请先在配置中心新建一个" },
    });
    await waitFor(() => (lastFrame() ?? "").includes("无法启动会话"));
    const frame = lastFrame() ?? "";

    expect(frame).toContain("无可用助手定义");
    expect(frame).toContain("输入消息");
    expect(rig.procedures()).not.toContain("session.open");
    expect(rig.procedures()).not.toContain("session.create");
    unmount();
  });

  it("宿主拒了开会话（真失败）：同样只摆一句提示，面板仍在（不是死胡同）", async () => {
    const rig = makeRig({
      reply: (procedure) =>
        procedure === "session.open"
          ? hostError("会话「sess-1」不在库里", "session-missing", "not-found")
          : undefined,
    });
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes("无法启动会话"));
    const frame = lastFrame() ?? "";

    expect(frame).toContain("会话「sess-1」不在库里");
    expect(frame).toContain("输入消息");
    unmount();
  });

  it("没有会话时：/upgrade 与 /shutdown 仍在候选里，普通正文不会假装发出去", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({
      rig,
      props: { bootError: "开不出来" },
    });
    await waitFor(() => (lastFrame() ?? "").includes("无法启动会话"));
    await waitFor(() => (lastFrame() ?? "").includes(t("chat.noSession")));

    stdin.write("/up");
    await waitFor(() => (lastFrame() ?? "").includes("/upgrade"));
    await erase(stdin, 3);
    stdin.write("/sh");
    await waitFor(() => (lastFrame() ?? "").includes("/shutdown"));

    await erase(stdin, 3);
    stdin.write("你好");
    await waitUntilRenderFlush();
    stdin.write("\r");
    await waitUntilRenderFlush();
    expect(rig.procedures()).not.toContain("session.push");
    unmount();
  });

  it("没接住的异常：摆进通知栏，界面不退出", async () => {
    const { lastFrame, unmount } = mountChat();
    await waitFor(() => (lastFrame() ?? "").includes("终端 AI 协作台"));

    publishFatalNotice("✖ 出了点没接住的事：boom");
    await waitFor(() => (lastFrame() ?? "").includes("没接住的事"));
    unmount();
  });

  it("空会话在会话区顶部显示欢迎块，且不阻塞输入", async () => {
    const { lastFrame, unmount } = mountChat();
    await waitFor(() => (lastFrame() ?? "").includes("终端 AI 协作台"));
    const frame = lastFrame() ?? "";
    expect(frame).toMatch(/█████╗|AI · ZEN/);
    expect(frame).toContain("输入消息");
    unmount();
  });

  it("发出首条消息后欢迎块消失", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes("终端 AI 协作台"));
    await submit(stdin, lastFrame, "你好");
    await waitFor(() => rig.procedures().includes("session.push"));
    await waitFor(() => !(lastFrame() ?? "").includes("终端 AI 协作台"));
    unmount();
  });

  it("开局只有 system 消息（真实宿主那两条）时仍然出欢迎块", async () => {
    const rig = makeRig({
      reply: (procedure) =>
        procedure === "session.open"
          ? {
              session: sessionRow("sess-1"),
              messages: [
                { id: "sys-prompt", created_at: 1, role: AgentNS.Role.System, content: "你是助手" },
                {
                  id: "sys-memory",
                  created_at: 2,
                  role: AgentNS.Role.System,
                  content: "记忆",
                  hidden: true,
                },
              ],
              inbox: [],
            }
          : undefined,
    });
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes("终端 AI 协作台"));
    expect(lastFrame() ?? "").toMatch(/█████╗|AI · ZEN/);
    unmount();
  });

  it("Ctrl+L 清屏之后转录区空出来，欢迎块回来（不是一片空白）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitReady(lastFrame);
    rig.emit({
      sessionUpdate: "user_message",
      message: { id: "u-hello", created_at: 1, role: AgentNS.Role.User, content: "hello" },
    });
    await waitFor(() => (lastFrame() ?? "").includes("hello"));
    expect(lastFrame() ?? "").not.toContain("终端 AI 协作台");

    stdin.write("\u000c");
    await waitFor(() => (lastFrame() ?? "").includes("终端 AI 协作台"));
    expect(lastFrame() ?? "").not.toContain("hello");
    unmount();
  });

  it("取不到那两样配置时说一句（不拿一个猜出来的值把状态栏填满）", async () => {
    const rig = makeRig({
      reply: (procedure) => {
        if (procedure === "models.text_models.list") throw new Error("宿主没给配置");
        return undefined;
      },
    });
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() =>
      (lastFrame() ?? "").includes(t("chat.configReadFailed", { error: "宿主没给配置" })),
    );
    unmount();
  });
});

describe("投递：开闸 → 投递 → 等回话", () => {
  it("回车把输入框内容作为消息发出（`session.push` 那一趟）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitReady(lastFrame);
    await submit(stdin, lastFrame, "你好");
    await waitFor(() => rig.procedures().includes("session.push"));
    expect(rig.lastParams("session.push")).toMatchObject({
      session_id: rig.session_id,
      content: "你好",
    });
    unmount();
  });

  it("都正常：只投递（不叫醒、也不动两道闸）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitReady(lastFrame);
    await submit(stdin, lastFrame, "你好");
    await waitFor(() => rig.procedures().includes("session.push"));
    expect(rig.procedures()).not.toContain("session.wake");
    expect(rig.procedures()).not.toContain("session.continue");
    unmount();
  });

  it("输出闸关着：先 `session.push` 再 `session.continue`（这一句与压着的那几条同一批被取走）", async () => {
    const rig = makeRig({
      row: { output_paused: true },
      reply: (procedure, params) => {
        if (procedure === "session.continue") {
          return {
            session: sessionRow((params as { session_id: string }).session_id, {
              output_paused: false,
            }),
          };
        }
        return undefined;
      },
    });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitUntilEditable(stdin, lastFrame);
    await submit(stdin, lastFrame, "接着说");
    await waitFor(() => rig.procedures().includes("session.continue"));
    const order = rig.procedures();
    expect(order.indexOf("session.push")).toBeLessThan(order.indexOf("session.continue"));
    unmount();
  });

  it("开闸失败：这一句已经投进队列（不丢、不重投），另报「继续失败」", async () => {
    const rig = makeRig({
      row: { output_paused: true },
      reply: (procedure) => {
        if (procedure === "session.continue") throw new Error("正在交接");
        return undefined;
      },
    });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitUntilEditable(stdin, lastFrame);
    await submit(stdin, lastFrame, "发不出去的话");
    await waitFor(() => (lastFrame() ?? "").includes("正在交接"));
    expect(lastFrame() ?? "").toContain("正在交接");
    expect(rig.procedures().filter((one) => one === "session.push")).toHaveLength(1);
    expect(rig.procedures().filter((one) => one === "session.continue")).toHaveLength(1);
    unmount();
  });

  it("投递被宿主拒了：原话上屏（不变成一条含糊的「发送失败」）", async () => {
    const rig = makeRig({
      reply: (procedure) => {
        if (procedure === "session.push") {
          throw new Error("这一段没有活物（session-missing）");
        }
        return undefined;
      },
    });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    const wakesBefore = rig.procedures().filter((one) => one === "session.wake").length;
    await submit(stdin, lastFrame, "醒醒");
    await waitFor(() => (lastFrame() ?? "").includes("这一段没有活物"));
    expect(rig.procedures().filter((one) => one === "session.wake").length).toBe(wakesBefore);
    unmount();
  });
});

describe("忙闲：阶段行、排队区与状态栏", () => {
  it("手上在动时：阶段那一格落在状态栏里（输入块内、输入行下面那一行）", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({ sessionUpdate: "state_update", state: "working" });
    await waitFor(() => (lastFrame() ?? "").includes("连接中"));
    const frame = lastFrame() ?? "";
    const phase = rowOf(frame, "连接中");
    const input = inputRowOf(frame);
    expect(phase).toBeGreaterThanOrEqual(0);
    expect(input).toBeGreaterThanOrEqual(0);
    expect(phase).toBe(input + 1);
    expect(frame.split("\n")[phase]).toContain(MODEL_NAME);
    expect(inputLineOf(frame)).toContain("输入消息");
    unmount();
  });

  it("队里的话由排队区自己回显，阶段行不喊「排队」", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({ sessionUpdate: "state_update", state: "working" });
    rig.emit({
      sessionUpdate: "_inbox",
      entries: [
        {
          message_id: "i-1",
          source: { kind: "user" },
          created_at: 1,
          priority: "high",
          content: "还有一句",
        },
        {
          message_id: "i-2",
          source: { kind: "user" },
          created_at: 2,
          priority: "low",
          content: "再一句",
        },
      ],
    });
    await waitFor(() => (lastFrame() ?? "").includes("还有一句"));

    const frame = lastFrame() ?? "";
    const rows = frame.split("\n");
    const input = inputRowOf(frame);
    expect(rowOf(frame, "还有一句")).toBeLessThan(input);
    expect(rowOf(frame, "再一句")).toBeLessThan(input);
    const phaseRow = rows.findIndex((row) => row.includes(t("phase.connecting")));
    expect(phaseRow).toBeGreaterThanOrEqual(0);
    expect(phaseRow).toBeGreaterThan(input);
    const queueRows = rows.filter((row) => row.includes("排队"));
    expect(queueRows).toHaveLength(2);
    unmount();
  });

  it("异步任务行摆在排队区后面：有任务才出现，没有就不显示", async () => {
    const label = t("asyncTasks.running", { n: 2 });
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    expect(lastFrame() ?? "").not.toContain(label);

    rig.emit({ sessionUpdate: "state_update", state: "working" });
    rig.emit({
      sessionUpdate: "_inbox",
      entries: [
        {
          message_id: "i-1",
          source: { kind: "user" },
          created_at: 1,
          priority: "high",
          content: "还有一句",
        },
      ],
    });
    rig.emit({
      sessionUpdate: "_async_tasks",
      tasks: [
        { task_id: "async_exec-1", command: "pnpm test" },
        { task_id: "async_exec-2", command: "pnpm build" },
      ],
    });
    await waitFor(() => (lastFrame() ?? "").includes(label));

    const frame = lastFrame() ?? "";
    expect(frame).toContain(label);
    const tasksRow = rowOf(frame, label);
    expect(tasksRow).toBeGreaterThan(rowOf(frame, "还有一句"));
    expect(tasksRow).toBeLessThan(inputRowOf(frame));

    rig.emit({ sessionUpdate: "_async_tasks", tasks: [] });
    await waitFor(() => !(lastFrame() ?? "").includes(label));
    expect(lastFrame() ?? "").not.toContain(label);
    unmount();
  });

  it("键位提示：前面空一行，自己落在整帧最后一行（底下不留空行）", async () => {
    const { lastFrame, unmount } = mountChat();
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    const rows = (lastFrame() ?? "").replace(/\n+$/, "").split("\n");
    const hint = rows.findIndex((row) => row.includes(t("input.hint.ready")));
    expect(hint).toBeGreaterThanOrEqual(0);
    expect(hint).toBe(rows.length - 1);
    expect(rows[hint - 1]).toBe("");
    unmount();
  });

  it("状态栏摆着这一轮的量 / 累计（数字由会话层从消息的 `usage` 上算，累计写成 K）", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    expect(normalised(lastFrame() ?? "")).not.toContain("tok");

    rig.emit({
      sessionUpdate: "agent_message",
      message: {
        id: "a-1",
        created_at: 1,
        role: AgentNS.Role.Assistant,
        content: "答完了",
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 1284 },
      },
    });
    await waitFor(() => normalised(lastFrame() ?? "").includes("本次 1.3K"));
    expect(normalised(lastFrame() ?? "")).toContain("累计 1.3K");
    unmount();
  });

  it("模型声明了上下文窗口：用量报百分比，累计写成 K", async () => {
    const base = configDoc();
    const rig = makeRig({
      config: { ...base, models: [{ ...base.models[0]!, context_window: 200_000 }] },
    });
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    expect(normalised(lastFrame() ?? "")).not.toContain("上下文");

    rig.emit({
      sessionUpdate: "agent_message",
      message: {
        id: "a-1",
        created_at: 1,
        role: AgentNS.Role.Assistant,
        content: "答完了",
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 1284 },
      },
    });
    await waitFor(() => normalised(lastFrame() ?? "").includes("上下文 1%"));
    expect(normalised(lastFrame() ?? "")).toContain("累计 1.3K");
    unmount();
  });

  it("不忙时状态栏里没有阶段那一格（闲着就是没有它）", async () => {
    const { lastFrame, unmount } = mountChat();
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    const frame = lastFrame() ?? "";
    expect(frame).not.toContain("连接中");
    expect(frame).not.toContain("处理中");
    expect(inputLineOf(frame)).toContain("输入消息");
    unmount();
  });

  it("手上在动时仍然能输入、能回车发送（客户端不拦「运行中不许发」）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({ sessionUpdate: "state_update", state: "working" });
    await waitFor(() => (lastFrame() ?? "").includes("连接中"));

    await submit(stdin, lastFrame, "先干着");
    await waitFor(() => rig.procedures().includes("session.push"));
    await waitFor(() => (lastFrame() ?? "").includes("连接中"));

    stdin.write("还有一句");
    await waitFor(() => inputLineOf(lastFrame() ?? "").includes("还有一句"));
    expect(lastFrame() ?? "").toContain("连接中");

    stdin.write("\r");
    await waitFor(() => rig.procedures().filter((one) => one === "session.push").length === 2);
    expect(rig.lastParams("session.push")).toMatchObject({ content: "还有一句" });
    unmount();
  });

  it("忙时斜杠菜单给那几条标「处理中不可用」，其余照旧", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({ sessionUpdate: "state_update", state: "working" });
    await waitUntilRenderFlush();

    stdin.write("/rev");
    await waitFor(() => (lastFrame() ?? "").includes("/revert"));
    const frame = lastFrame() ?? "";
    expect(frame).toContain(t("cmd.menuNeedsIdle"));
    expect(frame).toContain(t("cmd.revert.desc"));
    unmount();
  });

  it("手上的活在跑时 `/` 仍能唤出命令菜单", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({ sessionUpdate: "state_update", state: "working" });
    await waitUntilRenderFlush();

    stdin.write("/e");
    await waitFor(() => (lastFrame() ?? "").includes("/editor"));
    const frame = lastFrame() ?? "";
    expect(frame).toContain("/exit");
    expect(rowOf(frame, "/editor")).toBeLessThan(inputRowOf(frame));
    unmount();
  });

  it("流收了场：不给这一段画一盏「空闲」灯", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.host.setGone(true);
    rig.host.endStream(rig.session_id, "lost", new Error("连接断了"));
    await waitUntilRenderFlush();
    const frame = normalised(lastFrame() ?? "");
    expect(frame).not.toContain("空闲");
    expect(frame).not.toContain("处理中");
    unmount();
  });
});

describe("交接期间：不发、说清楚、只留中断", () => {
  it("回车不发出去，并说明「你的话会交给下一段」", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("这句先别发");
    await waitFor(() => inputLineOf(lastFrame() ?? "").includes("这句先别发"));
    rig.emit({ sessionUpdate: "_handoff", handing_off: true });
    await waitFor(() => (lastFrame() ?? "").includes(t("phase.handoff")));

    stdin.write("\r");
    await waitFor(() => (lastFrame() ?? "").includes(t("notice.handoffBlocksInput")));
    expect(rig.procedures()).not.toContain("session.push");
    unmount();
  });

  it("交接期间不给打字：字符进不了草稿（草稿本身留着）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("先写一半");
    await waitFor(() => inputLineOf(lastFrame() ?? "").includes("先写一半"));

    rig.emit({ sessionUpdate: "_handoff", handing_off: true });
    await waitFor(() => (lastFrame() ?? "").includes(t("phase.handoff")));
    stdin.write("不许进来");
    await waitUntilRenderFlush();
    const frame = lastFrame() ?? "";
    expect(frame).toContain("先写一半");
    expect(frame).not.toContain("不许进来");
    unmount();
  });

  it("阶段那一格说「正在交接…」—— 独立交接那一路手上没活（idle）也要说", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({ sessionUpdate: "state_update", state: "idle" });
    rig.emit({ sessionUpdate: "_handoff", handing_off: true });
    await waitFor(() => (lastFrame() ?? "").includes(t("phase.handoff")));

    const frame = lastFrame() ?? "";
    const rows = frame.split("\n");
    const phaseRow = rows.findIndex((row) => row.includes(t("phase.handoff")));
    expect(phaseRow).toBeGreaterThanOrEqual(0);
    expect(phaseRow).toBe(inputRowOf(frame) + 1);
    unmount();
  });

  it("交接期间 Esc 是放弃交接（叫停 + 说一句）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({ sessionUpdate: "_handoff", handing_off: true });
    await waitUntilRenderFlush();
    stdin.write("\u001b");
    await waitFor(() => rig.procedures().includes("session.cancel"));
    expect(lastFrame() ?? "").toContain(t("notice.handoffAborted"));
    unmount();
  });
});

describe("命令层：接到会话那一面与宿主的过程表上", () => {
  it("`/new` 开一段新的（旧那一段既不 dispose、也不 abort）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));

    stdin.write("/new");
    await waitUntilRenderFlush();
    stdin.write("\r");
    await waitFor(() => rig.procedures().includes("session.create"));
    expect(rig.procedures()).toContain("session.open");
    expect(rig.procedures()).not.toContain("session.cancel");
    expect(rig.procedures()).not.toContain("session.close");
    unmount();
  });

  it("`/config` 打开配置中心：读的那三份快照来自同一条连接", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));

    stdin.write("/config");
    await waitUntilRenderFlush();
    stdin.write("\r");
    await waitFor(() => rig.procedures().includes("mcp.servers.list"), 6000);
    expect(rig.procedures()).toContain("models.endpoints.list");
    expect(rig.procedures()).toContain("models.text_models.list");
    expect(rig.procedures()).toContain("models.image_models.list");
    expect(rig.procedures()).toContain("agents.list");
    unmount();
  }, 20_000);
});

describe("会话选择器：默认选中当前那一段", () => {
  it("`/sessions`：当前那一段在第二行，一级回车就选中它（只报一句「已是当前会话」）", async () => {
    const rig = makeRig();
    const calls: CommandCall[] = [];
    const commandApi = fakeCommandApi(
      {
        "session.list": () => ({
          sessions: [
            sessionRow("sess-2", { name: "别的一段" }),
            sessionRow("sess-1", { name: "当前那段" }),
          ],
        }),
        "workspace.list": () => ({ workspaces: [] }),
      },
      calls,
    );
    const { stdin, lastFrame, unmount } = mountChat({ rig, deps: { commandApi } });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));

    await submit(stdin, lastFrame, "/sessions");
    await waitFor(() => (lastFrame() ?? "").includes(t("cmd.sessions.title")));

    await waitUntilRenderFlush();

    stdin.write("\r");
    await waitFor(() => (lastFrame() ?? "").includes(t("cmd.sessions.already")));
    expect(rig.procedures()).not.toContain("session.create");
    unmount();
  });
});

describe("简洁 / 详细模式：/brief 在同一屏里换画法", () => {
  const msg = (): AgentNS.Message =>
    ({
      id: "a-brief",
      created_at: 1,
      role: AgentNS.Role.Assistant,
      status: AgentNS.MessageStatus.Completed,
      reasoning: { text: "先想一段\n最后一段想法" },
      tool_calls: [
        {
          index: 0,
          id: "t1",
          type: "function",
          function: { name: "read", arguments: '{"path":"a"}' },
        },
        {
          index: 1,
          id: "t2",
          type: "function",
          function: { name: "grep", arguments: '{"q":"x"}' },
        },
      ],
      content: "最终答案",
    }) as unknown as AgentNS.Message;

  it("默认详细；/brief 当场收成简洁并写宿主设置，再 /brief 翻回详细（同屏、不重开）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitReady(lastFrame);

    rig.emit({ sessionUpdate: "agent_message", message: msg() });
    await waitFor(() => (lastFrame() ?? "").includes("最后一段想法"));
    const detailed = lastFrame() ?? "";
    expect(detailed).toContain("先想一段");
    expect(detailed).toContain("最后一段想法");
    expect(detailed).toContain('read({"path":"a"})');
    expect(detailed).toContain('grep({"q":"x"})');
    expect(detailed).not.toContain("⚙");
    expect(detailed).toContain("最终答案");
    expect(detailed).not.toContain(t("msg.briefTools", { tools: 2 }));

    const opensBefore = rig.procedures().filter((name) => name === "session.open").length;
    const commandCallsBefore = rig.commandCalls.length;

    await submit(stdin, lastFrame, "/brief");
    await waitFor(() => (lastFrame() ?? "").includes(t("msg.briefTools", { tools: 2 })));
    await waitFor(() => (lastFrame() ?? "").includes(t("cmd.brief.brief")));
    const brief = lastFrame() ?? "";
    expect(brief).toContain(t("cmd.brief.brief"));
    expect(brief).not.toContain("先想一段");
    expect(brief).not.toContain("最后一段想法");
    expect(brief).not.toContain('read({"path":"a"})');
    expect(brief).not.toContain('grep({"q":"x"})');
    expect(brief).toContain("最终答案");
    expect(rig.procedures().filter((name) => name === "session.open")).toHaveLength(opensBefore);
    expect(rig.procedures()).not.toContain("session.create");
    expect(rig.commandCalls.slice(commandCallsBefore)).toEqual([
      { method: "settings.set", verb: "mutate", params: { key: "view_mode", value: "brief" } },
    ]);

    await submit(stdin, lastFrame, "/brief");
    await waitFor(() => (lastFrame() ?? "").includes(t("cmd.brief.detailed")));
    await waitFor(() => (lastFrame() ?? "").includes("最后一段想法"));
    const back = lastFrame() ?? "";
    expect(back).toContain("先想一段");
    expect(back).toContain('read({"path":"a"})');
    expect(back).toContain('grep({"q":"x"})');
    expect(back).not.toContain(t("msg.briefTools", { tools: 2 }));
    expect(rig.procedures().filter((name) => name === "session.open")).toHaveLength(opensBefore);
    expect(rig.commandCalls.slice(commandCallsBefore)).toEqual([
      { method: "settings.set", verb: "mutate", params: { key: "view_mode", value: "brief" } },
      {
        method: "settings.set",
        verb: "mutate",
        params: { key: "view_mode", value: "detailed" },
      },
    ]);
    unmount();
  });

  it("初值从宿主设置读到的档位来（`initialViewMode`）：一开屏就是简洁档", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig, props: { initialViewMode: "brief" } });
    await waitReady(lastFrame);

    rig.emit({ sessionUpdate: "agent_message", message: msg() });
    await waitFor(() => (lastFrame() ?? "").includes(t("msg.briefTools", { tools: 2 })));
    const frame = lastFrame() ?? "";
    expect(frame).not.toContain("先想一段");
    expect(frame).not.toContain("最后一段想法");
    expect(frame).not.toContain('read({"path":"a"})');
    expect(frame).toContain("最终答案");
    unmount();
  });

  it("简洁档下空会话仍是欢迎块（摘要行不会把空会话判成有内容）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes("终端 AI 协作台"));

    await submit(stdin, lastFrame, "/brief");
    await waitFor(() => (lastFrame() ?? "").includes(t("cmd.brief.brief")));
    expect(lastFrame() ?? "").toContain("终端 AI 协作台");
    unmount();
  });
});

describe("通知栏", () => {
  it("宿主停在这一段名下的通知（`_notice`）上屏", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({
      sessionUpdate: "_notice",
      notice: noticeRow("n-1", "sess-1", "配置已更新：模型名"),
    });
    await waitFor(() => (lastFrame() ?? "").includes("配置已更新：模型名"));
    unmount();
  });

  it("同一条通知只说一次（镜像里那一行一直在，屏按 id 认一次）", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    const row = noticeRow("n-1", "sess-1", "只说一次的那句");
    rig.emit({ sessionUpdate: "_notice", notice: row });
    await waitFor(() => (lastFrame() ?? "").includes("只说一次的那句"));
    rig.emit({ sessionUpdate: "_notice", notice: row });
    await waitUntilRenderFlush();
    expect(countOf(lastFrame() ?? "", "只说一次的那句")).toBe(1);
    unmount();
  });

  it("Ctrl+X 清本会话的通知：宿主那边只清这一段，栏位整条消失", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({ sessionUpdate: "_notice", notice: noticeRow("n-1", "sess-1", "宿主说的话") });
    await waitFor(() => (lastFrame() ?? "").includes("宿主说的话"));
    expect(lastFrame() ?? "").toContain(t("notice.deleteAllHint"));

    stdin.write("\u0018");
    await waitFor(() => rig.procedures().includes("notice.clear"));
    expect(rig.lastParams("notice.clear")).toEqual({ session_id: rig.session_id });
    await waitFor(() => !(lastFrame() ?? "").includes("宿主说的话"));
    expect(lastFrame() ?? "").not.toContain(t("notice.deleteAllHint"));
    unmount();
  });

  it("Ctrl+X 被宿主拒了：不弹错误（清通知失败不是非报不可的事）", async () => {
    const rig = makeRig({
      reply: (procedure) => {
        if (procedure === "notice.clear") throw new Error("宿主不认这个方法");
        return undefined;
      },
    });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("\u0018");
    await waitFor(() => rig.procedures().includes("notice.clear"));
    await waitUntilRenderFlush();
    expect(lastFrame() ?? "").not.toContain("宿主不认这个方法");
    unmount();
  });

  it("按下发送就清空通知栏：宿主那边清的是这一段", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({ sessionUpdate: "_notice", notice: noticeRow("n-1", "sess-1", "宿主说的话") });
    await waitFor(() => (lastFrame() ?? "").includes("宿主说的话"));

    await submit(stdin, lastFrame, "你好");
    await waitFor(() => rig.procedures().includes("session.push"));
    await waitFor(() => !(lastFrame() ?? "").includes("宿主说的话"));
    expect(rig.lastParams("notice.clear")).toEqual({ session_id: rig.session_id });
    unmount();
  });

  it("清全部（Ctrl+G）：先数一遍整个库，确认之后才清（不带 sessionId）", async () => {
    const notices = [
      noticeRow("n-1", undefined, "全局通知一"),
      noticeRow("n-2", null, "全局通知二"),
      noticeRow("n-3", "sess-1", "这一段的那条"),
    ];
    const rig = makeRig({
      reply: (procedure) => {
        if (procedure === "notice.list") return { notices };
        return undefined;
      },
    });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));

    stdin.write("\u0007");
    await waitFor(() => (lastFrame() ?? "").includes(t("notice.deleteAllAllConfirm")));
    await waitUntilRenderFlush();
    const frame = lastFrame() ?? "";
    expect(frame).toContain("全局通知");
    expect(frame).toContain("其他会话");
    expect(frame).toContain("清空全部 3 条通知");
    expect(rig.procedures()).not.toContain("notice.clear");

    stdin.write("\r");
    await waitFor(() => rig.procedures().includes("notice.clear"));
    expect(rig.lastParams("notice.clear")).toEqual({});
    await waitFor(() => (lastFrame() ?? "").includes(t("notice.deleteAllAllDone", { n: 3 })));
    unmount();
  });

  it("清全部那一问选「否」：一个方法都不调", async () => {
    const rig = makeRig({
      reply: (procedure) => {
        if (procedure === "notice.list")
          return { notices: [noticeRow("n-1", undefined, "全局通知")] };
        return undefined;
      },
    });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("\u0007");
    await waitFor(() => (lastFrame() ?? "").includes(t("notice.deleteAllAllConfirm")));
    await waitUntilRenderFlush();
    stdin.write("\u001b");
    await waitFor(() => !(lastFrame() ?? "").includes(t("notice.deleteAllAllConfirm")));
    expect(rig.procedures()).not.toContain("notice.clear");
    unmount();
  });
});

describe("表单（宿主出表 → 面板 → 作答）", () => {
  const handoffForm = (): FakeFormRow =>
    ({
      id: "q1",
      session_id: "sess-1",
      message: "上下文已用 92%，要交接吗？",
      requestedSchema: {
        type: "object",
        properties: {
          mode: {
            type: "string",
            enum: ["self", "summary", "decline"],
            enumNames: ["原 agent 自交接", "独立摘要", "不交接"],
          },
        },
        required: ["mode"],
      },
      blocking: true,
      buttons: [],
      created_at: 1,
    }) as unknown as FakeFormRow;

  it("一格枚举（无按钮）：按选择器画，选中一项回车就交卷", async () => {
    const rig = makeRig({
      reply: (procedure) => {
        if (procedure === "form.answer") return {};
        return undefined;
      },
    });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));

    rig.emit({ sessionUpdate: "_form", forms: [handoffForm()] });
    await waitFor(() => (lastFrame() ?? "").includes("上下文已用 92%，要交接吗？"));
    await waitUntilRenderFlush();
    await waitFor(() => (lastFrame() ?? "").includes("原 agent 自交接"));
    expect(lastFrame() ?? "").not.toContain("( ) 原 agent 自交接");
    expect(lastFrame() ?? "").toContain("❯ 原 agent 自交接");

    stdin.write("\u001b[B");
    await waitUntilRenderFlush();
    await waitFor(() => (lastFrame() ?? "").includes("❯ 独立摘要"));
    stdin.write("\r");
    await waitFor(() => rig.procedures().includes("form.answer"));
    expect(rig.lastParams("form.answer")).toEqual({
      form_id: "q1",
      answer: { action: "accept", content: { mode: "summary" } },
    });
    unmount();
  });

  it("Esc 一下就是取消（`action: cancel`）", async () => {
    const rig = makeRig({
      reply: (procedure) => {
        if (procedure === "form.answer") return {};
        return undefined;
      },
    });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({ sessionUpdate: "_form", forms: [handoffForm()] });
    await waitFor(() => (lastFrame() ?? "").includes("原 agent 自交接"));
    await waitUntilRenderFlush();

    stdin.write("\u001b");
    await waitFor(() => rig.procedures().includes("form.answer"));
    expect(rig.lastParams("form.answer")).toEqual({ form_id: "q1", answer: { action: "cancel" } });
    unmount();
  });

  it("答完那一张就不再弹（按 id 认一次）", async () => {
    const rig = makeRig({
      reply: (procedure) => {
        if (procedure === "form.answer") return {};
        return undefined;
      },
    });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({ sessionUpdate: "_form", forms: [handoffForm()] });
    await waitFor(() => (lastFrame() ?? "").includes("原 agent 自交接"));
    await waitUntilRenderFlush();

    stdin.write("\u001b");
    await waitFor(() => rig.procedures().includes("form.answer"));
    await waitUntilRenderFlush();
    expect((lastFrame() ?? "").includes("上下文已用 92%，要交接吗？")).toBe(false);
    unmount();
  });
});

describe("粘贴：终端括号粘贴整段进草稿，不逐字当按键", () => {
  it("多行粘贴：整段进草稿（CRLF 收成 LF），不发消息、不弹命令菜单", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));

    stdin.write("\u001b[200~第一行\r\n第二行\u001b[201~");
    await waitFor(() => (lastFrame() ?? "").includes("第二行"));
    const frame = lastFrame() ?? "";
    expect(frame).toContain("第一行");
    expect(rig.procedures()).not.toContain("session.push");
    unmount();
  });

  it("被拆成两块到达也拼得回去", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("\u001b[200~前半段");
    await waitUntilRenderFlush();
    stdin.write("，后半段\u001b[201~");
    await waitFor(() => (lastFrame() ?? "").includes("后半段"));
    expect(lastFrame() ?? "").toContain("前半段，后半段");
    unmount();
  });
});

describe("粘贴：Ctrl+V 图片优先、无图回退文本", () => {
  const paste = async (stdin: { write: (data: string) => void }) => {
    stdin.write("\u0016");
    await waitUntilRenderFlush();
  };
  const oneImage = { kind: "image", image: { base64: "QUJD", mime: "image/png" } };

  it("剪贴板没有图片时，粘贴的是文本", async () => {
    clipboardMock.text = { kind: "text", text: "粘贴进来的文字" };
    const { stdin, lastFrame, unmount } = mountChat();
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    await paste(stdin);
    await waitFor(() => (lastFrame() ?? "").includes("粘贴进来的文字"));
    unmount();
  });

  it("粘贴不数张数：超过上限的张数照样进输入框（上限的真相在宿主）", async () => {
    clipboardMock.image = oneImage;
    const { stdin, lastFrame, unmount } = mountChat();
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    for (let i = 0; i < 6; i += 1) await paste(stdin);
    await waitFor(() => (lastFrame() ?? "").includes("已附加 6 张图片"));
    expect(clipboardMock.maxBytes).toBe(Number.POSITIVE_INFINITY);
    unmount();
  });

  it("剪贴板有图片时附到消息上，并显示附件行", async () => {
    clipboardMock.image = oneImage;
    clipboardMock.text = { kind: "text", text: "不该被粘贴的文字" };
    const { stdin, lastFrame, unmount } = mountChat();
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    await paste(stdin);
    await waitFor(() => (lastFrame() ?? "").includes("已附加 1 张图片"));
    expect(lastFrame() ?? "").not.toContain("不该被粘贴的文字");
    unmount();
  });

  it("发送时把图片一并交给会话：先逐张上传，正文里带着那几个 `asset_id`", async () => {
    clipboardMock.image = oneImage;
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("看图");
    await waitUntilRenderFlush();
    await paste(stdin);
    await waitFor(() => (lastFrame() ?? "").includes("已附加 1 张图片"));

    stdin.write("\r");
    await waitFor(() => rig.procedures().includes("session.push"));
    expect(rig.procedures()).toContain("asset.upload");
    expect(rig.procedures().indexOf("asset.upload")).toBeLessThan(
      rig.procedures().indexOf("session.push"),
    );
    expect(rig.lastParams("session.push")).toMatchObject({
      content: [
        { type: "text", text: "看图" },
        { type: "asset", asset_id: "a-new" },
      ],
    });
    unmount();
  });

  it("↑ 回到带图片的消息：文本与附件一起回来，重发仍带图", async () => {
    clipboardMock.image = oneImage;
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("看这张");
    await waitUntilRenderFlush();
    await paste(stdin);
    await waitFor(() => (lastFrame() ?? "").includes("已附加 1 张图片"));

    stdin.write("\r");
    await waitFor(() => rig.procedures().includes("session.push"));
    rig.emit({
      sessionUpdate: "user_message",
      message: {
        id: "u-1",
        created_at: 1,
        role: AgentNS.Role.User,
        content: [
          { type: "text", text: "看这张" },
          { type: "asset", asset_id: "a-new" },
        ],
      },
    });
    await waitFor(() => !(lastFrame() ?? "").includes("已附加"));

    await waitUntilEditable(stdin, lastFrame);
    stdin.write("\u001b[A");
    await waitFor(() => (lastFrame() ?? "").includes("已附加 1 张图片"));
    const frame = lastFrame() ?? "";
    expect(frame).toContain("看这张");

    stdin.write("\r");
    await waitFor(() => rig.procedures().filter((one) => one === "session.push").length === 2);
    expect(rig.lastParams("session.push")).toMatchObject({
      content: [
        { type: "text", text: "看这张" },
        { type: "asset", asset_id: "a-new" },
      ],
    });
    unmount();
  });

  it("Esc 先清附件、草稿保留（误粘的退路）", async () => {
    clipboardMock.image = oneImage;
    const { stdin, lastFrame, unmount } = mountChat();
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("看这张");
    await waitUntilRenderFlush();
    await paste(stdin);
    await waitFor(() => (lastFrame() ?? "").includes("已附加 1 张图片"));

    stdin.write("\u001b");
    await waitFor(() => !(lastFrame() ?? "").includes("已附加 1 张图片"));
    expect(lastFrame() ?? "").toContain("看这张");
    unmount();
  });

  it("剪贴板文本超过上限：报错且不粘贴（不截断半截内容）", async () => {
    clipboardMock.text = { kind: "too-large", bytes: 300 * 1024 };
    const { stdin, lastFrame, unmount } = mountChat();
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    await paste(stdin);
    await waitFor(() => (lastFrame() ?? "").includes("未粘贴"));
    expect(lastFrame() ?? "").toContain("超过");
    unmount();
  });

  it("剪贴板既没图片也没文字时给提示，不插任何东西", async () => {
    clipboardMock.text = { kind: "text", text: "" };
    const { stdin, lastFrame, unmount } = mountChat();
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    await paste(stdin);
    await waitFor(() => (lastFrame() ?? "").includes("剪贴板为空"));
    unmount();
  });
});

describe("撤回回填带图的那条", () => {
  it("文字与素材一起回来，输入行说清挂了几张；发送时只交 id（不再上传一遍）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({
      rig,
      props: { initialInput: "看这两张", initialAssetIds: ["a-1", "a-2"] },
    });
    await waitFor(() => (lastFrame() ?? "").includes("已附加 2 张图片"));
    expect(lastFrame() ?? "").toContain("看这两张");
    await waitUntilEditable(stdin, lastFrame);

    stdin.write("\r");
    await waitFor(() => rig.procedures().includes("session.push"));
    expect(rig.procedures()).not.toContain("asset.upload");
    expect(rig.lastParams("session.push")).toMatchObject({
      content: [
        { type: "text", text: "看这两张" },
        { type: "asset", asset_id: "a-1" },
        { type: "asset", asset_id: "a-2" },
      ],
    });
    unmount();
  });

  it("撤回之后：新屏上说清删掉几条（`initialNotice` 那一句）", async () => {
    const said = t("cmd.revert.done", { n: 3 });
    const { lastFrame, unmount } = mountChat({
      props: { initialInput: "第二条", initialNotice: said },
    });
    await waitFor(() => (lastFrame() ?? "").includes(said));
    expect(lastFrame() ?? "").toContain("第二条");
    unmount();
  });

  it("`↑` 回到走素材上传的那条：素材 id 也挂回输入，重发时只交 id", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({
      sessionUpdate: "user_message",
      message: {
        id: "u-0",
        created_at: 1,
        role: AgentNS.Role.User,
        content: [
          { type: "text", text: "看这两张" },
          { type: "asset", asset_id: "a-1" },
          { type: "asset", asset_id: "a-2" },
        ],
      },
    });
    await waitFor(() => (lastFrame() ?? "").includes("看这两张"));

    stdin.write("\u001b[A");
    await waitFor(() => (lastFrame() ?? "").includes("已附加 2 张图片"));
    expect(lastFrame() ?? "").toContain("看这两张");

    stdin.write("\r");
    await waitFor(() => rig.procedures().includes("session.push"));
    expect(rig.procedures()).not.toContain("asset.upload");
    expect(rig.lastParams("session.push")).toMatchObject({
      content: [
        { type: "text", text: "看这两张" },
        { type: "asset", asset_id: "a-1" },
        { type: "asset", asset_id: "a-2" },
      ],
    });
    unmount();
  });

  it("Esc 取消之后素材不再跟着下一次发送（草稿留住）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({
      rig,
      props: { initialInput: "看这两张", initialAssetIds: ["a-1"] },
    });
    await waitFor(() => (lastFrame() ?? "").includes("已附加 1 张图片"));

    stdin.write("\u001b");
    await waitFor(() => !(lastFrame() ?? "").includes("已附加"));
    expect(lastFrame() ?? "").toContain("看这两张");
    await waitUntilEditable(stdin, lastFrame);

    stdin.write("\r");
    await waitFor(() => rig.procedures().includes("session.push"));
    expect(rig.lastParams("session.push")).toMatchObject({ content: "看这两张" });
    unmount();
  });
});

describe("Esc 的优先级：忙 > 闸关 > 清草稿", () => {
  it("闸关着、手上没活：`Ctrl+R` 是「继续」，草稿一句不丢", async () => {
    const rig = makeRig({ row: { output_paused: true } });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));

    stdin.write("还没发出去的话");
    await waitUntilRenderFlush();
    stdin.write("\u0012");
    await waitFor(() => rig.procedures().includes("session.continue"));
    expect(rig.procedures()).not.toContain("session.cancel");
    expect(inputLineOf(lastFrame() ?? "")).toContain("还没发出去的话");
    unmount();
  });

  it("闸关着时 `Esc` 只做「停」那一类事：既不中断、也不开闸", async () => {
    const rig = makeRig({ row: { output_paused: true } });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("\u001b");
    await new Promise((resolve) => setTimeout(resolve, 30));
    await waitUntilRenderFlush();
    expect(rig.procedures()).not.toContain("session.continue");
    expect(rig.procedures()).not.toContain("session.cancel");
    unmount();
  });

  it("闸关着但手上还有活：Esc 仍是中断（忙 > 闸关，优先级不许反）", async () => {
    const rig = makeRig({ row: { output_paused: true } });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({ sessionUpdate: "state_update", state: "working" });
    await waitUntilRenderFlush();
    stdin.write("\u001b");
    await waitFor(() => rig.procedures().includes("session.cancel"));
    expect(rig.procedures()).not.toContain("session.continue");
    unmount();
  });

  it("闲着、闸开着：Esc 照旧清空草稿", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("要清掉的草稿");
    await waitFor(() => inputLineOf(lastFrame() ?? "").includes("要清掉的草稿"));
    stdin.write("\u001b");
    await waitFor(() => !(lastFrame() ?? "").includes("要清掉的草稿"));
    expect(rig.procedures()).not.toContain("session.continue");
    expect(rig.procedures()).not.toContain("session.cancel");
    unmount();
  });

  it("闸关时快捷键提示换成「Ctrl+R 继续」那一档", async () => {
    const rig = makeRig({ row: { output_paused: true } });
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(t("input.hint.paused")));

    rig.emit({ sessionUpdate: "state_update", state: "working" });
    await waitFor(() => !(lastFrame() ?? "").includes(t("input.hint.paused")));
    expect(lastFrame() ?? "").toContain(t("input.hint.working"));
    unmount();
  });

  it("手上在动时 Ctrl+C 触发中止（不退出）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({ sessionUpdate: "state_update", state: "working" });
    await waitUntilRenderFlush();
    stdin.write("\u0003");
    await waitFor(() => rig.procedures().includes("session.cancel"));
    unmount();
  });

  it("resume 被拒（交接期间）：如实报「继续失败」，只试一次", async () => {
    const rig = makeRig({
      row: { output_paused: true },
      reply: (procedure) => {
        if (procedure === "session.continue") throw new Error("正在交接");
        return undefined;
      },
    });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("\u0012");
    await waitFor(() => (lastFrame() ?? "").includes("正在交接"));
    expect(lastFrame() ?? "").toContain(t("notice.resumeFailed", { error: "正在交接" }));
    expect(rig.procedures().filter((one) => one === "session.continue")).toHaveLength(1);
    unmount();
  });
});

describe("`@` 文件路径补全", () => {
  it("候选来自 `workspace.files`（问会话，不扫本机磁盘）", async () => {
    const rig = makeRig({
      reply: (procedure) => {
        if (procedure === "workspace.files") {
          return { state: "ready", files: ["服务端工作区/只有那里才有的文件.md"] };
        }
        return undefined;
      },
    });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("@");
    await waitFor(() => (lastFrame() ?? "").includes("只有那里才有的文件.md"));
    expect(rig.procedures()).toContain("workspace.files");
    expect(lastFrame() ?? "").not.toContain("README.md");
    unmount();
  });

  it("还没有项目：`@` 那一栏说清「尚未进入工作区」，不假装这里没有文件", async () => {
    const rig = makeRig({
      sessions: [sessionRow("sess-1", { workspace_id: undefined as unknown as string })],
    });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitReady(lastFrame);

    stdin.write("@");
    await waitFor(() => (lastFrame() ?? "").includes(t("notice.mentionNoWorkspace")));
    expect(rig.procedures()).not.toContain("workspace.files");
    expect(lastFrame() ?? "").not.toContain(t("mention.scanning"));
    unmount();
  });

  it("敲下 @ 后弹出候选菜单", async () => {
    const { stdin, lastFrame, unmount } = mountChat();
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("@");
    await waitFor(() => (lastFrame() ?? "").includes("README.md"));
    expect(lastFrame() ?? "").toContain("src/tui/screens/chat.tsx");
    unmount();
  });

  it("Tab 把选中项补进草稿，且不发送", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("@chat");
    await waitFor(() => (lastFrame() ?? "").includes("src/tui/screens/chat.tsx"));
    stdin.write("\t");
    await waitFor(() => (lastFrame() ?? "").includes("@src/tui/screens/chat.tsx"));
    expect(rig.procedures()).not.toContain("session.push");
    unmount();
  });

  it("菜单开着时回车 = 补全（不发送半截消息）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("@chat");
    await waitFor(() => (lastFrame() ?? "").includes("src/tui/screens/chat.tsx"));
    stdin.write("\r");
    await waitFor(() => inputLineOf(lastFrame() ?? "").includes("@src/tui/screens/chat.tsx"));
    expect(rig.procedures()).not.toContain("session.push");
    unmount();
  });

  it("↓ 换高亮项：第二条被补进去", async () => {
    const { stdin, lastFrame, unmount } = mountChat();
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("@");
    await waitFor(() => (lastFrame() ?? "").includes("README.md"));
    stdin.write("\u001b[B");
    await waitUntilRenderFlush();
    stdin.write("\t");
    await waitFor(() => inputLineOf(lastFrame() ?? "").includes("@src/tui/screens/chat.tsx"));
    unmount();
  });

  it("Esc 只关菜单，草稿仍在", async () => {
    const { stdin, lastFrame, unmount } = mountChat();
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("@chat");
    await waitFor(() => (lastFrame() ?? "").includes("src/tui/screens/chat.tsx"));
    stdin.write("\u001b");
    await waitFor(() => !(lastFrame() ?? "").includes("src/tui/screens/chat.tsx"));
    expect(inputLineOf(lastFrame() ?? "")).toContain("@chat");
    unmount();
  });

  it("没有匹配时不弹菜单，回车照常发送", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("@zzz");
    await waitUntilRenderFlush();
    stdin.write("\r");
    await waitFor(() => rig.procedures().includes("session.push"));
    expect(rig.lastParams("session.push")).toMatchObject({ content: "@zzz" });
    unmount();
  });
});

describe("输入框：历史与多行草稿", () => {
  it("光标已在首行时 ↑ 才翻历史（单行输入保持原行为）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitReady(lastFrame);
    await submit(stdin, lastFrame, "hello");
    await waitFor(() => rig.procedures().includes("session.push"));
    rig.emit({
      sessionUpdate: "user_message",
      message: { id: "u-hello", created_at: 1, role: AgentNS.Role.User, content: "hello" },
    });
    await waitFor(() => (lastFrame() ?? "").includes("hello"));

    await waitUntilEditable(stdin, lastFrame);
    stdin.write("\u001b[A");
    await waitFor(() => inputLineOf(lastFrame() ?? "").includes("hello"));
    stdin.write("\r");
    await waitFor(() => rig.procedures().filter((one) => one === "session.push").length === 2);
    expect(rig.lastParams("session.push")).toMatchObject({ content: "hello" });
    unmount();
  });

  it("输入 ≥ 2 行时 ↑/↓ 先移动光标，不到首/末行不翻历史", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig, props: { initialInput: "aa\nbb" } });
    await waitReady(lastFrame);

    stdin.write("\u001b[A");
    await waitUntilRenderFlush();
    stdin.write("X");
    await waitFor(() => (lastFrame() ?? "").includes("aaX"));

    stdin.write("\u001b[B");
    await waitUntilRenderFlush();
    stdin.write("Y");
    await waitFor(() => (lastFrame() ?? "").includes("bbY"));
    unmount();
  });

  const twentyLines = Array.from({ length: 20 }, (_, i) => `L${i}`).join("\n");

  it("草稿超过 8 行时只渲染 8 行，且光标在末行时窗口贴底", async () => {
    const { lastFrame, unmount } = mountChat({ props: { initialInput: twentyLines } });
    await waitUntilRenderFlush();
    const frame = lastFrame() ?? "";
    expect(frame).toContain("L19");
    expect(frame).toContain("L12");
    expect(frame).not.toContain("L11");
    expect(frame.split("\n").filter((row) => /^\s*L\d+$/.test(row.trimEnd()))).toHaveLength(8);
    unmount();
  });

  it("窗口跟随光标：在末行按 ↑ 后整窗上移一行（不是钉在末尾）", async () => {
    const { stdin, lastFrame, unmount } = mountChat({ props: { initialInput: twentyLines } });
    await waitUntilRenderFlush();
    stdin.write("\u001b[A");
    await waitUntilRenderFlush();
    const frame = lastFrame() ?? "";
    expect(frame).toContain("L18");
    expect(frame).toContain("L11");
    expect(frame).not.toContain("L19");
    expect(frame).not.toContain("L10");
    unmount();
  });

  it("空草稿占位符那一行照常显示，且只有文案自带那一个省略号（不再叠截断补的）", async () => {
    const { lastFrame, unmount } = mountChat();
    await waitReady(lastFrame);
    const frame = lastFrame() ?? "";
    const inputLine = inputLineOf(frame);
    expect(inputLine).toContain(t("input.placeholder"));
    expect(countOf(inputLine, "…")).toBe(1);
    expect(frame.split("\n").length).toBeLessThanOrEqual(24);
    unmount();
  });

  it("长草稿含中文与宽符号：输入块不出现省略号、整帧行数不炸；光标在行尾与行中都一样", async () => {
    const draft = "中文⚡".repeat(25);
    const { stdin, lastFrame, unmount } = mountChat({ props: { initialInput: draft } });
    await waitReady(lastFrame);
    await waitUntilRenderFlush();
    let frame = lastFrame() ?? "";
    expect(frame.split("\n").filter((row) => row.includes("中文")).length).toBeGreaterThan(1);
    expect(frame).not.toContain("…");
    const endRows = frame.split("\n").length;
    expect(endRows).toBeLessThanOrEqual(24);

    for (let i = 0; i < 4; i += 1) stdin.write("\u001b[D");
    await waitUntilRenderFlush();
    stdin.write("★");
    await waitFor(() => (lastFrame() ?? "").includes("★"));
    frame = lastFrame() ?? "";
    expect(frame).not.toContain("…");
    expect(frame.split("\n").length).toBeLessThanOrEqual(endRows);
    unmount();
  });
});

describe("续接意图透传（resume）", () => {
  it("`resume` 真的去读这个项目上次那一段（`last-session.json` 那一份）", async () => {
    const rig = makeRig({
      sessions: [
        sessionRow("sess-1"),
        sessionRow("sess-9", { workspace_id: "ws-1", name: "上次那一段" }),
      ],
    });
    await waitUntilRenderFlush();
    await rm(join(pathsFor(zen.dir).generationDir, "cli", "last-session.json"), { force: true });
    await rememberSession("ws-1", "sess-9", () => {});
    expect(await recallSession("ws-1", () => {})).toBe("sess-9");

    const { unmount } = mountChat({ rig, props: { session_id: undefined, resume: true } });
    await waitFor(() => rig.sessions.list().length === 1);
    expect(rig.sessions.list().map((one) => one.session_id)).toEqual(["sess-9"]);
    expect(rig.procedures()).not.toContain("session.create");
    unmount();
  });

  it("不给 `resume` 时在这个项目里新开一段（不凭空虚接上一次）", async () => {
    const rig = makeRig({ sessions: [sessionRow("sess-1")] });
    await rememberSession("ws-1", "sess-9", () => {});

    const { unmount } = mountChat({ rig, props: { session_id: undefined } });
    await waitFor(() => rig.procedures().includes("session.create"));
    expect(rig.lastParams("session.create")).toMatchObject({ workspace_id: "ws-1" });
    unmount();
  });
});

describe("会话的生死不归屏幕", () => {
  it("卸载屏幕只摘听众：**不** dispose 会话（它可能还在后台跑）", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));

    unmount();
    await waitUntilRenderFlush();
    expect(rig.sessions.list()).toHaveLength(1);
    expect(rig.host.streams()).toEqual([rig.session_id]);
  });

  it("别处删掉了这一屏那一段：屏幕当场收尾（去问同项目里还有哪几段）", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    const before = rig.procedures().length;

    rig.emit({ sessionUpdate: "_session", session: null });
    await waitFor(() => rig.commandCalls.some((call) => call.method === "session.list"));
    expect(rig.commandCalls.find((call) => call.method === "session.list")?.params).toEqual({
      workspace_id: "ws-1",
    });
    expect(rig.procedures().length).toBeGreaterThanOrEqual(before);
    unmount();
  });
});

describe("图片：占位说事实，Ctrl+O 用本机默认程序打开", () => {
  const imageMessage = (extra: Record<string, unknown> = {}) => ({
    id: "u-img",
    created_at: 1,
    role: AgentNS.Role.User,
    content: [
      { type: "text" as const, text: "看这张" },
      { type: "asset" as const, asset_id: "a-1", ...extra },
    ],
  });

  it("占位行带上了尺寸与文件名（段上带着就给），只有 id 的那一张说未知", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({
      sessionUpdate: "user_message",
      message: imageMessage({ width: 800, height: 600, label: "shot.png" }) as AgentNS.Message,
    });
    rig.emit({
      sessionUpdate: "user_message",
      message: {
        id: "u-img-2",
        role: AgentNS.Role.User,
        content: [{ type: "asset" as const, asset_id: "a-2" }],
      } as AgentNS.Message,
    });
    await waitFor(() => (lastFrame() ?? "").includes("尺寸：800 × 600"));

    const frame = lastFrame() ?? "";
    expect(frame).toContain("文件名：shot.png");
    expect(frame).toContain("尺寸：未知");
    unmount();
  });

  it("Ctrl+O 之后真的取了一次 `asset.get`，并把落地的路径交给打开函数", async () => {
    const rig = makeRig({
      reply: (procedure) => {
        if (procedure === "asset.get") return { mime: "image/png", base64: "QUJD" };
        return undefined;
      },
    });
    const openPath = vi.fn(async () => ({ kind: "opened" as const }));
    const writeTempImage = vi.fn(async () => "/tmp/aizen-image-1.png");
    const { stdin, lastFrame, unmount } = mountChat({ rig, deps: { openPath, writeTempImage } });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({
      sessionUpdate: "user_message",
      message: imageMessage() as AgentNS.Message,
    });
    await waitFor(() => (lastFrame() ?? "").includes("看这张"));

    stdin.write("\u000f");
    await waitFor(() => (lastFrame() ?? "").includes(t("notice.imagePickTitle")));
    await waitUntilRenderFlush();
    stdin.write("\r");
    await waitFor(() => openPath.mock.calls.length === 1);

    expect(rig.lastParams("asset.get")).toEqual({ asset_id: "a-1" });
    expect(writeTempImage).toHaveBeenCalledWith("QUJD", "image/png");
    expect(openPath).toHaveBeenCalledWith("/tmp/aizen-image-1.png");
    await waitFor(() =>
      (lastFrame() ?? "").includes(t("notice.imageOpened", { path: "/tmp/aizen-image-1.png" })),
    );
    unmount();
  });

  it("图片已不存在：说清是那张图没了，不假装打开成功", async () => {
    const rig = makeRig({
      reply: (procedure) => {
        if (procedure === "asset.get") throw new Error("找不到 id 为 a-1 的素材");
        return undefined;
      },
    });
    const openPath = vi.fn(async () => ({ kind: "opened" as const }));
    const writeTempImage = vi.fn(async () => "/tmp/aizen-image-1.png");
    const { stdin, lastFrame, unmount } = mountChat({ rig, deps: { openPath, writeTempImage } });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({ sessionUpdate: "user_message", message: imageMessage() as AgentNS.Message });
    await waitFor(() => (lastFrame() ?? "").includes("看这张"));

    stdin.write("\u000f");
    await waitFor(() => (lastFrame() ?? "").includes(t("notice.imagePickTitle")));
    await waitUntilRenderFlush();
    stdin.write("\r");
    await waitFor(() =>
      (lastFrame() ?? "").includes(t("notice.imageGone", { error: "找不到 id 为 a-1 的素材" })),
    );
    expect(writeTempImage).not.toHaveBeenCalled();
    expect(openPath).not.toHaveBeenCalled();
    unmount();
  });

  it("本机没有可用的打开命令：说清是哪一种，并把文件路径带出来", async () => {
    const rig = makeRig({
      reply: (procedure) => {
        if (procedure === "asset.get") return { mime: "image/png", base64: "QUJD" };
        return undefined;
      },
    });
    const openPath = vi.fn(async () => ({ kind: "no-command" as const, command: "xdg-open" }));
    const writeTempImage = vi.fn(async () => "/tmp/aizen-image-1.png");
    const { stdin, lastFrame, unmount } = mountChat({ rig, deps: { openPath, writeTempImage } });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({ sessionUpdate: "user_message", message: imageMessage() as AgentNS.Message });
    await waitFor(() => (lastFrame() ?? "").includes("看这张"));

    stdin.write("\u000f");
    await waitFor(() => (lastFrame() ?? "").includes(t("notice.imagePickTitle")));
    await waitUntilRenderFlush();
    stdin.write("\r");
    await waitFor(() => (lastFrame() ?? "").includes("没有可用的打开命令"));
    expect(lastFrame() ?? "").toContain("/tmp/aizen-image-1.png");
    unmount();
  });

  it("这一段里没有打得开的图片：说一句（不弹一个点了会失败的选择器）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({
      sessionUpdate: "user_message",
      message: { id: "u-plain", created_at: 1, role: AgentNS.Role.User, content: "只有一句话" },
    });
    await waitFor(() => (lastFrame() ?? "").includes("只有一句话"));

    stdin.write("\u000f");
    await waitFor(() => (lastFrame() ?? "").includes(t("notice.imagePickEmpty")));
    expect(lastFrame() ?? "").not.toContain(t("notice.imagePickTitle"));
    unmount();
  });
});

describe("转录：滚动态与显示起点", () => {
  it("滚动态下正文逐行完整：不许把两行挤在同一行上、也不许有行被压没", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    for (let i = 0; i < 50; i += 1) {
      rig.emit({
        sessionUpdate: "user_message",
        message: {
          id: `m${i}`,
          created_at: i,
          role: AgentNS.Role.User,
          content: `第 ${i} 行\n第二行 ${i}`,
        },
      });
    }
    await waitFor(() => (lastFrame() ?? "").includes("第 49 行"));

    stdin.write("\u001b[5~");
    await waitFor(() => (lastFrame() ?? "").includes(t("input.hint.scrolling")));
    const rows = (lastFrame() ?? "").split("\n");
    const transcriptRows = rows.slice(0, inputRowOf(rows.join("\n")));

    const heads = transcriptRows.filter((row) => /^\s*第 \d+ 行$/.test(row));
    expect(heads.length).toBeGreaterThan(0);
    for (const head of heads) {
      const n = /第 (\d+) 行/.exec(head)![1];
      const at = transcriptRows.indexOf(head);
      expect(transcriptRows[at + 1]?.trim()).toBe(`第二行 ${n}`);
    }
    for (const head of heads) {
      const at = transcriptRows.indexOf(head);
      expect(transcriptRows[at - 1]?.trim()).toBe("你");
    }
    unmount();
  });

  it("PgUp 把视口切到滚动态（状态栏提示变更）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    for (let i = 0; i < 200; i += 1) {
      rig.emit({
        sessionUpdate: "user_message",
        message: { id: `m${i}`, created_at: i, role: AgentNS.Role.User, content: `第 ${i} 行` },
      });
    }
    await waitFor(() => (lastFrame() ?? "").includes("第 199 行"));
    expect(lastFrame() ?? "").toContain(t("input.hint.ready"));

    stdin.write("\u001b[5~");
    await waitFor(() => (lastFrame() ?? "").includes(t("input.hint.scrolling")));
    unmount();
  });

  it("Ctrl+L 把显示起点推到末尾；那一段换过记忆之后接着画新的那份", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({
      sessionUpdate: "user_message",
      message: { id: "m1", created_at: 1, role: AgentNS.Role.User, content: "旧问题" },
    });
    rig.emit({
      sessionUpdate: "agent_message",
      message: { id: "m2", created_at: 2, role: AgentNS.Role.Assistant, content: "旧答复" },
    });
    await waitFor(() => (lastFrame() ?? "").includes("旧答复"));

    stdin.write("\u000c");
    await waitFor(() => !(lastFrame() ?? "").includes("旧答复"));

    rig.emit({ sessionUpdate: "_message_removed", message_id: "m1", removed: 2 });
    rig.emit({
      sessionUpdate: "agent_message",
      message: {
        id: "break-1",
        created_at: 3,
        role: AgentNS.Role.Assistant,
        content: "接手：见交接文档",
      },
    });
    await waitFor(() => (lastFrame() ?? "").includes("接手：见交接文档"));
    unmount();
  });

  it("候选是浮层：弹出来不顶走正文（转录区那几行一条不矮），下沿贴着输入块上沿", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitReady(lastFrame);
    for (let i = 0; i < 30; i += 1) {
      rig.emit({
        sessionUpdate: "user_message",
        message: { id: `m${i}`, created_at: i, role: AgentNS.Role.User, content: `第 ${i} 行` },
      });
    }
    await waitFor(() => (lastFrame() ?? "").includes("第 29 行"));
    const before = (lastFrame() ?? "").split("\n");
    const bottomBefore = inputRowOf(before.join("\n"));

    stdin.write("/c");
    await waitFor(() => (lastFrame() ?? "").includes("/clear"));
    const after = (lastFrame() ?? "").split("\n");

    expect(after[0]).toBe(before[0]);
    expect(inputRowOf(after.join("\n"))).toBe(bottomBefore);
    expect(inputRowOf(after.join("\n"))).toBe(rowOf(after.join("\n"), "/clear") + 2);
    unmount();
  });

  it("斜杠菜单自底部锚定：首项紧贴输入框，其余候选向上生长", async () => {
    const { stdin, lastFrame, unmount } = mountChat();
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("/c");
    await waitFor(() => (lastFrame() ?? "").includes("/clear"));
    const frame = lastFrame() ?? "";
    const clear = rowOf(frame, "/clear");
    const config = rowOf(frame, "/config");
    expect(clear).toBeGreaterThanOrEqual(0);
    expect(config).toBeGreaterThanOrEqual(0);
    expect(config).toBeLessThan(clear);
    expect(inputRowOf(frame)).toBe(clear + 2);
    expect(frame.split("\n")[clear]).toContain("▪");
    unmount();
  });

  const highlightedCommand = (frame: string): string | null => {
    for (const row of frame.split("\n")) {
      const match = /^\s*▪ (\S+)/.exec(row);
      if (match) return match[1]!;
    }
    return null;
  };

  it("菜单打开时 ↑ 选上一条、↓ 选下一条，到顶/底才环绕", async () => {
    const { stdin, lastFrame, unmount } = mountChat();
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("/");
    await waitUntilRenderFlush();
    const hints = matchCommandHints("");
    const name = (i: number) => `/${hints[i]!.name}`;
    expect(hints.length).toBeGreaterThan(2);
    expect(highlightedCommand(lastFrame() ?? "")).toBe(name(0));

    stdin.write("\u001b[A");
    await waitUntilRenderFlush();
    expect(highlightedCommand(lastFrame() ?? "")).toBe(name(1));

    stdin.write("\u001b[B");
    await waitUntilRenderFlush();
    expect(highlightedCommand(lastFrame() ?? "")).toBe(name(0));

    stdin.write("\u001b[B");
    await waitUntilRenderFlush();
    expect(highlightedCommand(lastFrame() ?? "")).toBe(name(hints.length - 1));

    stdin.write("\u001b[A");
    await waitUntilRenderFlush();
    expect(highlightedCommand(lastFrame() ?? "")).toBe(name(0));
    unmount();
  });
});

describe("AI 占位：发送即出现，真实消息接上", () => {
  const pendingPhase = () => t("phase.waitingFirstToken");
  const connectingPhase = () => t("phase.connecting");

  it("回车发送那一刻就出现 AI 占位（不等宿主推回消息）", async () => {
    let releasePush: (() => void) | undefined;
    const rig = makeRig({
      reply: (procedure) => {
        if (procedure !== "session.push") return undefined;
        return new Promise((resolve) => {
          releasePush = () => resolve({ session_id: "sess-1", message_id: "sess-1-u-new" });
        });
      },
    });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitReady(lastFrame);
    stdin.write("你好");
    await waitUntilRenderFlush();
    stdin.write("\r");
    await waitFor(() => (lastFrame() ?? "").includes(connectingPhase()));
    const frame = lastFrame() ?? "";
    expect(countOf(frame, t("msg.aiHeader"))).toBe(1);
    expect(countOf(frame, connectingPhase())).toBe(1);
    expect(countOf(frame, pendingPhase())).toBe(0);
    expect(countOf(frame, t("msg.pendingReply"))).toBe(0);
    expect(frame).toContain("你好");
    releasePush?.();
    unmount();
  });

  it("真实 assistant 到达后占位让位：不重复、不闪", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitReady(lastFrame);
    await submit(stdin, lastFrame, "你好");
    await waitFor(() => (lastFrame() ?? "").includes(connectingPhase()));

    rig.emit({ sessionUpdate: "state_update", state: "working" });
    rig.emit({
      sessionUpdate: "user_message",
      message: { id: "u1", created_at: 1, role: AgentNS.Role.User, content: "你好" },
    });
    await waitUntilRenderFlush();
    expect(countOf(lastFrame() ?? "", t("msg.aiHeader"))).toBe(1);
    expect(countOf(lastFrame() ?? "", connectingPhase())).toBe(2);
    expect(countOf(lastFrame() ?? "", pendingPhase())).toBe(0);

    rig.emit({
      sessionUpdate: "agent_message",
      message: {
        id: "a1",
        created_at: 2,
        role: AgentNS.Role.Assistant,
        status: AgentNS.MessageStatus.Pending,
      },
    });
    await waitUntilRenderFlush();
    let frame = lastFrame() ?? "";
    expect(countOf(frame, t("msg.aiHeader"))).toBe(1);
    expect(countOf(frame, connectingPhase())).toBe(2);
    expect(countOf(frame, pendingPhase())).toBe(0);

    rig.emit({ sessionUpdate: "_request_open", message_id: "a1" });
    await waitFor(() => (lastFrame() ?? "").includes(pendingPhase()));
    frame = lastFrame() ?? "";
    expect(countOf(frame, t("msg.aiHeader"))).toBe(1);
    expect(countOf(frame, connectingPhase())).toBe(0);
    expect(countOf(frame, pendingPhase())).toBe(2);

    rig.emit({
      sessionUpdate: "agent_thought_chunk",
      message_id: "a1",
      content: { type: "text", text: "先想" },
    });
    await waitFor(() => (lastFrame() ?? "").includes("先想"));
    frame = lastFrame() ?? "";
    expect(countOf(frame, pendingPhase())).toBe(0);
    expect(countOf(frame, t("phase.thinking"))).toBe(1);
    expect(countOf(frame, t("msg.aiHeader"))).toBe(1);

    rig.emit({
      sessionUpdate: "agent_message_chunk",
      message_id: "a1",
      content: { type: "text", text: "第一句" },
    });
    await waitFor(() => (lastFrame() ?? "").includes("第一句"));
    frame = lastFrame() ?? "";
    expect(countOf(frame, pendingPhase())).toBe(0);
    expect(countOf(frame, t("phase.thinking"))).toBe(0);
    expect(countOf(frame, t("phase.streaming"))).toBe(1);
    expect(countOf(frame, t("msg.aiHeader"))).toBe(1);
    expect(countOf(frame, "第一句")).toBe(1);

    rig.emit({
      sessionUpdate: "agent_message",
      message: {
        id: "a1",
        created_at: 2,
        role: AgentNS.Role.Assistant,
        status: AgentNS.MessageStatus.Completed,
        content: "第一句说完了",
      },
    });
    rig.emit({ sessionUpdate: "state_update", state: "idle" });
    await waitFor(() => (lastFrame() ?? "").includes("第一句说完了"));
    frame = lastFrame() ?? "";
    expect(countOf(frame, t("msg.aiHeader"))).toBe(1);
    expect(countOf(frame, pendingPhase())).toBe(0);
    expect(countOf(frame, t("phase.streaming"))).toBe(0);
    expect(countOf(frame, "第一句说完了")).toBe(1);
    unmount();
  });

  it("中断后再次发送：被中断的空 assistant 被移除也不出两个 AI 占位", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await submit(stdin, lastFrame, "你好");
    rig.emit({ sessionUpdate: "state_update", state: "working" });
    rig.emit({
      sessionUpdate: "user_message",
      message: { id: "u1", created_at: 1, role: AgentNS.Role.User, content: "你好" },
    });
    rig.emit({
      sessionUpdate: "agent_message",
      message: {
        id: "a1",
        created_at: 2,
        role: AgentNS.Role.Assistant,
        status: AgentNS.MessageStatus.Pending,
      },
    });
    rig.emit({ sessionUpdate: "_request_open", message_id: "a1" });
    await waitFor(() => (lastFrame() ?? "").includes(pendingPhase()));
    rig.emit({
      sessionUpdate: "agent_message",
      message: {
        id: "a1",
        created_at: 2,
        role: AgentNS.Role.Assistant,
        status: AgentNS.MessageStatus.Aborted,
      },
    });
    rig.emit({ sessionUpdate: "state_update", state: "idle" });
    await waitFor(() => !(lastFrame() ?? "").includes(pendingPhase()));
    await submit(stdin, lastFrame, "再来");
    rig.emit({ sessionUpdate: "state_update", state: "working" });
    rig.emit({ sessionUpdate: "_message_removed", message_id: "a1", removed: 1 });
    rig.emit({
      sessionUpdate: "user_message",
      message: { id: "u2", created_at: 3, role: AgentNS.Role.User, content: "再来" },
    });
    rig.emit({
      sessionUpdate: "agent_message",
      message: {
        id: "a2",
        created_at: 4,
        role: AgentNS.Role.Assistant,
        status: AgentNS.MessageStatus.Pending,
      },
    });
    rig.emit({ sessionUpdate: "_request_open", message_id: "a2" });
    await waitFor(() => (lastFrame() ?? "").includes(pendingPhase()));
    const frame = lastFrame() ?? "";
    expect(countOf(frame, t("msg.aiHeader"))).toBe(1);
    expect(countOf(frame, pendingPhase())).toBe(2);
    expect(countOf(frame, t("msg.pendingReply"))).toBe(0);
    unmount();
  });

  it("投递被拒：AI 占位当场撤下，不留僵尸", async () => {
    const rig = makeRig({
      reply: (procedure) => {
        if (procedure === "session.push") throw new Error("被拒了");
        return undefined;
      },
    });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitReady(lastFrame);
    stdin.write("发不出去");
    await waitUntilRenderFlush();
    stdin.write("\r");
    await waitFor(() => (lastFrame() ?? "").includes("被拒了"));
    const frame = lastFrame() ?? "";
    expect(countOf(frame, pendingPhase())).toBe(0);
    expect(countOf(frame, connectingPhase())).toBe(0);
    expect(frame.split("\n").some((row) => row.trim() === t("msg.aiHeader"))).toBe(false);
    unmount();
  });

  it("取消后回到 idle：占位撤下", async () => {
    const rig = makeRig({
      reply: (procedure, params) => {
        if (procedure === "session.cancel") {
          return {
            session: sessionRow((params as { session_id: string }).session_id, {
              state: "idle",
            }),
          };
        }
        return undefined;
      },
    });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitReady(lastFrame);
    await submit(stdin, lastFrame, "停下");
    await waitFor(() => (lastFrame() ?? "").includes(connectingPhase()));
    rig.emit({ sessionUpdate: "state_update", state: "working" });
    await waitFor(() => (lastFrame() ?? "").includes(t("input.hint.working")));
    stdin.write("\u001b");
    await waitFor(() => rig.procedures().includes("session.cancel"));
    rig.emit({ sessionUpdate: "state_update", state: "idle" });
    await waitFor(() => !(lastFrame() ?? "").includes(connectingPhase()));
    const frame = lastFrame() ?? "";
    expect(countOf(frame, t("msg.aiHeader"))).toBe(0);
    expect(countOf(frame, pendingPhase())).toBe(0);
    unmount();
  });

  it("交接开始：占位立即撤下", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitReady(lastFrame);
    await submit(stdin, lastFrame, "交接前");
    await waitFor(() => (lastFrame() ?? "").includes(connectingPhase()));
    rig.emit({ sessionUpdate: "_handoff", handing_off: true });
    await waitFor(() => !(lastFrame() ?? "").includes(connectingPhase()));
    expect(countOf(lastFrame() ?? "", t("msg.aiHeader"))).toBe(0);
    unmount();
  });

  it("已经在忙时再发一条：不叠第二个 AI 占位", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitReady(lastFrame);
    rig.emit({ sessionUpdate: "state_update", state: "working" });
    rig.emit({
      sessionUpdate: "agent_message",
      message: {
        id: "a1",
        created_at: 1,
        role: AgentNS.Role.Assistant,
        status: AgentNS.MessageStatus.Pending,
      },
    });
    rig.emit({
      sessionUpdate: "agent_message_chunk",
      message_id: "a1",
      content: { type: "text", text: "正在说" },
    });
    await waitFor(() => (lastFrame() ?? "").includes("正在说"));
    stdin.write("排队的话");
    await waitUntilRenderFlush();
    stdin.write("\r");
    await waitFor(() => rig.procedures().filter((one) => one === "session.push").length === 1);
    await waitUntilRenderFlush();
    const frame = lastFrame() ?? "";
    expect(countOf(frame, t("msg.aiHeader"))).toBe(1);
    expect(countOf(frame, pendingPhase())).toBe(0);
    expect(countOf(frame, connectingPhase())).toBe(0);
    expect(countOf(frame, t("phase.streaming"))).toBe(1);
    expect(countOf(frame, "正在说")).toBe(1);
    unmount();
  });

  it("简洁模式：发送后仍显示 AI 占位，内容到了再换", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({
      rig,
      props: { initialViewMode: "brief" },
    });
    await waitReady(lastFrame);
    await submit(stdin, lastFrame, "简洁档问一句");
    await waitFor(() => (lastFrame() ?? "").includes(connectingPhase()));
    expect(countOf(lastFrame() ?? "", t("msg.aiHeader"))).toBe(1);
    rig.emit({
      sessionUpdate: "agent_message",
      message: {
        id: "a-brief",
        created_at: 1,
        role: AgentNS.Role.Assistant,
        status: AgentNS.MessageStatus.Pending,
      },
    });
    rig.emit({
      sessionUpdate: "agent_message_chunk",
      message_id: "a-brief",
      content: { type: "text", text: "简洁回答" },
    });
    await waitFor(() => (lastFrame() ?? "").includes("简洁回答"));
    const frame = lastFrame() ?? "";
    expect(countOf(frame, pendingPhase())).toBe(0);
    expect(countOf(frame, t("phase.streaming"))).toBe(0);
    expect(countOf(frame, t("msg.aiHeader"))).toBe(1);
    unmount();
  });

  it("滚上看历史时发送：回到底部并看到 AI 占位", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitReady(lastFrame);
    for (let i = 0; i < 40; i += 1) {
      rig.emit({
        sessionUpdate: "user_message",
        message: { id: `h${i}`, created_at: i, role: AgentNS.Role.User, content: `历史 ${i}` },
      });
    }
    await waitFor(() => (lastFrame() ?? "").includes("历史 39"));
    stdin.write("\u001b[5~");
    await waitFor(() => (lastFrame() ?? "").includes(t("input.hint.scrolling")));
    await submit(stdin, lastFrame, "滚着发");
    await waitFor(() => (lastFrame() ?? "").includes(connectingPhase()));
    const frame = lastFrame() ?? "";
    expect(frame).toContain(t("input.hint.ready"));
    expect(countOf(frame, t("msg.aiHeader"))).toBe(1);
    unmount();
  });

  it("小终端（40×12）：发送后占位仍看得见、界面不崩", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({
      rig,
      size: { columns: 40, rows: 12 },
    });
    await waitFor(() => (lastFrame() ?? "").includes("Enter"));
    stdin.write("小屏");
    await waitUntilRenderFlush();
    stdin.write("\r");
    await waitFor(() => (lastFrame() ?? "").includes(connectingPhase()));
    const frame = lastFrame() ?? "";
    expect(countOf(frame, connectingPhase())).toBe(1);
    unmount();
  });
});

describe("流式增量：正在写的那一条读增量，定稿之后读整条", () => {
  const placeholder = (id = "a-1"): AgentNS.Message =>
    ({
      id,
      created_at: 1,
      role: AgentNS.Role.Assistant,
      status: AgentNS.MessageStatus.Pending,
    }) as AgentNS.Message;

  const say = (rig: Rig, text: string, id = "a-1") =>
    rig.emit({
      sessionUpdate: "agent_message_chunk",
      message_id: id,
      content: { type: "text", text },
    });

  const think = (rig: Rig, text: string, id = "a-1") =>
    rig.emit({
      sessionUpdate: "agent_thought_chunk",
      message_id: id,
      content: { type: "text", text },
    });

  it("流式期间屏幕逐片长出来：每一片之后那一行都变了", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));

    rig.emit({ sessionUpdate: "agent_message", message: placeholder() });
    await waitUntilRenderFlush();

    say(rig, "Hel");
    await waitFor(() => (lastFrame() ?? "").includes("Hel"));
    const first = lastFrame() ?? "";
    expect(first).not.toContain("Hello");
    expect(countOf(first, t("msg.aiHeader"))).toBe(1);

    say(rig, "lo,");
    await waitFor(() => (lastFrame() ?? "").includes("Hello,"));
    const second = lastFrame() ?? "";
    expect(second).not.toContain("world");

    say(rig, " world");
    await waitFor(() => (lastFrame() ?? "").includes("Hello, world"));
    const third = lastFrame() ?? "";

    expect(second).not.toBe(first);
    expect(third).not.toBe(second);
    expect(countOf(third, t("msg.aiHeader"))).toBe(1);
    unmount();
  });

  it("推理增量进推理那一段：与正文各占各的段，不并成一行", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));

    rig.emit({ sessionUpdate: "agent_message", message: placeholder() });
    think(rig, "先想");
    await waitFor(() => (lastFrame() ?? "").includes("先想"));
    think(rig, "一步");
    await waitFor(() => (lastFrame() ?? "").includes("先想一步"));

    say(rig, "结论在这里");
    await waitFor(() => (lastFrame() ?? "").includes("结论在这里"));

    const frame = lastFrame() ?? "";
    expect(rowOf(frame, "先想一步")).toBeGreaterThanOrEqual(0);
    expect(rowOf(frame, "先想一步")).toBeLessThan(rowOf(frame, "结论在这里"));
    expect(countOf(frame, t("msg.aiHeader"))).toBe(1);
    unmount();
  });

  it("定稿那一条到了以后读整条：不留重复，也不把增量残片留在屏上", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));

    rig.emit({ sessionUpdate: "agent_message", message: placeholder() });
    say(rig, "半句");
    await waitFor(() => (lastFrame() ?? "").includes("半句"));

    const finished = {
      ...placeholder(),
      status: AgentNS.MessageStatus.Completed,
      content: "半句说完的整段话",
      finish_reason: AgentNS.FinishReason.Stop,
      usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
    } as unknown as AgentNS.Message;
    rig.emit({ sessionUpdate: "agent_message", message: finished });
    await waitFor(() => (lastFrame() ?? "").includes("半句说完的整段话"));

    const frame = lastFrame() ?? "";
    expect(countOf(frame, "半句")).toBe(1);
    expect(countOf(frame, t("msg.aiHeader"))).toBe(1);

    expect(messageToLines(finished, 80, { text: "半句", reasoning: "想过" })).toEqual(
      messageToLines(finished, 80),
    );
    unmount();
  });

  it("打开会话时已经在写的那一条：前截在整条里、后截在增量里，两截接上不长丢字", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));

    const live = {
      ...placeholder(),
      status: AgentNS.MessageStatus.Writing,
      content: "前半段",
    } as unknown as AgentNS.Message;
    rig.emit({ sessionUpdate: "agent_message", message: live });
    await waitFor(() => (lastFrame() ?? "").includes("前半段"));

    say(rig, "尾巴");
    await waitFor(() => (lastFrame() ?? "").includes("前半段尾巴"));
    expect(countOf(lastFrame() ?? "", "前半段尾巴")).toBe(1);
    unmount();
  });

  it("缓存失效：同一 message 对象、增量变了，`cachedMessageToLines` 必须重算", () => {
    const message = placeholder();
    const first = cachedMessageToLines(message, 80, { text: "一", reasoning: "" });
    expect(first.map((line) => line.text).join("")).toContain("一");

    const second = cachedMessageToLines(message, 80, { text: "一二", reasoning: "" });
    expect(second).not.toBe(first);
    expect(second.map((line) => line.text).join("")).toContain("一二");

    const third = cachedMessageToLines(message, 80, { text: "一二", reasoning: "想" });
    expect(third).not.toBe(second);
    expect(third.map((line) => line.text).join("")).toContain("想");

    expect(cachedMessageToLines(message, 80, { text: "一二", reasoning: "想" })).toBe(third);
  });
});

describe("输入块：不画分隔线，靠左竖线与底色划开", () => {
  it("输入区不再画分隔线：上去一行是块自己的上内边距", async () => {
    const { lastFrame, unmount } = mountChat();
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    const frame = lastFrame() ?? "";
    expect(frame).not.toContain("───");
    expect(frame.split("\n")[inputRowOf(frame) - 1] ?? "").toMatch(/^\s*$/);
    unmount();
  });
});

describe("本机宿主断了：请上级重新 ensureHost 并重连", () => {
  it("收到断连通知就退出，并把当前会话与视图模式交回去", async () => {
    const rig = makeRig();
    let fire: (() => void) | undefined;
    (rig.handles as { watchLost?: (listener: () => void) => () => void }).watchLost = (
      listener,
    ) => {
      fire = listener;
      return () => {};
    };
    const { lastFrame, waitUntilExit, unmount } = mountChat({ rig });
    await waitReady(lastFrame);

    fire?.();

    await expect(waitUntilExit()).resolves.toMatchObject({
      reconnectHost: "lost",
      session_id: rig.session_id,
      view_mode: "detailed",
    });
    unmount();
  });
});

describe("空闲响铃（bell_on_idle）", () => {
  const form = (): FakeFormRow =>
    ({
      id: "q1",
      session_id: "sess-1",
      message: "要交接吗？",
      requestedSchema: { type: "object", properties: {} },
      blocking: true,
      buttons: [],
      created_at: 1,
    }) as unknown as FakeFormRow;

  function clockSkew() {
    const realNow = Date.now.bind(Date);
    let skew = 0;
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + skew);
    return { advance: (ms: number) => (skew += ms) };
  }

  afterEach(() => vi.restoreAllMocks());

  it("忙完且已十秒没按键：响一声；回到忙碌再忙完还能再响", async () => {
    const clock = clockSkew();
    const ringBell = vi.fn();
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig, deps: { ringBell } });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    expect(ringBell).not.toHaveBeenCalled();

    rig.emit({ sessionUpdate: "state_update", state: "working" });
    await waitFor(() => (lastFrame() ?? "").includes(t("input.hint.working")));
    clock.advance(10_000);
    rig.emit({ sessionUpdate: "state_update", state: "idle" });
    await waitFor(() => ringBell.mock.calls.length === 1);
    expect(ringBell).toHaveBeenCalledTimes(1);

    rig.emit({ sessionUpdate: "state_update", state: "working" });
    await waitFor(() => (lastFrame() ?? "").includes(t("input.hint.working")));
    clock.advance(10_000);
    rig.emit({ sessionUpdate: "state_update", state: "idle" });
    await waitFor(() => ringBell.mock.calls.length === 2);
    unmount();
  });

  it("刚按过键（不到十秒）：不响", async () => {
    clockSkew();
    const ringBell = vi.fn();
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig, deps: { ringBell } });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));

    rig.emit({ sessionUpdate: "state_update", state: "working" });
    await waitFor(() => (lastFrame() ?? "").includes(t("input.hint.working")));
    stdin.write("a");
    await waitUntilRenderFlush();
    rig.emit({ sessionUpdate: "state_update", state: "idle" });
    await waitFor(() => (lastFrame() ?? "").includes(t("input.hint.ready")));
    await waitUntilRenderFlush();
    expect(ringBell).not.toHaveBeenCalled();
    unmount();
  });

  it("设置 bell_on_idle 关着：再闲也不响", async () => {
    const clock = clockSkew();
    const ringBell = vi.fn();
    const rig = makeRig({
      settings: { default_model: MODEL_ID, default_agent: "default", bell_on_idle: false },
    });
    const { lastFrame, unmount } = mountChat({ rig, deps: { ringBell } });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));

    rig.emit({ sessionUpdate: "state_update", state: "working" });
    await waitFor(() => (lastFrame() ?? "").includes(t("input.hint.working")));
    clock.advance(30_000);
    rig.emit({ sessionUpdate: "state_update", state: "idle" });
    await waitFor(() => (lastFrame() ?? "").includes(t("input.hint.ready")));
    await waitUntilRenderFlush();
    expect(ringBell).not.toHaveBeenCalled();
    unmount();
  });

  it("宿主出表要作答、且已十秒没按键：响一声", async () => {
    const clock = clockSkew();
    const ringBell = vi.fn();
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig, deps: { ringBell } });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));

    rig.emit({ sessionUpdate: "state_update", state: "working" });
    await waitFor(() => (lastFrame() ?? "").includes(t("input.hint.working")));
    clock.advance(10_000);
    rig.emit({ sessionUpdate: "_form", forms: [form()] });
    await waitFor(() => ringBell.mock.calls.length === 1);
    expect(ringBell).toHaveBeenCalledTimes(1);
    unmount();
  });
});

describe("多行草稿：CRLF 收成 LF，换行被画成两行", () => {
  it("直达的 \\r\\n 不留在草稿里：光标在第二行行首时两行前缀一样宽，发出的正文只有 \\n", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitReady(lastFrame);

    stdin.write("第一行\r\n第二行");
    await waitFor(() => (lastFrame() ?? "").includes("第二行"));
    stdin.write("\u001b[H");
    await waitUntilRenderFlush();

    const rows = normalised(lastFrame() ?? "").split("\n");
    const at = rows.findIndex((row) => row.includes("第一行"));
    const indent = (row: string): number => row.length - row.trimStart().length;
    expect(rows[at]).toContain("第一行");
    expect(rows[at + 1]).toContain("第二行");
    expect(indent(rows[at + 1]!)).toBe(indent(rows[at]!));
    expect(rows[at + 1]).not.toContain("\r");

    stdin.write("\r");
    await waitFor(() => rig.procedures().includes("session.push"));
    expect(rig.lastParams("session.push")).toMatchObject({ content: "第一行\n第二行" });
    unmount();
  });
});

describe("括号粘贴多行：整段进草稿，一行不少、一字不吞", () => {
  it("外部复制的 CRLF 多行文本：草稿三行都在，发出去只有 LF", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitReady(lastFrame);

    stdin.write("\u001b[200~甲行一\r\n乙行二\r\n丙行三\u001b[201~");
    await waitFor(() => (lastFrame() ?? "").includes("丙行三"));
    await waitUntilRenderFlush();

    const rows = normalised(lastFrame() ?? "").split("\n");
    for (const needle of ["甲行一", "乙行二", "丙行三"]) {
      const at = rows.findIndex((row) => row.includes(needle));
      expect(at).toBeGreaterThanOrEqual(0);
      expect(rows[at]).not.toContain("\r");
    }

    stdin.write("\r");
    await waitFor(() => rig.procedures().includes("session.push"));
    expect(rig.lastParams("session.push")).toMatchObject({ content: "甲行一\n乙行二\n丙行三" });
    unmount();
  });
});

describe("输入行渲染：光标格落在算出来的那一格，行满时不挤掉行首的字", () => {
  it("硬换行后光标在第二行行首：光标底色格就是第二行的第一个字", async () => {
    await withAnsiColors(async () => {
      const rig = makeRig();
      const { stdin, lastFrame, unmount } = mountChat({ rig });
      await waitReady(lastFrame);
      stdin.write("第一行");
      await waitFor(() => (lastFrame() ?? "").includes("第一行"));
      stdin.write("\u000a");
      await waitUntilRenderFlush();
      stdin.write("第二行");
      await waitFor(() => (lastFrame() ?? "").includes("第二行"));
      stdin.write("\u001b[H");
      await waitUntilRenderFlush();

      const rows = normalised(lastFrame() ?? "").split("\n");
      const at = rows.findIndex((row) => row.replace(/\u001b\[[0-9;]*m/g, "").includes("第二行"));
      expect(at).toBeGreaterThan(0);
      const cells = ansiCells(rows[at]!);
      const first = cells.find((cell) => cell.ch === "第");
      expect(first?.bg).toBe(theme.brand[0]);
      unmount();
    });
  });

  it("一行写满后：行首的字一个不丢，光标独占下一行；再敲一个字才折到第二行", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitReady(lastFrame);
    const width = chatInputWidth(100);
    const filled = "a".repeat(width);
    stdin.write(filled);
    await waitFor(() => (lastFrame() ?? "").includes(filled));
    await waitUntilRenderFlush();

    const rowsOf = () => normalised(lastFrame() ?? "").split("\n");
    const lineAt = () => rowsOf().find((row) => row.includes("aaaa")) ?? "";
    expect(lineAt().split("a").length - 1).toBe(width);

    stdin.write("b");
    await waitFor(() => (lastFrame() ?? "").includes("b"));
    await waitUntilRenderFlush();
    const rows = rowsOf();
    const head = rows.findIndex((row) => row.includes("aaaa"));
    expect(rows[head]!.split("a").length - 1).toBe(width);
    expect(rows[head] ?? "").not.toContain("b");
    expect(rows[head + 1]).toContain("b");
    unmount();
  });
});

describe("主题切换：当场重绘，不重启会话也不丢已有消息", () => {
  afterEach(() => {
    setDetectedTheme({ mode: "dark" });
    applyThemePreference("auto");
  });

  it("/theme light：既有消息按浅色重绘（不吃旧缓存），会话内容仍在", async () => {
    setDetectedTheme({ mode: "dark" });
    applyThemePreference("auto");
    await withAnsiColors(async () => {
      const rig = makeRig({
        reply: (procedure) =>
          procedure === "session.open"
            ? {
                session: sessionRow("sess-1"),
                messages: [
                  { id: "u-1", created_at: 1, role: AgentNS.Role.User, content: "你好" },
                  {
                    id: "a-1",
                    created_at: 2,
                    role: AgentNS.Role.Assistant,
                    content: "在的\n```ts\nconst x = 1\n```",
                  },
                ],
                inbox: [],
              }
            : undefined,
      });
      const { stdin, lastFrame, unmount } = mountChat({ rig });
      await waitReady(lastFrame);
      await waitFor(() => (lastFrame() ?? "").includes("在的"));
      const darkBrand = theme.brand[2];
      const darkKeyword = syntax.keyword?.color;
      const before = ansiCells(lastFrame() ?? "");
      expect(before.some((cell) => cell.ch === "A" && cell.fg === darkBrand)).toBe(true);
      expect(before.some((cell) => cell.fg === darkKeyword)).toBe(true);

      await submit(stdin, lastFrame, "/theme light");
      await waitFor(() =>
        (lastFrame() ?? "").includes(t("cmd.theme.done", { mode: t("cmd.theme.light") })),
      );

      const frame = lastFrame() ?? "";
      expect(frame).toContain("你好");
      expect(frame).toContain("在的");
      const cells = ansiCells(frame);
      expect(cells.some((cell) => cell.ch === "A" && cell.fg === theme.brand[2])).toBe(true);
      expect(cells.some((cell) => cell.fg === darkBrand)).toBe(false);
      expect(cells.some((cell) => cell.fg === syntax.keyword?.color)).toBe(true);
      expect(cells.some((cell) => cell.fg === darkKeyword)).toBe(false);
      unmount();
    });
  });
});
