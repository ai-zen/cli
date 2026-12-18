/**
 * 会话主屏（`chat.tsx`）的护栏：一屏之内那条主链路上的行为。
 *
 * 为什么这一册这么长、而且换掉了旧版的假会话：主屏读的每一格都是**镜像派生**的，所以只有把真的
 * `ChatSession` 与真的 `SessionRegistry` 挂在一个假宿主上（`test-support/fake-connection.ts`），
 * 断言才对得上线上那一趟：发一句就是 `session.push` 那一条、忙闲是 `state_update` 那一片折出来的、
 * 「这一段没了」是 `_session { session: null }` 那一片。换一个假会话对象，那些片就全成了用例自己编的。
 *
 * 这一层只钉三类事：
 *
 * 1. **读口**：屏上画的是会话那一面此刻的交待（忙闲、两道闸、交接、排队区、子代理栏、用量）；
 * 2. **投递与按键**：回车走哪条过程、什么时候先开闸、Esc / Ctrl+C / Ctrl+R 各在什么状态下做什么；
 * 3. **宿主那几件「不在这一段上」的事**：通知（`_notice` / `notice.clear`）、表单（`form.filled` →
 *    `form.answer`）、素材（`asset.get`）。
 *
 * 过程表那一层（有没有那一条、入参出参对不对）由 `session.test.ts` / `handlers.test.ts` 在真宿主上钉；
 * 这一册的假宿主动词一律按过程名记流水，断言「调了哪一条、给了什么」，不校验 schema。
 */
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { pathsFor } from "@ai-zen/agents-sdk/host";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "ink-testing-library";
import { AgentNS } from "@ai-zen/agents-core";
import type { SessionUpdate } from "@ai-zen/agents-sdk";
import { ClientError } from "@ai-zen/agents-sdk/server-client";
import type { HostConnection } from "@ai-zen/agents-sdk/server-client";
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
import { forgetAssetFacts, rememberAssetFacts } from "../../user-content.js";
import { forgetSubAgentEndings } from "../../subagent-status.js";
import { getCommandHints } from "../../commands/registry.js";
import type { CommandApi } from "../../commands/types.js";
import type { ClipboardTextResult } from "../../clipboard.js";
import { Chat, type ChatDeps, type ChatScreenProps } from "./chat.js";
import { cachedMessageToLines, messageToLines } from "./messages-view.js";
import { benchClock, until as benchUntil, type BenchClock } from "../../test-support/clock.js";
import { settingRows } from "../../test-support/settings.js";

/** 独立的临时 `AI_ZEN_DIR`：登记表会写 `last-session.json`（`rememberSession`） */
const zen = useTempAiZenDir("aiz-chat-test-");

// ─────────────────────────────── 剪贴板桩 ───────────────────────────────

/** 剪贴板桩：不打桩就会真去 spawn `pbpaste` / `wl-paste` */
const clipboardMock = vi.hoisted(() => ({
  image: { kind: "none" } as {
    kind: string;
    image?: { base64: string; mime: string };
    bytes?: number;
  },
  text: { kind: "unavailable" } as ClipboardTextResult,
  /** 屏幕传进来的单张字节上限（断言「这一层不比大小」用） */
  maxBytes: 0,
}));

// ─────────────────────────────── 等帧的小工具 ───────────────────────────────

/** 让出几拍宏任务：帧是在 commit 里画的，而 `useInput` 的订阅落在 passive effect 里（排在画帧之后） */
const settle = async (turns = 2) => {
  for (let turn = 0; turn < turns; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

const flush = async (ms = 4) => {
  await settle(1);
  await new Promise((resolve) => setTimeout(resolve, ms));
};

/**
 * 轮询到条件成立（上限 `ms`）；合帧是 60ms，拿固定 `flush(20)` 赌就是玄学。
 *
 * 环与钟在台面那一份里（`test-support/clock.ts`），这里只把这一册的「等一会儿」钉在 `flush` 那一拍：
 * 它比台面缺省那一格多扫一拍 `settle`（让 React 把这一帧画完），所以另起一个同一格钟的 `wait`。
 */
const chatClock: BenchClock = { now: benchClock.now, wait: (ms) => flush(ms) };

const waitFor = (predicate: () => boolean, ms = 10_000): Promise<void> =>
  benchUntil(predicate, predicate.toString(), ms, 1, chatClock);

/** 找出包含某片段的行号（-1 = 没渲染） */
const rowOf = (frame: string, needle: string) =>
  frame.split("\n").findIndex((row) => row.includes(needle));

/**
 * 输入框那一行的行号（-1 = 没渲染）。
 *
 * 从前靠「最后一条 `─` 分隔线的下一行」，再后来靠缩进 / `❯` / `┃`。这一版把提示符拿掉了、竖线也换成
 * 了实心色块（明文里只是一个空格），于是改认结构：块里元信息那一行（带模型名）的上一行就是输入行。
 * 草稿不止一行时它只给得出最后那一行 —— 用到这个桩的用例都是单行草稿。
 */
const inputRowOf = (frame: string): number => rowOf(frame, MODEL_NAME) - 1;

/** 取帧里输入框那一行的内容 */
const inputLineOf = (frame: string): string => frame.split("\n")[inputRowOf(frame)] ?? "";

/** 状态栏把「数字 + 单位」用不换行空格绑定，断言前统一归一化 */
const normalised = (frame: string): string => frame.replace(/\u00a0/g, " ");

/** 一句话在帧里出现了几次（「同一条提示只说一次」这类断言用） */
const countOf = (frame: string, needle: string): number => frame.split(needle).length - 1;

/** 等到输入区真的能收到键（会话就绪）：敲一个字符看输入框有没有回显，随即退格清掉 */
const waitUntilEditable = async (
  stdin: { write: (data: string) => void },
  lastFrame: () => string | undefined,
) => {
  // 一次只敲一个 z，然后**等到它上屏**再决定：写死一拍再敲第二个的话，帧还没出来就多敲了一个，
  // 而后面只退一格 —— 草稿里就留下一个 z（这一条曾经抖成过「看这两张z」）。
  for (let attempt = 0; attempt < 30; attempt++) {
    stdin.write("z");
    for (let spin = 0; spin < 12; spin++) {
      await flush(8);
      if (inputLineOf(lastFrame() ?? "").includes("z")) {
        stdin.write("\u007f");
        await flush(24);
        return;
      }
    }
  }
};

// ─────────────────────────────── 一份配置 / 一条定义 ───────────────────────────────

const MODEL_ID = "test-model";
/** 显示名：状态栏那一格摆的是这个名字（不是 id，更不带供应商前缀） */
const MODEL_NAME = "测试模型";

/** `config.get` 出参里那一格（`config.json` 那一份文档） */
function configDoc(overrides: Record<string, unknown> = {}) {
  return {
    endpoints: [{ id: "ep-1", name: "端点一", baseUrl: "https://example.test/v1", apiKey: "sk-x" }],
    models: [
      {
        id: MODEL_ID,
        name: MODEL_NAME,
        endpointId: "ep-1",
        family: "deepseek-chat",
        defaultParams: {},
      },
    ],
    imageModels: [],
    defaultModel: MODEL_ID,
    defaultAgent: "default",
    ...overrides,
  };
}

function definitionDoc(id = "default") {
  return {
    id,
    name: "Default",
    messages: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

// ─────────────────────────────── 假宿主 + 真会话层 ───────────────────────────────

/** 一次过程调用（命令层那张调用口上的） */
interface CommandCall {
  readonly method: string;
  readonly verb: "query" | "mutate";
  readonly params: Record<string, unknown>;
}

/**
 * 命令层那张调用口：按名字回答，没打桩的当场抛。
 *
 * 与 `handlers.test.ts` 那一份同一个做法 —— 命令多调了一条、或者把名字抄错了，红在用例里而不是
 * 等在界面上少一行。
 */
function fakeCommandApi(
  routes: Record<string, (params: Record<string, unknown>) => unknown>,
  calls: CommandCall[],
): CommandApi {
  const send = async (method: string, verb: "query" | "mutate", input: unknown) => {
    const params = { ...((input ?? {}) as Record<string, unknown>) };
    calls.push({ method, verb, params });
    const route = routes[method];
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

interface RigOptions {
  /** 那一段的行怎么摆（缺省 `sess-1`：活着的、`modelId: "test-model"`、`workspaceId: "ws-1"`） */
  row?: Partial<FakeSessionRow>;
  /** 库里另外那几段（续接、跨段那一类用） */
  sessions?: readonly FakeSessionRow[];
  /** 再叠一层「按过程名回答」（`config.*`、`workspace.files` 这些假宿主的缺省里没有的） */
  reply?: (procedure: string, params: unknown) => unknown;
  /** `config.get` 交回的那份配置 */
  config?: Record<string, unknown>;
  /** `settings.get` 那张表上要换的那几格（偏好那一半：不写就是出厂那一份） */
  settings?: Record<string, unknown>;
}

interface Rig {
  readonly host: FakeHost;
  readonly handles: HostHandles;
  readonly sessions: SessionRegistry;
  readonly commandApi: CommandApi;
  readonly commandCalls: CommandCall[];
  /** 那一段的 id（这一段就是屏上这一段） */
  readonly sessionId: string;
  /** 推一片给这一段的那条流 */
  readonly emit: (update: SessionUpdate) => void;
  /** 只留过程名（按发生次序） */
  readonly procedures: () => string[];
  /** 某一条过程最近的入参（没有就是 `undefined`） */
  readonly lastParams: (procedure: string) => unknown;
}

function makeRig(options: RigOptions = {}): Rig {
  const sessions = options.sessions ?? [sessionRow("sess-1", options.row ?? {})];
  const config = options.config ?? configDoc();
  // 偏好那一半（`settings.get`）：缺省把默认模型/默认助手摆成这一册那一份（与旧那一份逐格相同）
  const settings = options.settings ?? { defaultModel: MODEL_ID, defaultAgent: "default" };
  const host = fakeHost({
    sessions,
    reply: (procedure, params) => {
      const fromTest = options.reply?.(procedure, params);
      if (fromTest !== undefined) return fromTest;
      switch (procedure) {
        // 三条列表读口：台面手里那一份 `config` 文档折成三份（各交自己那一份，与真宿主同形）
        case "models.endpoints.list":
          return { endpoints: config.endpoints };
        case "models.text.list":
          return { models: config.models };
        case "models.image.list":
          return { imageModels: config.imageModels };
        case "settings.get":
          return { settings: settingRows(settings) };
        case "config.agents.get":
          return {
            definition: definitionDoc((params as { agentId?: string }).agentId ?? "default"),
          };
        case "config.agents.list":
          return [definitionDoc()];
        case "config.mcp.list":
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
              createdAt: 1,
            },
          };
        default:
          return undefined;
      }
    },
  });

  const handles = {
    api: host.handles.api,
    url: "ws://127.0.0.1:8790",
    version: "9.9.9",
    modules: ["handoff", "guard", "mcp", "upgrades"],
    procedures: [],
    connection: rawConnectionOf(host),
    close: async () => {},
  } as unknown as HostHandles;

  const commandCalls: CommandCall[] = [];
  const commandApi = fakeCommandApi(
    {
      "session.list": () => ({ sessions: [] }),
      "workspace.list": () => [],
    },
    commandCalls,
  );

  const registry = new SessionRegistry(handles, () => {});
  const sessionId = sessions[0]!.id;

  return {
    host,
    handles,
    sessions: registry,
    commandApi,
    commandCalls,
    sessionId,
    emit: (update) => host.emit(sessionId, update),
    procedures: () => host.procedures(),
    lastParams: (procedure) => {
      const found = [...host.calls].reverse().find((call) => call.procedure === procedure);
      return found?.params;
    },
  };
}

/** 底下那条原始连接：只有 `/mcp` 那一处会用到（`config.mcp.list` 不在调用口上） */
function rawConnectionOf(host: FakeHost): HostConnection {
  const api = host.handles.api as unknown as Record<
    string,
    { query(input: unknown): Promise<unknown>; mutate(input: unknown): Promise<unknown> }
  >;
  return {
    query: (name: string, input: unknown) => api[name]!.query(input),
    mutate: (name: string, input: unknown) => api[name]!.mutate(input),
    subscribe: () => {
      throw new Error("命令层不订流");
    },
    onGone: () => () => {},
    gone: false,
    close: async () => {},
  } as unknown as HostConnection;
}

// ─────────────────────────────── 挂屏 ───────────────────────────────

interface MountOptions {
  rig?: Rig;
  props?: Partial<ChatScreenProps>;
  deps?: Partial<ChatDeps>;
}

function mountChat(options: MountOptions = {}) {
  const rig = options.rig ?? makeRig();
  const deps = {
    connection: rig.handles,
    commandApi: rig.commandApi,
    sessions: rig.sessions,
    logger: () => {},
    readClipboardImage: async (_deps: unknown, maxBytes?: number) => {
      // 记下屏幕传进来的上限：上限的真相在宿主，屏幕不该自己拍
      clipboardMock.maxBytes = maxBytes ?? 0;
      return clipboardMock.image as never;
    },
    readClipboardText: async () => clipboardMock.text,
    ...options.deps,
  } as ChatDeps;
  const view = render(
    <Chat
      agentId="default"
      workspaceId="ws-1"
      sessionId={rig.sessionId}
      deps={deps}
      {...options.props}
    />,
  );
  return { ...view, rig };
}

/**
 * 等到会话那一面**开好了**。
 *
 * 判据是状态栏那句提示：会话还没进来时它是「初始化中」，进来之后才换成「Enter 发送 / 中断」那一档。
 * 不等这一下就敲键，键会落进「这一段还没有」的那些手上 —— 屏在那一瞬间什么都不做（`runSubmit` 见到
 * 没有会话就早退），于是同一条用例在慢机器上红、快机器上绿。
 */
const waitReady = async (lastFrame: () => string | undefined) => {
  await waitFor(() => {
    const frame = lastFrame() ?? "";
    return (
      frame.includes(t("input.hint.ready")) ||
      frame.includes(t("input.hint.working")) ||
      frame.includes(t("input.hint.paused")) ||
      frame.includes(t("input.hint.scrolling"))
    );
  });
};

/** 走真按键那条路提交一句（写进输入框 → 回车）。先等会话就绪，再敲 */
const submit = async (
  stdin: { write: (data: string) => void },
  lastFrame: () => string | undefined,
  text: string,
) => {
  await waitReady(lastFrame);
  stdin.write(text);
  await flush();
  stdin.write("\r");
  await flush();
};

beforeEach(() => {
  zen.pin();
  setLocale("zh");
  forgetAssetFacts();
  forgetSubAgentEndings();
  clipboardMock.image = { kind: "none" };
  clipboardMock.text = { kind: "unavailable" };
  clipboardMock.maxBytes = 0;
});

// 语言是共享的模块级状态（`isolate: false`）：这一份锁了中文，用完还原
afterEach(() => setLocale(DEFAULT_LOCALE));
afterAll(() => zen.cleanup());

// ═══════════════════════════════ 就绪与渲染 ═══════════════════════════════

describe("就绪与渲染", () => {
  it("会话就绪后渲染输入占位与状态栏身份块", async () => {
    const { lastFrame, unmount } = mountChat();
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    const frame = lastFrame() ?? "";
    expect(frame).toContain("输入消息");
    // 状态栏摆的是模型的名字（`name`），不是 id —— 更不是带供应商前缀的那个 id
    expect(frame).toContain(MODEL_NAME);
    expect(frame).not.toContain(MODEL_ID);
    unmount();
  });

  it("启动期已经知道开不出来（配置残缺）：首帧就上失败屏，且不再去开一次会话", async () => {
    const { lastFrame, unmount } = mountChat({
      // 宿主渲染好的那一句（`error.modelUnresolved`），客户端不翻译也不改写
      props: {
        bootError: "这个助手定义没有可用的模型 —— 给它挑一个模型，或者在设置里指定一个默认模型。",
      },
    });
    await flush();
    const frame = lastFrame() ?? "";
    expect(frame).toContain("无法启动会话");
    expect(frame).toContain("这个助手定义没有可用的模型");
    // 改配置的入口就在屏上（不是启动期报一句然后退出）
    expect(frame).toContain("按 k 打开配置中心");
    unmount();
  });

  it("宿主拒了开会话（真失败）：仍是那两行红字，提示与按键行为一致（Enter / Esc 退出）", async () => {
    // 「还没配好」不在这里：它由开会话之前那一趟（`tui/boot-credential.tsx`）接住，摆的是上手
    // 那一屏。能走到这一屏的只有真失败 —— 这一段是「真失败仍然报错」那一半
    const rig = makeRig({
      reply: (procedure) =>
        procedure === "session.open"
          ? new ClientError("not-found", "session-missing", "会话「sess-1」不在库里")
          : undefined,
    });
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes("无法启动会话"));
    const frame = lastFrame() ?? "";

    expect(frame).toContain("会话「sess-1」不在库里");
    // 那一支的按键是 `key.return || key.escape → exit("done")`：提示说的是退出，不是「返回」
    expect(frame).toContain("Enter 或 Esc 退出");
    expect(frame).not.toContain("Enter 返回");
    unmount();
  });

  it("失败屏上按 k 打开配置中心（读到的是那条连接给的配置）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({
      rig,
      props: { bootError: "开不出来" },
    });
    await flush();
    stdin.write("k");
    await flush(20);
    // 配置向导整屏接管：读的是这条连接上的那三份快照
    await waitFor(() => rig.procedures().includes("models.text.list"), 4000);
    expect(rig.procedures()).toContain("config.agents.list");
    expect(lastFrame() ?? "").not.toContain("无法启动会话");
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
    // 真实宿主建会话那一刻就往历史里写两条 system（助手定义那句提示词 + 一条 `hidden` 的用户级记忆，
    // 见 `session.test.ts`），它们渲染成 0 行。判据若按「`messages` 是空的」算，空会话永远落不到
    // 欢迎块上 —— 屏幕上是一片空白。判据读的是转录区**画得出来的行数**，这一条钉的就是它
    const rig = makeRig({
      reply: (procedure) =>
        procedure === "session.open"
          ? {
              session: sessionRow("sess-1"),
              messages: [
                { id: "sys-prompt", createdAt: 1, role: AgentNS.Role.System, content: "你是助手" },
                {
                  id: "sys-memory",
                  createdAt: 2,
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
      message: { id: "u-hello", createdAt: 1, role: AgentNS.Role.User, content: "hello" },
    });
    await waitFor(() => (lastFrame() ?? "").includes("hello"));
    expect(lastFrame() ?? "").not.toContain("终端 AI 协作台");

    stdin.write("\u000c"); // Ctrl+L
    await waitFor(() => (lastFrame() ?? "").includes("终端 AI 协作台"));
    expect(lastFrame() ?? "").not.toContain("hello");
    unmount();
  });

  it("取不到那两样配置时说一句（不拿一个猜出来的值把状态栏填满）", async () => {
    const rig = makeRig({
      reply: (procedure) => {
        if (procedure === "models.text.list") throw new Error("宿主没给配置");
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

// ═══════════════════════════════ 投递那一条链 ═══════════════════════════════

describe("投递：开闸 → 投递 → 等回话", () => {
  it("回车把输入框内容作为消息发出（`session.push` 那一趟）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitReady(lastFrame);
    await submit(stdin, lastFrame, "你好");
    await waitFor(() => rig.procedures().includes("session.push"));
    expect(rig.lastParams("session.push")).toMatchObject({
      sessionId: rig.sessionId,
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
      row: { outputPaused: true },
      // `session.continue` 回的是整份视图（那一条的回执折进镜像，界面据此画「在跑了」）
      reply: (procedure, params) => {
        if (procedure === "session.continue") {
          return sessionRow((params as { sessionId: string }).sessionId, { outputPaused: false });
        }
        return undefined;
      },
    });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitUntilEditable(stdin, lastFrame);
    await submit(stdin, lastFrame, "接着说");
    await waitFor(() => rig.procedures().includes("session.continue"));
    const order = rig.procedures();
    // 次序是这一条的要点：先压进队再开闸，开闸那一刻宿主才能一句＋压着的那几条一起取走
    expect(order.indexOf("session.push")).toBeLessThan(order.indexOf("session.continue"));
    unmount();
  });

  it("开闸失败：这一句已经投进队列（不丢、不重投），另报「继续失败」", async () => {
    const rig = makeRig({
      row: { outputPaused: true },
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
    // 投递在前：这一句已经留在队列里（等下一个开闸），只把「继续」那一步失败说清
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
    // 开这一段那一趟可能叫过醒（订不上流时 `ChatSession.attach` 会先 wake）：那一次不算屏幕的
    const wakesBefore = rig.procedures().filter((one) => one === "session.wake").length;
    await submit(stdin, lastFrame, "醒醒");
    await waitFor(() => (lastFrame() ?? "").includes("这一段没有活物"));
    // 屏幕不自己再叫一次醒：投递失败就得让人看见
    expect(rig.procedures().filter((one) => one === "session.wake").length).toBe(wakesBefore);
    unmount();
  });
});

// ═══════════════════════════════ 忙闲与阶段行 ═══════════════════════════════

describe("忙闲：阶段行、排队区与状态栏", () => {
  it("手上在动时：阶段那一格落在状态栏里（输入块内、输入行下面那一行）", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({ sessionUpdate: "state_update", state: "running" });
    await waitFor(() => (lastFrame() ?? "").includes("连接中"));
    const frame = lastFrame() ?? "";
    const phase = rowOf(frame, "连接中");
    const input = inputRowOf(frame);
    expect(phase).toBeGreaterThanOrEqual(0);
    expect(input).toBeGreaterThanOrEqual(0);
    // 阶段从前是输入块上面单独一行，现在并进状态栏：它在输入行**下面**那一行（元信息那一行），
    // 与模型名、速率同一行
    expect(phase).toBe(input + 1);
    expect(frame.split("\n")[phase]).toContain(MODEL_NAME);
    expect(inputLineOf(frame)).toContain("输入消息");
    unmount();
  });

  it("队里的话由排队区自己回显，阶段行不喊「排队」", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({ sessionUpdate: "state_update", state: "running" });
    rig.emit({
      sessionUpdate: "_inbox",
      entries: [
        {
          messageId: "i-1",
          source: { kind: "user" },
          createdAt: 1,
          priority: "high",
          content: "还有一句",
        },
        {
          messageId: "i-2",
          source: { kind: "user" },
          createdAt: 2,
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
    // 阶段那一格说的是手上在干什么，不是「排队中」；它在输入块里（输入行下面那一行）
    const phaseRow = rows.findIndex((row) => row.includes(t("phase.connecting")));
    expect(phaseRow).toBeGreaterThanOrEqual(0);
    expect(phaseRow).toBeGreaterThan(input);
    // 「排队」只出现在队列那两句自己的行首（`inbox.pending` 前缀），一行一句
    const queueRows = rows.filter((row) => row.includes("排队"));
    expect(queueRows).toHaveLength(2);
    unmount();
  });

  it("键位提示：前面空一行，自己落在整帧最后一行（底下不留空行）", async () => {
    const { lastFrame, unmount } = mountChat();
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    // 末尾的换行不算行：只数真的有内容的那些格
    const rows = (lastFrame() ?? "").replace(/\n+$/, "").split("\n");
    const hint = rows.findIndex((row) => row.includes(t("input.hint.ready")));
    expect(hint).toBeGreaterThanOrEqual(0);
    // 整帧用满终端行数（`usableFrameRows`）：键位提示落最后一行
    expect(hint).toBe(rows.length - 1);
    // 前面空一行（把上面那块底色块与这一行分开）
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
        createdAt: 1,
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
      config: { ...base, models: [{ ...base.models[0]!, contextWindow: 200_000 }] },
    });
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    expect(normalised(lastFrame() ?? "")).not.toContain("上下文");

    rig.emit({
      sessionUpdate: "agent_message",
      message: {
        id: "a-1",
        createdAt: 1,
        role: AgentNS.Role.Assistant,
        content: "答完了",
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 1284 },
      },
    });
    // 1284 / 200_000 = 0.6% → 1%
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
    rig.emit({ sessionUpdate: "state_update", state: "running" });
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
    rig.emit({ sessionUpdate: "state_update", state: "running" });
    await flush();

    stdin.write("/bac");
    await waitFor(() => (lastFrame() ?? "").includes("/back"));
    const frame = lastFrame() ?? "";
    expect(frame).toContain(t("cmd.menuNeedsIdle"));
    expect(frame).toContain(t("cmd.back.desc"));
    unmount();
  });

  it("手上的活在跑时 `/` 仍能唤出命令菜单", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({ sessionUpdate: "state_update", state: "running" });
    await flush();

    stdin.write("/e");
    await waitFor(() => (lastFrame() ?? "").includes("/editor"));
    const frame = lastFrame() ?? "";
    expect(frame).toContain("/exit");
    expect(rowOf(frame, "/editor")).toBeLessThan(inputRowOf(frame));
    unmount();
  });

  it("`state_update` 的 `unknown` 之后（瞧不见了）：不给这一段画一盏「空闲」灯", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    // 这一条流收了场（`lost`）：那一片 `unknown` 说的正是「这条路上再也看不到这一段了」，
    // 它不是第三种运行态 —— 会话那一面据此报 `state: null`（没有活物），屏这一层不许把它读成「闲」
    rig.emit({ sessionUpdate: "state_update", state: "unknown" });
    rig.host.endStream(rig.sessionId, "lost", new Error("连接断了"));
    await flush(40);
    const frame = normalised(lastFrame() ?? "");
    // 那两句话已经不在界面上了（忙闲那一格拿掉了），这两条断言锁的是「也不许冒出一个猜出来的」
    expect(frame).not.toContain("空闲");
    expect(frame).not.toContain("处理中");
    unmount();
  });
});

// ═══════════════════════════════ 交接期间 ═══════════════════════════════

describe("交接期间：不发、说清楚、只留中断", () => {
  it("回车不发出去，并说明「你的话会交给下一段」", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    // 草稿先写好（交接期间打不进字），再进交接，再按回车
    stdin.write("这句先别发");
    await waitFor(() => inputLineOf(lastFrame() ?? "").includes("这句先别发"));
    rig.emit({ sessionUpdate: "_handoff", handingOff: true });
    await flush();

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

    rig.emit({ sessionUpdate: "_handoff", handingOff: true });
    await flush();
    stdin.write("不许进来");
    await flush();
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
    rig.emit({ sessionUpdate: "_handoff", handingOff: true });
    await waitFor(() => (lastFrame() ?? "").includes(t("phase.handoff")));

    const frame = lastFrame() ?? "";
    const rows = frame.split("\n");
    const phaseRow = rows.findIndex((row) => row.includes(t("phase.handoff")));
    expect(phaseRow).toBeGreaterThanOrEqual(0);
    // 在输入块里的状态栏那一行（输入行下面一行），不再是输入块上面单独一行
    expect(phaseRow).toBe(inputRowOf(frame) + 1);
    unmount();
  });

  it("交接期间 Esc 是放弃交接（叫停 + 说一句）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({ sessionUpdate: "_handoff", handingOff: true });
    await flush();
    stdin.write("\u001b");
    await waitFor(() => rig.procedures().includes("session.cancel"));
    expect(lastFrame() ?? "").toContain(t("notice.handoffAborted"));
    unmount();
  });
});

// ═══════════════════════════════ 子代理那一栏 ═══════════════════════════════

describe("子代理栏（`_subagent` 那一栏）", () => {
  /** 委派那一次工具调用的父消息：那一栏的名字就是从它身上认出来的 */
  const delegatingMessage = (callId: string, name: string): AgentNS.Message =>
    ({
      id: `m-${callId}`,
      createdAt: 1,
      role: AgentNS.Role.Assistant,
      content: "",
      tool_calls: [{ id: callId, type: "function", function: { name, arguments: "{}" } }],
    }) as unknown as AgentNS.Message;

  const subMessage = (id: string, content: string, extra: Record<string, unknown> = {}) =>
    ({
      id,
      createdAt: 1,
      role: AgentNS.Role.Assistant,
      content,
      ...extra,
    }) as unknown as AgentNS.Message;

  /** 造一栏：父消息（给出名字）+ 那一栏的第一条消息 */
  function addSubAgent(
    rig: Rig,
    options: { callId: string; name: string; message: AgentNS.Message; done?: boolean },
  ) {
    rig.emit({
      sessionUpdate: "agent_message",
      message: delegatingMessage(options.callId, options.name),
    });
    rig.emit({
      sessionUpdate: "_subagent",
      toolCallId: options.callId,
      message: options.message,
      done: options.done ?? false,
    });
  }

  it("有子助手时出现栏目（主助手 + 那一栏的名字，名字来自镜像）", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    expect(lastFrame() ?? "").not.toContain("主助手");

    addSubAgent(rig, {
      callId: "call-1",
      name: "reviewer",
      message: subMessage("s1", "子结论"),
    });
    rig.emit({ sessionUpdate: "state_update", state: "running" });
    await waitFor(() => (lastFrame() ?? "").includes("主助手"));
    const frame = lastFrame() ?? "";
    expect(frame).toContain("主助手");
    expect(frame).toContain("reviewer");
    unmount();
  });

  it("认不出名字（没有那一次工具调用）时用那一栏自己的 id，不编一个名字", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    // 只有 `_subagent` 那一片、父消息里没有那一次调用：`name` 是 `null`
    rig.emit({
      sessionUpdate: "_subagent",
      toolCallId: "call-9",
      message: subMessage("s9", "子结论"),
      done: false,
    });
    rig.emit({ sessionUpdate: "state_update", state: "running" });
    await waitFor(() => (lastFrame() ?? "").includes("主助手"));
    expect(lastFrame() ?? "").toContain("call-9");
    unmount();
  });

  it("一段闲下来：栏目立即收起", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    addSubAgent(rig, { callId: "call-1", name: "reviewer", message: subMessage("s1", "子结论") });
    rig.emit({ sessionUpdate: "state_update", state: "running" });
    await waitFor(() => (lastFrame() ?? "").includes("reviewer"));

    rig.emit({ sessionUpdate: "state_update", state: "idle" });
    await waitFor(() => !(lastFrame() ?? "").includes("主助手"));
    unmount();
  });

  it("看着子栏时闲下来：栏目收起且视图回到主 Agent", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({
      sessionUpdate: "agent_message",
      message: {
        id: "m-main",
        createdAt: 1,
        role: AgentNS.Role.Assistant,
        content: "主 Agent 的话",
      },
    });
    addSubAgent(rig, {
      callId: "call-1",
      name: "reviewer",
      message: subMessage("s1", "子 Agent 自己的话"),
    });
    rig.emit({ sessionUpdate: "state_update", state: "running" });
    await waitFor(() => (lastFrame() ?? "").includes("主 Agent 的话"));

    stdin.write("\u001b[C");
    await waitFor(() => (lastFrame() ?? "").includes("子 Agent 自己的话"));

    rig.emit({ sessionUpdate: "state_update", state: "idle" });
    await waitFor(() => !(lastFrame() ?? "").includes("子 Agent 自己的话"));
    expect(lastFrame() ?? "").not.toContain("主助手");
    expect(lastFrame() ?? "").toContain("主 Agent 的话");
    unmount();
  });

  it("子助手跑完：说一句「已完成」，且同一条结局只说一次", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    const message = subMessage("s-done", "子结论");
    addSubAgent(rig, { callId: "call-1", name: "reviewer", message });
    await flush();
    expect(lastFrame() ?? "").not.toContain(t("notice.subAgentDone", { name: "reviewer" }));

    rig.emit({ sessionUpdate: "_subagent", toolCallId: "call-1", message, done: true });
    const said = t("notice.subAgentDone", { name: "reviewer" });
    await waitFor(() => (lastFrame() ?? "").includes(said));

    // 再推一片同样的结局：不重说
    rig.emit({ sessionUpdate: "_subagent", toolCallId: "call-1", message, done: true });
    await flush(40);
    expect(countOf(lastFrame() ?? "", said)).toBe(1);
    unmount();
  });

  it("子助手失败：原因就是宿主给的那句话", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    addSubAgent(rig, {
      callId: "call-1",
      name: "reviewer",
      message: subMessage("s-fail", "半截话"),
    });
    await flush();

    rig.emit({
      sessionUpdate: "_subagent",
      toolCallId: "call-1",
      message: subMessage("s-fail", "半截话", {
        status: AgentNS.MessageStatus.Error,
        error: { code: "request-failed", message: "ECONNREFUSED 127.0.0.1:443" },
      }),
      done: true,
    });
    const expected = t("notice.subAgentFailedWhy", {
      name: "reviewer",
      error: "ECONNREFUSED 127.0.0.1:443",
    });
    await waitFor(() => (lastFrame() ?? "").includes(expected));
    unmount();
  });

  it("子助手失败但宿主没给原因：只说失败，不编原因", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    addSubAgent(rig, {
      callId: "call-1",
      name: "reviewer",
      message: subMessage("s-fail", "半截话"),
    });
    await flush();

    rig.emit({
      sessionUpdate: "_subagent",
      toolCallId: "call-1",
      message: subMessage("s-fail", "半截话", { status: AgentNS.MessageStatus.Error }),
      done: true,
    });
    const said = t("notice.subAgentFailed", { name: "reviewer" });
    await waitFor(() => (lastFrame() ?? "").includes(said));
    expect(lastFrame() ?? "").not.toContain("失败：");
    unmount();
  });

  it("子助手被叫停：说一句被叫停（不报成失败）", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    addSubAgent(rig, {
      callId: "call-1",
      name: "reviewer",
      message: subMessage("s-abort", "半截话"),
    });
    await flush();

    rig.emit({
      sessionUpdate: "_subagent",
      toolCallId: "call-1",
      message: subMessage("s-abort", "半截话", { status: AgentNS.MessageStatus.Aborted }),
      done: true,
    });
    const said = t("notice.subAgentAborted", { name: "reviewer" });
    await waitFor(() => (lastFrame() ?? "").includes(said));
    expect(lastFrame() ?? "").not.toContain(t("notice.subAgentFailed", { name: "reviewer" }));
    unmount();
  });

  it("子 AGENT 栏目显示子 Agent 自己的 messages（不是主那一份）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({
      sessionUpdate: "agent_message",
      message: {
        id: "m-main",
        createdAt: 1,
        role: AgentNS.Role.Assistant,
        content: "主 Agent 的话",
      },
    });
    addSubAgent(rig, {
      callId: "call-1",
      name: "reviewer",
      message: subMessage("s1", "子 Agent 自己的话"),
    });
    rig.emit({ sessionUpdate: "state_update", state: "running" });
    await waitFor(() => (lastFrame() ?? "").includes("主 Agent 的话"));

    stdin.write("\u001b[C");
    await waitFor(() => (lastFrame() ?? "").includes("子 Agent 自己的话"));
    expect(lastFrame() ?? "").not.toContain("主 Agent 的话");
    unmount();
  });

  it("输入框为空时 ←/→ 切换消息列表数据源（主 ↔ 子）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({
      sessionUpdate: "agent_message",
      message: { id: "m-main", createdAt: 1, role: AgentNS.Role.User, content: "主 Agent 的提问" },
    });
    addSubAgent(rig, {
      callId: "call-1",
      name: "reviewer",
      message: subMessage("s1", "子 Agent 的结论"),
    });
    rig.emit({ sessionUpdate: "state_update", state: "running" });
    await waitFor(() => (lastFrame() ?? "").includes("主 Agent 的提问"));

    stdin.write("\u001b[C");
    await waitFor(() => (lastFrame() ?? "").includes("子 Agent 的结论"));
    expect(lastFrame() ?? "").not.toContain("主 Agent 的提问");

    stdin.write("\u001b[C");
    await waitFor(() => (lastFrame() ?? "").includes("主 Agent 的提问"));
    expect(lastFrame() ?? "").not.toContain("子 Agent 的结论");

    stdin.write("\u001b[D");
    await waitFor(() => (lastFrame() ?? "").includes("子 Agent 的结论"));
    unmount();
  });

  it("输入框有内容时 ←/→ 仍是移光标，不切栏目", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({
      sessionUpdate: "agent_message",
      message: { id: "m-main", createdAt: 1, role: AgentNS.Role.User, content: "主 Agent 的提问" },
    });
    addSubAgent(rig, {
      callId: "call-1",
      name: "reviewer",
      message: subMessage("s1", "子 Agent 的结论"),
    });
    rig.emit({ sessionUpdate: "state_update", state: "running" });
    await waitFor(() => (lastFrame() ?? "").includes("主 Agent 的提问"));

    stdin.write("abc");
    await waitFor(() => inputLineOf(lastFrame() ?? "").includes("abc"));
    stdin.write("\u001b[C");
    await flush();
    const frame = lastFrame() ?? "";
    expect(frame).toContain("主 Agent 的提问");
    expect(frame).not.toContain("子 Agent 的结论");
    unmount();
  });

  it("发送消息时自动切回主 Agent 视图（否则看不到自己的提问）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    addSubAgent(rig, {
      callId: "call-1",
      name: "reviewer",
      message: subMessage("s1", "子 Agent 的结论"),
    });
    rig.emit({ sessionUpdate: "state_update", state: "running" });
    await waitFor(() => (lastFrame() ?? "").includes("主助手"));

    stdin.write("\u001b[C");
    await waitFor(() => (lastFrame() ?? "").includes("子 Agent 的结论"));

    await submit(stdin, lastFrame, "继续干");
    await waitFor(() => rig.procedures().includes("session.push"));
    await waitFor(() => !(lastFrame() ?? "").includes("子 Agent 的结论"));
    // 这一句落在转录里是宿主回显的那一片（屏不自己造一条乐观消息）
    rig.emit({
      sessionUpdate: "user_message",
      message: { id: "u-go", createdAt: 2, role: AgentNS.Role.User, content: "继续干" },
    });
    await waitFor(() => (lastFrame() ?? "").includes("继续干"));
    unmount();
  });
});

// ═══════════════════════════════ 命令那两处 ═══════════════════════════════

describe("命令层：接到会话那一面与宿主的过程表上", () => {
  it("`/new` 开一段新的（旧那一段既不 dispose、也不 abort）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));

    stdin.write("/new");
    await flush();
    stdin.write("\r");
    await waitFor(() => rig.procedures().includes("session.create"));
    // 新那一段开出来了（`session.create` 之后紧接着 `session.open`）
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
    await flush();
    stdin.write("\r");
    await waitFor(() => rig.procedures().includes("config.mcp.list"), 6000);
    expect(rig.procedures()).toContain("models.endpoints.list");
    expect(rig.procedures()).toContain("models.text.list");
    expect(rig.procedures()).toContain("models.image.list");
    expect(rig.procedures()).toContain("config.agents.list");
    unmount();
  }, 20_000);
});

// ═══════════════════════════════ 通知 ═══════════════════════════════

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
    await flush(40);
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

    stdin.write("\u0018"); // Ctrl+X
    await waitFor(() => rig.procedures().includes("notice.clear"));
    // 只清宿主上这一段会话那一份（不带 `sessionId` 的清全部是另一个键）
    expect(rig.lastParams("notice.clear")).toEqual({ sessionId: rig.sessionId });
    await waitFor(() => !(lastFrame() ?? "").includes("宿主说的话"));
    expect(lastFrame() ?? "").not.toContain(t("notice.deleteAllHint"));
    unmount();
  });

  it("Ctrl+X 被宿主拒了：失败那句上屏（清不掉不等于清掉了）", async () => {
    const rig = makeRig({
      reply: (procedure) => {
        if (procedure === "notice.clear") throw new Error("宿主不认这个方法");
        return undefined;
      },
    });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("\u0018");
    await waitFor(() =>
      (lastFrame() ?? "").includes(t("notice.deleteAllFailed", { error: "宿主不认这个方法" })),
    );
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
    expect(rig.lastParams("notice.clear")).toEqual({ sessionId: rig.sessionId });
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

    stdin.write("\u0007"); // Ctrl+G
    await waitFor(() => (lastFrame() ?? "").includes(t("notice.deleteAllAllConfirm")));
    await flush(40);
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
    await flush(40);
    stdin.write("\u001b");
    await waitFor(() => !(lastFrame() ?? "").includes(t("notice.deleteAllAllConfirm")));
    expect(rig.procedures()).not.toContain("notice.clear");
    unmount();
  });
});

// ═══════════════════════════════ 表单（镜像那一片） ═══════════════════════════════

describe("表单（宿主出表 → 面板 → 作答）", () => {
  /** 那张交接表单：一格枚举字段，没有按钮行 */
  const handoffForm = (): FakeFormRow =>
    ({
      id: "q1",
      sessionId: "sess-1",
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
      createdAt: 1,
    }) as unknown as FakeFormRow;

  it("一格枚举：打开就是展开的候选、一个都不预选，选一项回车就交卷", async () => {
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
    await flush(40);
    await waitFor(() => (lastFrame() ?? "").includes("( ) 原 agent 自交接"));
    expect(lastFrame() ?? "").not.toContain("(o)");

    stdin.write("\u001b[B");
    await flush(30);
    stdin.write("\u001b[B");
    await flush(40);
    await waitFor(() => (lastFrame() ?? "").includes("(o) 独立摘要"));
    stdin.write("\r");
    await waitFor(() => rig.procedures().includes("form.answer"));
    expect(rig.lastParams("form.answer")).toEqual({
      formId: "q1",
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
    await waitFor(() => (lastFrame() ?? "").includes("( ) 原 agent 自交接"));
    await flush(40);

    stdin.write("\u001b");
    await waitFor(() => rig.procedures().includes("form.answer"));
    expect(rig.lastParams("form.answer")).toEqual({ formId: "q1", answer: { action: "cancel" } });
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
    await waitFor(() => (lastFrame() ?? "").includes("( ) 原 agent 自交接"));
    await flush(40);

    stdin.write("\u001b");
    await waitFor(() => rig.procedures().includes("form.answer"));
    await flush(40);
    expect((lastFrame() ?? "").includes("上下文已用 92%，要交接吗？")).toBe(false);
    unmount();
  });
});

// ═══════════════════════════════ 粘贴 ═══════════════════════════════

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
    await flush();
    stdin.write("，后半段\u001b[201~");
    await waitFor(() => (lastFrame() ?? "").includes("后半段"));
    expect(lastFrame() ?? "").toContain("前半段，后半段");
    unmount();
  });
});

describe("粘贴：Ctrl+V 图片优先、无图回退文本", () => {
  const paste = async (stdin: { write: (data: string) => void }) => {
    stdin.write("\u0016");
    await flush();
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

  it("发送时把图片一并交给会话：先逐张上传，正文里带着那几个 `assetId`", async () => {
    clipboardMock.image = oneImage;
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("看图");
    await flush();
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
        { type: "image", assetId: "a-new" },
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
    await flush();
    await paste(stdin);
    await waitFor(() => (lastFrame() ?? "").includes("已附加 1 张图片"));

    stdin.write("\r");
    await waitFor(() => rig.procedures().includes("session.push"));
    // 这一句进了历史（宿主那一侧把它落成一条带图片段的消息）
    rig.emit({
      sessionUpdate: "user_message",
      message: {
        id: "u-1",
        createdAt: 1,
        role: AgentNS.Role.User,
        content: [
          { type: "text", text: "看这张" },
          { type: "image", assetId: "a-new" },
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
    // 素材 id 走的是「手上那几份」那一格（不再上传一遍）
    expect(rig.lastParams("session.push")).toMatchObject({
      content: [
        { type: "text", text: "看这张" },
        { type: "image", assetId: "a-new" },
      ],
    });
    unmount();
  });

  it("Esc 先清附件、草稿保留（误粘的退路）", async () => {
    clipboardMock.image = oneImage;
    const { stdin, lastFrame, unmount } = mountChat();
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("看这张");
    await flush();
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

// ═══════════════════════════════ 撤回回填 ═══════════════════════════════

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
        { type: "image", assetId: "a-1" },
        { type: "image", assetId: "a-2" },
      ],
    });
    unmount();
  });

  it("撤回之后：新屏上说清删掉几条（`initialNotice` 那一句）", async () => {
    const said = t("cmd.back.done", { n: 3 });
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
    // 已经传上去的图：段上只剩素材 id（本地没有字节可还原）
    rig.emit({
      sessionUpdate: "user_message",
      message: {
        id: "u-0",
        createdAt: 1,
        role: AgentNS.Role.User,
        content: [
          { type: "text", text: "看这两张" },
          { type: "image", assetId: "a-1" },
          { type: "image", assetId: "a-2" },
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
        { type: "image", assetId: "a-1" },
        { type: "image", assetId: "a-2" },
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

// ═══════════════════════════════ Esc / Ctrl+C / Ctrl+R 的分流 ═══════════════════════════════

describe("Esc 的优先级：忙 > 闸关 > 清草稿", () => {
  it("闸关着、手上没活：`Ctrl+R` 是「继续」，草稿一句不丢", async () => {
    const rig = makeRig({ row: { outputPaused: true } });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));

    stdin.write("还没发出去的话");
    await flush();
    stdin.write("\u0012"); // Ctrl+R
    await waitFor(() => rig.procedures().includes("session.continue"));
    expect(rig.procedures()).not.toContain("session.cancel");
    expect(inputLineOf(lastFrame() ?? "")).toContain("还没发出去的话");
    unmount();
  });

  it("闸关着时 `Esc` 只做「停」那一类事：既不中断、也不开闸", async () => {
    const rig = makeRig({ row: { outputPaused: true } });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("\u001b");
    await flush(60);
    expect(rig.procedures()).not.toContain("session.continue");
    expect(rig.procedures()).not.toContain("session.cancel");
    unmount();
  });

  it("闸关着但手上还有活：Esc 仍是中断（忙 > 闸关，优先级不许反）", async () => {
    const rig = makeRig({ row: { outputPaused: true } });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({ sessionUpdate: "state_update", state: "running" });
    await flush();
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
    const rig = makeRig({ row: { outputPaused: true } });
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(t("input.hint.paused")));

    rig.emit({ sessionUpdate: "state_update", state: "running" });
    await waitFor(() => !(lastFrame() ?? "").includes(t("input.hint.paused")));
    expect(lastFrame() ?? "").toContain(t("input.hint.working"));
    unmount();
  });

  it("手上在动时 Ctrl+C 触发中止（不退出）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({ sessionUpdate: "state_update", state: "running" });
    await flush();
    stdin.write("\u0003");
    await waitFor(() => rig.procedures().includes("session.cancel"));
    unmount();
  });

  it("resume 被拒（交接期间）：如实报「继续失败」，只试一次", async () => {
    const rig = makeRig({
      row: { outputPaused: true },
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

// ═══════════════════════════════ `@` 补全 ═══════════════════════════════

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
    // 这一段没有挂到任何项目上（`workspaceId` 那一格空着）：`@` 补全问不出候选
    const rig = makeRig({
      sessions: [sessionRow("sess-1", { workspaceId: undefined as unknown as string })],
    });
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitReady(lastFrame);

    stdin.write("@");
    await waitFor(() => (lastFrame() ?? "").includes(t("notice.mentionNoWorkspace")));
    // 一次都没去问那个问不出来的清单（那一次会答 `session-missing`，把「还没进项目」说成「这一段没了」）
    expect(rig.procedures()).not.toContain("workspace.files");
    // 也没弹一个空菜单假装「这里没有文件」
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
    // 空查询下按「浅 → 短」排：README.md → src/tui/screens/chat.tsx
    stdin.write("\u001b[B");
    await flush();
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
    await flush();
    stdin.write("\r");
    await waitFor(() => rig.procedures().includes("session.push"));
    expect(rig.lastParams("session.push")).toMatchObject({ content: "@zzz" });
    unmount();
  });
});

// ═══════════════════════════════ 续接意图透传 ═══════════════════════════════
// ═══════════════════════════════ 输入框：历史与多行草稿 ═══════════════════════════════

describe("输入框：历史与多行草稿", () => {
  it("光标已在首行时 ↑ 才翻历史（单行输入保持原行为）", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitReady(lastFrame);
    await submit(stdin, lastFrame, "hello");
    await waitFor(() => rig.procedures().includes("session.push"));
    // 那一句进了历史（宿主回显的那一片）：历史那一栏读的是消息，不是屏自己记的草稿
    rig.emit({
      sessionUpdate: "user_message",
      message: { id: "u-hello", createdAt: 1, role: AgentNS.Role.User, content: "hello" },
    });
    await waitFor(() => (lastFrame() ?? "").includes("hello"));

    // 输入框已空、单行 → ↑ 拿回历史，再回车又发一遍同样的内容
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

    stdin.write("\u001b[A"); // ↑：光标从第二行行尾移到第一行行尾
    await flush(20);
    stdin.write("X"); // 插在第一行 → 证明光标确实上去了
    await waitFor(() => (lastFrame() ?? "").includes("aaX"));

    stdin.write("\u001b[B"); // ↓：回到第二行行尾
    await flush(20);
    stdin.write("Y");
    await waitFor(() => (lastFrame() ?? "").includes("bbY"));
    unmount();
  });

  /** 20 行草稿：L0 … L19；挂载时光标在末尾（第 19 行） */
  const twentyLines = Array.from({ length: 20 }, (_, i) => `L${i}`).join("\n");

  it("草稿超过 8 行时只渲染 8 行，且光标在末行时窗口贴底", async () => {
    const { lastFrame, unmount } = mountChat({ props: { initialInput: twentyLines } });
    await flush(40);
    const frame = lastFrame() ?? "";
    expect(frame).toContain("L19"); // 光标所在行一定可见
    expect(frame).toContain("L12");
    expect(frame).not.toContain("L11"); // 窗口上方折叠
    // 只渲染 8 行输入（1 提示符行 + 7 缩进行）
    expect(frame.split("\n").filter((row) => /^\s*L\d+$/.test(row.trimEnd()))).toHaveLength(8);
    unmount();
  });

  it("窗口跟随光标：在末行按 ↑ 后整窗上移一行（不是钉在末尾）", async () => {
    const { stdin, lastFrame, unmount } = mountChat({ props: { initialInput: twentyLines } });
    await flush(40);
    stdin.write("\u001b[A"); // 光标到第 19 行 → 窗口 from = 11
    await flush(20);
    const frame = lastFrame() ?? "";
    expect(frame).toContain("L18");
    expect(frame).toContain("L11");
    expect(frame).not.toContain("L19"); // 已滚到窗口下方之外
    expect(frame).not.toContain("L10");
    unmount();
  });
});

describe("续接意图透传（resume）", () => {
  it("`resume` 真的去读这个项目上次那一段（`last-session.json` 那一份）", async () => {
    const rig = makeRig({
      sessions: [
        sessionRow("sess-1"),
        sessionRow("sess-9", { workspaceId: "ws-1", name: "上次那一段" }),
      ],
    });
    // 前面那些用例也在写同一份 `last-session.json`（登记表每次进一段都记）：等它们落定，清掉那份
    // 记忆再写这一条 —— 并发写同一个文件会撕出一份读不回来的 json，而「读不回来」在这里就是
    // 「没记过」（那正是 `local-memory.ts` 的三档之一）
    await flush(60);
    await rm(join(pathsFor(zen.dir).cliDir, "last-session.json"), { force: true });
    await rememberSession("ws-1", "sess-9", () => {});
    expect(await recallSession("ws-1", () => {})).toBe("sess-9");

    const { unmount } = mountChat({ rig, props: { sessionId: undefined, resume: true } });
    await waitFor(() => rig.sessions.list().length === 1);
    // 打开的是记着的那一段，不是新开一段
    expect(rig.sessions.list().map((one) => one.sessionId)).toEqual(["sess-9"]);
    expect(rig.procedures()).not.toContain("session.create");
    unmount();
  });

  it("不给 `resume` 时在这个项目里新开一段（不凭空虚接上一次）", async () => {
    const rig = makeRig({ sessions: [sessionRow("sess-1")] });
    await rememberSession("ws-1", "sess-9", () => {});

    const { unmount } = mountChat({ rig, props: { sessionId: undefined } });
    await waitFor(() => rig.procedures().includes("session.create"));
    expect(rig.lastParams("session.create")).toMatchObject({ workspaceId: "ws-1" });
    unmount();
  });
});

// ═══════════════════════════════ 会话的生死不归屏幕 ═══════════════════════════════

describe("会话的生死不归屏幕", () => {
  it("卸载屏幕只摘听众：**不** dispose 会话（它可能还在后台跑）", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));

    unmount();
    await flush(40);
    // 登记表里那一段还在（`dispose` 会把整段摘掉、把那条流停掉）
    expect(rig.sessions.list()).toHaveLength(1);
    expect(rig.host.streams()).toEqual([rig.sessionId]);
  });

  it("别处删掉了这一屏那一段：屏幕当场收尾（去问同项目里还有哪几段）", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    const before = rig.procedures().length;

    // 那一条流最后一片：`_session { session: null }`（本进程删与别处删在这一层是同一件事）
    rig.emit({ sessionUpdate: "_session", session: null });
    await waitFor(() => rig.commandCalls.some((call) => call.method === "session.list"));
    expect(rig.commandCalls.find((call) => call.method === "session.list")?.params).toEqual({
      workspaceId: "ws-1",
    });
    expect(rig.procedures().length).toBeGreaterThanOrEqual(before);
    unmount();
  });
});

// ═══════════════════════════════ 图片：占位与打开 ═══════════════════════════════

describe("图片：占位说事实，Ctrl+O 用本机默认程序打开", () => {
  /** 一条带素材的图片消息（今天客户端写出来的就是这一种：段上只有素材 id） */
  const imageMessage = (extra: Record<string, unknown> = {}) => ({
    id: "u-img",
    createdAt: 1,
    role: AgentNS.Role.User,
    content: [
      { type: "text" as const, text: "看这张" },
      { type: "image" as const, assetId: "a-1", ...extra },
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
        content: [{ type: "image" as const, assetId: "a-2" }],
      } as AgentNS.Message,
    });
    await waitFor(() => (lastFrame() ?? "").includes("尺寸：800 × 600"));

    const frame = lastFrame() ?? "";
    expect(frame).toContain("文件名：shot.png");
    expect(frame).toContain("尺寸：未知");
    unmount();
  });

  it("上传那一刻记下的事实：占位行给得出真实宽高与文件名", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rememberAssetFacts([
      {
        id: "a-1",
        sha256: "sha-a-1",
        mime: "image/png",
        name: "shot.png",
        size: 3,
        createdAt: 1,
        width: 1280,
        height: 720,
      },
    ]);
    rig.emit({
      sessionUpdate: "user_message",
      message: {
        id: "u-img",
        role: AgentNS.Role.User,
        content: [{ type: "image" as const, assetId: "a-1" }],
      } as AgentNS.Message,
    });
    await waitFor(() => (lastFrame() ?? "").includes("尺寸：1280 × 720"));
    expect(lastFrame() ?? "").toContain("文件名：shot.png");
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

    stdin.write("\u000f"); // Ctrl+O
    await waitFor(() => (lastFrame() ?? "").includes(t("notice.imagePickTitle")));
    await flush(40);
    stdin.write("\r");
    await waitFor(() => openPath.mock.calls.length === 1);

    expect(rig.lastParams("asset.get")).toEqual({ assetId: "a-1" });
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
    await flush(40);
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
    await flush(40);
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
      message: { id: "u-plain", createdAt: 1, role: AgentNS.Role.User, content: "只有一句话" },
    });
    await waitFor(() => (lastFrame() ?? "").includes("只有一句话"));

    stdin.write("\u000f");
    await waitFor(() => (lastFrame() ?? "").includes(t("notice.imagePickEmpty")));
    expect(lastFrame() ?? "").not.toContain(t("notice.imagePickTitle"));
    unmount();
  });
});

// ═══════════════════════════════ 转录与滚动态 ═══════════════════════════════

describe("转录：滚动态与显示起点", () => {
  it("滚动态下正文逐行完整：不许把两行挤在同一行上、也不许有行被压没", async () => {
    // 50 条消息 × 4 行（空行 / 「你」/ 正文第一行 / 正文第二行）远超一屏。从前排版层交出去的是
    // `slice(top)` 后面**全部**行、指望转录区的 `overflowY="hidden"` 裁 —— 那裁不掉：flex 子项的
    // `flex-shrink` 缺省是 1，yoga 把每行按比例压扁，ink 于是把「第二行 36」和「你」挤进同一行、
    // 该有的一行凭空没了。现在只交这一屏放得下的那几行（`computeChatLayout`），这里逐行对。
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    for (let i = 0; i < 50; i += 1) {
      rig.emit({
        sessionUpdate: "user_message",
        message: {
          id: `m${i}`,
          createdAt: i,
          role: AgentNS.Role.User,
          content: `第 ${i} 行\n第二行 ${i}`,
        },
      });
    }
    await waitFor(() => (lastFrame() ?? "").includes("第 49 行"));

    stdin.write("\u001b[5~"); // PgUp：切到滚动态（一屏行数比放得下的多，正是出事那一处）
    await waitFor(() => (lastFrame() ?? "").includes(t("input.hint.scrolling")));
    const rows = (lastFrame() ?? "").split("\n");
    const transcriptRows = rows.slice(0, inputRowOf(rows.join("\n")));

    // 每一条消息那几行都得是完整的：一条 `第 N 行` 后面紧跟的就是它的 `第二行 N`
    const heads = transcriptRows.filter((row) => /^\s*第 \d+ 行$/.test(row));
    expect(heads.length).toBeGreaterThan(0);
    for (const head of heads) {
      const n = /第 (\d+) 行/.exec(head)![1];
      const at = transcriptRows.indexOf(head);
      expect(transcriptRows[at + 1]?.trim()).toBe(`第二行 ${n}`);
    }
    // 每一条消息的头一行上面就是「你」（中间不被压掉一行）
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
        message: { id: `m${i}`, createdAt: i, role: AgentNS.Role.User, content: `第 ${i} 行` },
      });
    }
    await waitFor(() => (lastFrame() ?? "").includes("第 199 行"));
    expect(lastFrame() ?? "").toContain(t("input.hint.ready"));

    stdin.write("\u001b[5~"); // PgUp
    await waitFor(() => (lastFrame() ?? "").includes(t("input.hint.scrolling")));
    unmount();
  });

  it("Ctrl+L 把显示起点推到末尾；那一段换过记忆之后接着画新的那份", async () => {
    const rig = makeRig();
    const { stdin, lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    rig.emit({
      sessionUpdate: "user_message",
      message: { id: "m1", createdAt: 1, role: AgentNS.Role.User, content: "旧问题" },
    });
    rig.emit({
      sessionUpdate: "agent_message",
      message: { id: "m2", createdAt: 2, role: AgentNS.Role.Assistant, content: "旧答复" },
    });
    await waitFor(() => (lastFrame() ?? "").includes("旧答复"));

    stdin.write("\u000c"); // Ctrl+L
    await waitFor(() => !(lastFrame() ?? "").includes("旧答复"));

    // 交接换记忆：同一段会话，消息只剩一条断点消息 —— 起点落在末尾之外了
    rig.emit({ sessionUpdate: "_message_removed", messageId: "m1", removed: 2 });
    rig.emit({
      sessionUpdate: "agent_message",
      message: {
        id: "break-1",
        createdAt: 3,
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
        message: { id: `m${i}`, createdAt: i, role: AgentNS.Role.User, content: `第 ${i} 行` },
      });
    }
    await waitFor(() => (lastFrame() ?? "").includes("第 29 行"));
    const before = (lastFrame() ?? "").split("\n");
    const bottomBefore = inputRowOf(before.join("\n"));

    stdin.write("/c");
    await waitFor(() => (lastFrame() ?? "").includes("/clear"));
    const after = (lastFrame() ?? "").split("\n");

    // 转录区顶那一行没动：候选若是排进底部那一列的（挤掉转录区几行），这一行会换成更后面的一句
    expect(after[0]).toBe(before[0]);
    // 底部那一段也没被顶走
    expect(inputRowOf(after.join("\n"))).toBe(bottomBefore);
    // 候选的下沿就贴在输入块上沿（中间只隔输入块自己那一行上内边距）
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
    // 菜单最后一行 → 输入框那一行上内边距 → 输入行
    expect(inputRowOf(frame)).toBe(clear + 2);
    expect(frame.split("\n")[clear]).toContain("▪");
    unmount();
  });

  /** 高亮项（菜单行的 `❯` 在两格缩进之后；输入行的 `❯` 只有一格缩进） */
  const highlightedCommand = (frame: string): string | null => {
    for (const row of frame.split("\n")) {
      // 输入块那几行前面有 `┃`，不是菜单行
      const match = /^\s*▪ (\S+)/.exec(row);
      if (match) return match[1]!;
    }
    return null;
  };

  it("菜单打开时 ↑ 选上一条、↓ 选下一条，到顶/底才环绕", async () => {
    const { stdin, lastFrame, unmount } = mountChat();
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    stdin.write("/");
    await flush();
    const hints = getCommandHints();
    const name = (i: number) => `/${hints[i]!.name}`;
    expect(hints.length).toBeGreaterThan(2);
    expect(highlightedCommand(lastFrame() ?? "")).toBe(name(0));

    stdin.write("\u001b[A");
    await flush(20);
    expect(highlightedCommand(lastFrame() ?? "")).toBe(name(1));

    stdin.write("\u001b[B");
    await flush(20);
    expect(highlightedCommand(lastFrame() ?? "")).toBe(name(0));

    stdin.write("\u001b[B");
    await flush(20);
    expect(highlightedCommand(lastFrame() ?? "")).toBe(name(hints.length - 1));

    stdin.write("\u001b[A");
    await flush(20);
    expect(highlightedCommand(lastFrame() ?? "")).toBe(name(0));
    unmount();
  });
});

// ═══════════════════════════════ 流式增量 ═══════════════════════════════

describe("流式增量：正在写的那一条读增量，定稿之后读整条", () => {
  /**
   * 宿主出生那一帧的那条 assistant 占位：还没有正文，`status` 是 `pending`。
   *
   * 纯文本流式期间宿主只发 `agent_message_chunk`（整条只在带得动工具调用、停因、用量、状态那几格
   * 时才发），所以客户端手上这一条从头到尾都停在出生那一帧的样子上 —— 这一册的四条用例都按这个
   * 线上形状来，不另造一条「客户端会收到还在写的整条」的假路径。
   */
  const placeholder = (id = "a-1"): AgentNS.Message =>
    ({
      id,
      createdAt: 1,
      role: AgentNS.Role.Assistant,
      status: AgentNS.MessageStatus.Pending,
    }) as AgentNS.Message;

  const say = (rig: Rig, text: string, id = "a-1") =>
    rig.emit({
      sessionUpdate: "agent_message_chunk",
      messageId: id,
      content: { type: "text", text },
    });

  const think = (rig: Rig, text: string, id = "a-1") =>
    rig.emit({
      sessionUpdate: "agent_thought_chunk",
      messageId: id,
      content: { type: "text", text },
    });

  it("流式期间屏幕逐片长出来：每一片之后那一行都变了", async () => {
    const rig = makeRig();
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));

    rig.emit({ sessionUpdate: "agent_message", message: placeholder() });
    await flush();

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

    // 每一片之后屏幕都不相等，而且长在同一行上（不是又开了一段）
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
    // 推理那一行在正文那一行之前，且两段各自成行（并成一行就分不出「想完了开始说」）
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

    // 整条那一份里「半句」只出现一次：增量那一段没有与它并排留在屏上
    const frame = lastFrame() ?? "";
    expect(countOf(frame, "半句")).toBe(1);
    expect(countOf(frame, t("msg.aiHeader"))).toBe(1);

    // 那一行就是整条那一行：增量传进去也不改结果
    expect(messageToLines(finished, 80, { text: "半句", reasoning: "想过" })).toEqual(
      messageToLines(finished, 80),
    );
    unmount();
  });

  it("打开会话时已经在写的那一条：前截在整条里、后截在增量里，两截接上不长丢字", async () => {
    const rig = makeRig();
    // `session.open` 交回的就是内核手上那一条：那一轮已经在写，正文到了「前半段」
    const { lastFrame, unmount } = mountChat({ rig });
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));

    const live = {
      ...placeholder(),
      status: AgentNS.MessageStatus.Writing,
      content: "前半段",
    } as unknown as AgentNS.Message;
    rig.emit({ sessionUpdate: "agent_message", message: live });
    await waitFor(() => (lastFrame() ?? "").includes("前半段"));

    // 订上这一条流之后来的片只带后那一截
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

    // 同一份增量（同样两格长度）再来一次：命中缓存，还是同一个引用
    expect(cachedMessageToLines(message, 80, { text: "一二", reasoning: "想" })).toBe(third);
  });
});

describe("输入块：不画分隔线，靠左竖线与底色划开", () => {
  it("输入区不再画分隔线：上去一行是块自己的上内边距", async () => {
    const { lastFrame, unmount } = mountChat();
    await waitFor(() => (lastFrame() ?? "").includes(MODEL_NAME));
    const frame = lastFrame() ?? "";
    expect(frame).not.toContain("───");
    // 输入行上面那一行是块的顶：只有竖线 + 内边距，一个字的正文也没有
    expect(frame.split("\n")[inputRowOf(frame) - 1] ?? "").toMatch(/^\s*$/);
    unmount();
  });
});
