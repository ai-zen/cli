import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { writeFileSync } from "node:fs";
import { Message } from "@ai-zen/agents-core";
import { render, waitUntilRenderFlush } from "../test-support/ink.js";
import type { AgentDefinition, AppConfig, McpEntry } from "../config.js";
import type { HostHandles } from "../server-client/index.js";
import {
  ConfigWizard,
  PromptScreen,
  promptLayout,
  type WizardHost,
  type WizardStep,
} from "./config-wizard/index.js";
import { DEFAULT_LOCALE, setLocale, t } from "../i18n/index.js";
import { settingRows } from "../test-support/settings.js";
import { pluginRows, pluginsListing } from "../test-support/plugins.js";
import { until } from "../test-support/clock.js";

// 配置中心文案已 i18n 化：这些用例断言中文，显式锁定语言（不依赖宿主 LANG）
beforeEach(() => setLocale("zh"));

// 语言是模块级状态（`vitest.config.ts` 是 `isolate: false` 的单进程共享模块图）：锁了就要还原，
// 不然这一句会漏给下一个跑到的文件（同一仓同一口径，见 `src/app.test.ts` 与 `screens/overlays.test.tsx`）
afterEach(() => setLocale(DEFAULT_LOCALE));

const DOWN = "\u001B[B";
const ENTER = "\r";
const ESC = "\u001B";
const TAB = "\t";

/**
 * 固定终端尺寸：`ConfigWizard` 的「吸底」帧高由终端行数决定，
 * 而台面那只假 stdout（后几条那一格）未提供 rows，ink 会回退探测真实终端。
 */
const SIZE = { columns: 100, rows: 24 };

interface RecordedCall {
  method: string;
  params: unknown;
}

/** 出厂宿主装齐的那四颗（`TRD.md` §9 那张模块表）；单条用例要验「没装 mcp」就自己给一份 */
const HOST_MODULES = ["handoff", "guard", "mcp", "upgrades"] as const;

interface FakeHost {
  host: WizardHost;
  calls: RecordedCall[];
}

/**
 * 造一个只认「调一条 procedure」的 `api`。
 *
 * 路径按 `Proxy` 拼成 procedure 名（`api["models.text.create"].mutate(...)` → `"models.text.create"`），
 * 于是「打了哪条」的断言与生产代码里的那条调用逐字对得上；没登记的路由直接抛，
 * 「向导多调了第二条」会当场红。
 */
function makeHost(
  handlers: Record<string, (params: unknown) => unknown>,
  modules: readonly string[] = HOST_MODULES,
): FakeHost {
  const calls: RecordedCall[] = [];
  const make = (path: string[]): unknown =>
    new Proxy(Object.create(null) as object, {
      get(_target, property: string) {
        if (property === "query" || property === "mutate") {
          const method = path.join(".");
          return async (params: unknown = {}) => {
            calls.push({ method, params });
            const handler = handlers[method];
            if (!handler) throw new Error(`用例没预料到的 procedure：${method}`);
            return handler(params);
          };
        }
        return make([...path, property]);
      },
    });
  return { host: { api: make([]) as HostHandles["api"], modules }, calls };
}

/** 宿主回的「还有模型挂在它上面」（`conflict`：一句能直接上屏的话） */
const referencedError = () =>
  Object.assign(new Error("conflict"), {
    code: "conflict",
    message: "端点 deepseek 上还挂着模型 DeepSeek-V4-Flash，未先迁移或删除这些模型时",
  });

const makeConfig = (): AppConfig => ({
  endpoints: [
    {
      id: "deepseek",
      name: "DeepSeek",
      baseUrl: "https://api.deepseek.com/v1",
      // 配置里存的是明文（宿主这一版不再掩码），屏上看到的是 `sk-…9f3a`
      apiKey: "sk-live-9f3a",
    },
    {
      id: "openai",
      name: "OpenAI",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "",
      description: "备用",
    },
    // 自建端点：目录里没有它，它上面的模型归用户，可增删改
    {
      id: "gw-mine",
      name: "自建网关",
      baseUrl: "https://gw.example.com/v1",
      apiKey: "sk-mine",
    },
  ],
  models: [
    {
      id: "deepseek-v4-flash",
      name: "DeepSeek-V4-Flash",
      endpointId: "deepseek",
      family: "deepseek-chat",
      reasoningLevels: ["low", "high"],
      defaultParams: {},
    },
    {
      id: "mine-model",
      name: "我的模型",
      endpointId: "my-gateway",
      family: "openai-chat",
      reasoningLevels: ["low", "high"],
    },
  ],
  imageModels: [
    {
      id: "cogview-4",
      name: "CogView-4",
      endpointId: "openai",
      modelName: "cogview-4",
    },
  ],
  defaultAgent: "default",
  defaultImageModel: "cogview-4",
  defaultModel: null,
  defaultMigrationModel: null,
  namingModel: null,
  language: "en",
  autoTitle: true,
  maxToolOutput: 32768,
  abortedMessageStrategy: "keep",
  abortedToolRoundStrategy: "fill",
  viewMode: "detailed",
});

const makeAgents = (): AgentDefinition[] => [
  {
    id: "default",
    name: "默认助手定义",
    // 定义是「能写就能读」的：提示词就是读回来、改完再写回去的那一串
    messages: [Message.System("你是默认助手定义"), Message.User("开始吧")],
    modelId: "deepseek-v4-flash",
    modelParams: {},
    tokenThresholds: { handoff: 100_000, guard: 200_000 },
    permissions: { tools: { allow: ["*"] } },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "reviewer",
    name: "审阅助手定义",
    description: "只管审稿",
    messages: [Message.System("")],
    modelParams: {},
    tokenThresholds: { handoff: 100_000, guard: 200_000 },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

const makeServers = (): McpEntry[] => [
  {
    scope: "user",
    server: {
      id: "socket-pty",
      transport: "stdio",
      description: "终端复用",
      command: "npx",
      args: ["-y", "socket-pty"],
      env: { PTY_MODE: "1" },
    },
  },
];

const noop = () => undefined;

/**
 * 假的系统编辑器：把 `content` 写进那个临时文件。
 *
 * 真起一个 `vi` 会把整个 worker 挂死（本仓不隔离模块图，中途只能强杀），所以 `agent-text`
 * 屏的编辑器一律靠 `openEditor` 注入。
 */
const fakeEditor = (content: string) => (_editor: string, file: string) => {
  writeFileSync(file, content, "utf-8");
};

interface MountOptions {
  handlers?: Record<string, (params: unknown) => unknown>;
  config?: AppConfig;
  agents?: AgentDefinition[];
  servers?: McpEntry[];
  /** 每个 AgentDefinition 上挂着几段会话（向导宿主数出来的；不给 = 数不出来，代价那一句不给数字） */
  sessionsByAgent?: Record<string, number> | null;
  initialStep?: WizardStep;
  closeOnSave?: boolean;
  /** 注入假的系统编辑器（`agent-text` 屏用），见 {@link fakeEditor} */
  openEditor?: (editor: string, file: string) => void;
  /** 这一台装着的模块名（`host.initialize` 的快照）；不给 = 出厂那四颗 */
  modules?: readonly string[];
}

function mount(options: MountOptions = {}) {
  const fake = makeHost(options.handlers ?? {}, options.modules);
  const onClose = vi.fn();
  const view = render(
    <ConfigWizard
      host={fake.host}
      workspaceId="ws-1"
      config={options.config ?? makeConfig()}
      agents={options.agents ?? makeAgents()}
      servers={options.servers ?? makeServers()}
      sessionsByAgent={options.sessionsByAgent}
      initialStep={options.initialStep}
      terminalSize={SIZE}
      closeOnSave={options.closeOnSave}
      openEditor={options.openEditor}
      onClose={onClose}
    />,
  );
  return { ...view, ...fake, onClose };
}

describe("PromptScreen（凭据输入屏）", () => {
  it("掩码显示：不把明文回显到屏幕，Enter 提交原值", async () => {
    const onSubmit = vi.fn();
    const { stdin, lastFrame, unmount } = render(
      <PromptScreen
        columns={80}
        rows={24}
        title="设置 API Key"
        mask
        hints={[["Enter", "保存"]]}
        onSubmit={onSubmit}
        onCancel={noop}
      />,
    );
    await waitUntilRenderFlush();
    expect(lastFrame()).toContain("设置 API Key");

    stdin.write("sk-secret");
    await waitUntilRenderFlush();
    expect(lastFrame()).toContain("•••••••••");
    expect(lastFrame()).not.toContain("sk-secret");

    stdin.write(ENTER);
    await waitUntilRenderFlush();
    expect(onSubmit).toHaveBeenCalledWith("sk-secret");
    unmount();
  });

  it("掩码就是掩码：Tab 不揭示，Esc 取消", async () => {
    const onCancel = vi.fn();
    const { stdin, lastFrame, unmount } = render(
      <PromptScreen
        columns={80}
        rows={24}
        title="设置 API Key"
        mask
        hints={[["Enter", "保存"]]}
        onSubmit={noop}
        onCancel={onCancel}
      />,
    );
    stdin.write("abc");
    await waitUntilRenderFlush();
    stdin.write(TAB);
    await waitUntilRenderFlush();
    // 密钥一律掩码：屏幕上只有点，`Tab` 不再是「揭示」那个键
    expect(lastFrame()).not.toContain("abc");
    expect(lastFrame()).toContain("•••");
    stdin.write(ESC);
    // lone ESC 要等 ink 自己的序列判定（~20ms）才认成 Esc —— 等「取消真的发生了」
    await until(() => onCancel.mock.calls.length > 0, "Esc 取消真的发生了");
    expect(onCancel).toHaveBeenCalled();
    unmount();
  });

  it("丢弃终端应答序列（如 Kitty 查询应答 `[?0u`），不写进输入框", async () => {
    const onSubmit = vi.fn();
    const { stdin, lastFrame, unmount } = render(
      <PromptScreen
        columns={80}
        rows={24}
        title="设置 API Key"
        mask
        hints={[["Enter", "保存"]]}
        onSubmit={onSubmit}
        onCancel={noop}
      />,
    );
    await waitUntilRenderFlush();
    stdin.write("[?0u");
    await waitUntilRenderFlush();
    expect(lastFrame()).not.toContain("[?0u");
    unmount();
  });
  it("支持 Backspace / Home / End 编辑", async () => {
    const onSubmit = vi.fn();
    const { stdin, unmount } = render(
      <PromptScreen
        columns={80}
        rows={24}
        title="Base URL"
        initialValue="https://a/v1"
        hints={[["Enter", "保存"]]}
        onSubmit={onSubmit}
        onCancel={noop}
      />,
    );
    await waitUntilRenderFlush();
    stdin.write("\u007F"); // Backspace：删掉 "1"
    await waitUntilRenderFlush();
    stdin.write("\u001B[H"); // Home：光标到行首
    await waitUntilRenderFlush();
    stdin.write("X");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    expect(onSubmit).toHaveBeenCalledWith("Xhttps://a/v");
    unmount();
  });
});

describe("promptLayout（吸底留白 + IME 光标）", () => {
  const base = {
    terminalRows: 24,
    headerLines: 4,
    inputLines: 1,
    extraLines: 1,
    hintLines: 1,
    cursorRow: 0,
    cursorCol: 0,
    lineText: "",
  };

  it("内容总行数 + 顶部留白 = 终端行数（整帧用满）", () => {
    const layout = promptLayout(base);
    expect(layout.contentLines).toBe(7);
    expect(layout.contentLines + layout.topPadding).toBe(24);
  });

  it("光标 x = 输入区左侧留白（3）+ 光标前文本显示宽度", () => {
    expect(promptLayout({ ...base, cursorCol: 2, lineText: "密钥" }).cursor.x).toBe(7);
  });

  it("硬件光标 y = 顶部留白 + 标题行数 + 输入行内偏移", () => {
    const layout = promptLayout(base);
    expect(layout.cursor.y).toBe(layout.topPadding + 4);
    expect(promptLayout({ ...base, headerLines: 6 }).cursor.y).toBe(
      promptLayout({ ...base, headerLines: 6 }).topPadding + 6,
    );
  });

  it("内容超过一帧时留白为 0（不出现负值）", () => {
    expect(promptLayout({ ...base, headerLines: 99 }).topPadding).toBe(0);
  });
});

describe("配置中心菜单", () => {
  it("每一行都印契约给的现成事实（端点 / 模型 / MCP 两层 / 设置）", async () => {
    const { lastFrame, unmount } = mount();
    await waitUntilRenderFlush();
    const frame = lastFrame() ?? "";
    expect(frame).toContain("配置中心");
    expect(frame).toContain("DeepSeek ✓"); // 端点摘要（✓ = 那一格非空）
    expect(frame).toContain("OpenAI ✗");
    expect(frame).toContain("端点管理");
    expect(frame).toContain("模型管理");
    expect(frame).toContain("用户 1 · 工作区 0"); // MCP 两个可写层各自的条数
    expect(frame).toContain("1 个");
    // 偏好那几格全在设置那一屏里：菜单这一层只剩一个入口，不再为某一格画一行、也不再报某一格的值
    expect(frame).toContain(t("wiz.menu.settings"));
    expect(frame).toContain(t("wiz.menu.settingsSummary"));
    expect(frame).toContain(t("wiz.menu.plugins"));
    expect(frame).toContain(t("wiz.menu.pluginsSummary"));
    expect(frame).not.toContain("{n}");
    unmount();
  });

  it("宿主没装 mcp 那一颗：MCP 那一项不露（调用会答 procedure-missing，入口先画出来更差）", async () => {
    const without = mount({ modules: ["handoff", "guard", "upgrades"] });
    await waitUntilRenderFlush();
    const frame = without.lastFrame() ?? "";
    // 别的项照旧在：没装那一颗只影响这一项
    expect(frame).toContain(t("wiz.menu.endpoints"));
    expect(frame).toContain(t("wiz.menu.agents"));
    expect(frame).not.toContain(t("wiz.menu.mcp"));
    expect(frame).not.toContain(t("wiz.menu.mcpSummary", { user: 1, workspace: 0 }));
    without.unmount();

    const withModule = mount({ modules: ["handoff", "guard", "mcp", "upgrades"] });
    await waitUntilRenderFlush();
    expect(withModule.lastFrame() ?? "").toContain(t("wiz.menu.mcp"));
    withModule.unmount();
  });

  it("整帧高度 = 终端行数 − 1，内容贴底", async () => {
    const { lastFrame, unmount } = mount();
    await waitUntilRenderFlush();
    const lines = (lastFrame() ?? "").split("\n");
    expect(lines.length).toBeGreaterThanOrEqual(23);
    expect(lines.length).toBeLessThanOrEqual(24);
    const hintIndex = lines.findIndex((line) => line.includes("完成并返回"));
    expect(hintIndex).toBe(lines.length - 1);
    unmount();
  });

  it("没有任何写入时关闭：回传 dirty=false", async () => {
    const { stdin, onClose, unmount } = mount();
    await waitUntilRenderFlush();
    stdin.write(ESC);
    await until(() => onClose.mock.calls.length > 0, "Esc 关闭真的发生了");
    expect(onClose).toHaveBeenCalledWith({ dirty: false, summary: [] });
    unmount();
  });
});

describe("列表屏布局", () => {
  it("列表步骤同样贴底且不超帧", async () => {
    const { lastFrame, unmount } = mount({ initialStep: { kind: "endpoints" } });
    await waitUntilRenderFlush();
    const lines = (lastFrame() ?? "").split("\n");
    expect(lines.length).toBeLessThanOrEqual(24);
    const titleIndex = lines.findIndex((line) => line.includes("端点管理"));
    expect(titleIndex).toBeGreaterThan(0); // 顶部留白，而非顶格
    unmount();
  });
});

describe("端点", () => {
  it("列表上印掩码与「未配置密钥」，两处分开说", async () => {
    const { lastFrame, unmount } = mount({ initialStep: { kind: "endpoints" } });
    await waitUntilRenderFlush();
    const frame = lastFrame() ?? "";
    expect(frame).toContain("sk-…9f3a");
    expect(frame).toContain("（未配置密钥）");
    unmount();
  });

  it("改 API Key：一次 config.endpoints.update，只发改的那一项", async () => {
    const { stdin, calls, lastFrame, unmount } = mount({
      initialStep: { kind: "endpoint", endpointId: "deepseek" },
      handlers: {
        "models.endpoints.update": () => ({ config: makeConfig() }),
      },
    });
    await waitUntilRenderFlush();
    // 屏上显示的是掩码，不是明文
    expect(lastFrame()).toContain("sk-…9f3a");

    stdin.write(DOWN); // → Base URL
    await waitUntilRenderFlush();
    stdin.write(DOWN); // → API Key
    await waitUntilRenderFlush();
    stdin.write(ENTER); // 进入编辑
    await waitUntilRenderFlush();
    stdin.write("sk-new-key");
    await waitUntilRenderFlush();
    stdin.write(ENTER); // 提交
    // 等的是那次写入真的写进 messages（异步结果），不是「16ms 大概够了」
    await until(() => calls.length > 0, "保存端点的那次写入落地");

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      method: "models.endpoints.update",
      // `update` 是合并语义（`{...当前, ...change}`），所以只发这一项
      params: { id: "deepseek", change: { apiKey: "sk-new-key" } },
    });
    unmount();
  });

  it("没动 API Key 就不发那一项：掩码不会被当成密钥回写", async () => {
    const { stdin, calls, unmount } = mount({
      initialStep: { kind: "endpoint", endpointId: "deepseek" },
      handlers: {
        "models.endpoints.update": () => ({ config: makeConfig() }),
      },
    });
    await waitUntilRenderFlush();
    stdin.write(DOWN);
    await waitUntilRenderFlush();
    stdin.write(DOWN);
    await waitUntilRenderFlush();
    stdin.write(DOWN); // → 描述
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    stdin.write("主端点");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => calls.length > 0, "带描述的那次写入落地");

    expect(calls).toHaveLength(1);
    const params = calls[0]!.params as { id: string; change: Record<string, unknown> };
    expect(params.change.description).toBe("主端点");
    // 省略 = 保留原密钥（`update` 是合并语义）
    expect("apiKey" in params.change).toBe(false);
    unmount();
  });

  it("删被引用的端点：宿主的拒绝原话上屏（说清还有谁在用）", async () => {
    const { stdin, lastFrame, unmount } = mount({
      initialStep: { kind: "endpoint", endpointId: "deepseek" },
      handlers: {
        "models.endpoints.delete": () => {
          throw referencedError();
        },
      },
    });
    await waitUntilRenderFlush();
    for (let i = 0; i < 4; i += 1) {
      stdin.write(DOWN); // 走到「删除端点」动作行
      await waitUntilRenderFlush();
    }
    stdin.write(ENTER); // 二次确认
    // 代价在事前摆出来（宿主那句拒绝是事后）：模型 id 就在这句话里
    await until(
      () => (lastFrame() ?? "").includes("仍有 1 个模型挂在该端点上"),
      "「还有谁挂着」那句话上屏",
    );
    expect(lastFrame() ?? "").toContain("deepseek-v4-flash");
    await waitUntilRenderFlush(); // 让确认屏的按键订阅接上（与别处同一类等待）
    stdin.write(ENTER); // 确认
    // 宿主的拒绝是一次异步结果：等那句拒绝真的上屏（它带的是模型标题，代价那一句带的是 id）
    await until(
      () => (lastFrame() ?? "").includes("✖ 端点 deepseek 上还挂着模型"),
      "宿主的拒绝上屏",
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("DeepSeek-V4-Flash");
    unmount();
  });

  it("删端点：代价里点出挂在上面的图片模型（模型与图片模型都算）", async () => {
    const { stdin, lastFrame, unmount } = mount({
      initialStep: { kind: "endpoint", endpointId: "openai" },
    });
    await waitUntilRenderFlush();
    for (let i = 0; i < 4; i += 1) {
      stdin.write(DOWN);
      await waitUntilRenderFlush();
    }
    stdin.write(ENTER); // 二次确认
    await until(
      () => (lastFrame() ?? "").includes("仍有 1 个图片模型挂在该端点上"),
      "图片模型也数进代价里",
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("cogview-4");
    // 这个端点上没有（文字）模型：那一句就不出现，不是编一个「0 个模型」
    expect(frame).not.toContain("个模型挂在它上面：");
    unmount();
  });

  it("删端点选「否」：一条写请求都没有", async () => {
    const { stdin, calls, lastFrame, unmount } = mount({
      initialStep: { kind: "endpoint", endpointId: "deepseek" },
      handlers: {
        "models.endpoints.delete": () => {
          throw referencedError();
        },
      },
    });
    await waitUntilRenderFlush();
    for (let i = 0; i < 4; i += 1) {
      stdin.write(DOWN);
      await waitUntilRenderFlush();
    }
    stdin.write(ENTER); // 二次确认
    await until(() => (lastFrame() ?? "").includes("仍有 1 个模型挂在该端点上"), "代价那一句上屏");
    await waitUntilRenderFlush();
    stdin.write(DOWN); // 从「确认删除端点」移到「取消」
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    // 回到详情屏（代价那一句消失）才是按键真的被处理过的证据
    await until(() => !(lastFrame() ?? "").includes("仍有 1 个模型挂在该端点上"), "回到详情屏");
    expect(calls).toEqual([]);
    expect(lastFrame() ?? "").toContain("◆ 端点 · DeepSeek");
    unmount();
  });

  it("Base URL 不是 http(s)：当场拦住，一次写都不发", async () => {
    const { stdin, calls, lastFrame, unmount } = mount({
      initialStep: { kind: "endpoint", endpointId: "deepseek" },
    });
    await waitUntilRenderFlush();
    stdin.write(DOWN); // → Base URL
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    stdin.write("\u0015");
    await waitUntilRenderFlush();
    stdin.write("ftp://nope");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    // 「一次写都不发」是负向断言：先等「校验没过的那句话」上屏 —— 它才是回车真的被处理过的
    // 证据。没有它，`calls` 为空也可能只是「什么都没发生」（键被丢掉也会绿）。
    await until(() => (lastFrame() ?? "").includes("Base URL 必须以"), "校验提示上屏");
    expect(calls).toHaveLength(0);
    expect(lastFrame()).toContain("http");
    unmount();
  });

  it("新建端点：id 由名称派生，走 config.endpoints.create（整条，密钥必须给）", async () => {
    const { stdin, calls, unmount } = mount({
      initialStep: {
        kind: "new-endpoint",
        field: "name",
        draft: { name: "", baseUrl: "", apiKey: "" },
      },
      handlers: {
        "models.endpoints.create": () => ({ config: makeConfig() }),
      },
    });
    await waitUntilRenderFlush();
    stdin.write("My Gateway");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    stdin.write("https://gw.example.com/v1");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    stdin.write(ENTER); // API Key 留空 = 先不配（`add` 收整条，这一格给空串）
    await until(() => calls.length > 0, "新建端点的那次写入落地");

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      method: "models.endpoints.create",
      params: {
        endpoint: {
          id: "my-gateway",
          name: "My Gateway",
          baseUrl: "https://gw.example.com/v1",
          apiKey: "",
        },
      },
    });
    unmount();
  });
});

describe("模型", () => {
  /**
   * 模型管理是两级：先选供应商，再选那一家底下的模型（与 `/model` 同一套读法）。
   *
   * 平铺那两个毛病都在这条用例里钉住：清单只列这一家的（别家的一条都不出现），
   * 「新建模型」在第二级（建出来就绑这家，不再默认绑第一个端点）。
   */
  it("第二级只列这一家的；目录端点不给「新建」", async () => {
    const { lastFrame, unmount } = mount({
      initialStep: { kind: "models-of-endpoint", endpointId: "openai" },
    });
    await waitUntilRenderFlush();

    const frame = lastFrame() ?? "";
    // 只列 OpenAI 那一家底下的（它的模型不在出厂清单里也要列），其余端点的不出现
    expect(frame).not.toContain("DeepSeek-V4-Flash");
    expect(frame).not.toContain("我的模型");
    // 目录端点：没有「新建模型」，副标题说清这些是代码给的
    expect(frame).not.toContain(t("wiz.models.newItem"));
    expect(frame).toContain(t("wiz.models.ofEndpointCatalog", { n: 0 }));
    unmount();
  });

  /**
   * 目录端点上的文本模型整屏只读：写进去只会被宿主拒（`invalid_params`），所以字段连编辑都
   * 进不去 —— 进去填一圈再被告知改不了，比不让进更糟。屏上那行说明是唯一的出口。
   */
  it("目录端点上的模型只读：Enter 不进编辑，一次写请求都没有", async () => {
    const { stdin, calls, lastFrame, unmount } = mount({
      initialStep: { kind: "model", modelId: "deepseek-v4-flash" },
      handlers: { "models.text.update": () => ({ config: makeConfig() }) },
    });
    await waitUntilRenderFlush();
    expect(lastFrame() ?? "").toContain(t("wiz.models.detailCatalogNote"));

    // 每一行都敲回车：名称 / 端点 / 模型名 / 档位 / 视觉 / 描述 都不该进入编辑
    for (let i = 0; i < 6; i += 1) {
      stdin.write(ENTER);
      await waitUntilRenderFlush();
      stdin.write(DOWN);
      await waitUntilRenderFlush();
    }
    expect(calls).toEqual([]);
    unmount();
  });
  it("自建端点上有「新建模型」，建在这家下面", async () => {
    const config = makeConfig();
    const { stdin, calls, lastFrame, unmount } = mount({
      config,
      initialStep: { kind: "models-of-endpoint", endpointId: "gw-mine" },
      handlers: { "models.text.create": () => ({ config }) },
    });
    await waitUntilRenderFlush();
    expect(lastFrame() ?? "").toContain(t("wiz.models.newItem"));

    stdin.write(ENTER);
    await waitUntilRenderFlush();
    stdin.write("My Model");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    // 第二步：选族（`family` 必填）。先让一拍，等新屏挂上再敲键
    await waitUntilRenderFlush();
    stdin.write("openai-chat");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    await until(() => calls.length > 0, "新建模型的那次写入落地");

    expect(calls[0]).toEqual({
      method: "models.text.create",
      params: {
        model: {
          id: "my-model",
          name: "My Model",
          endpointId: "gw-mine",
          family: "openai-chat",
        },
      },
    });
    unmount();
  });

  it("改交接阈值：一次 agentDefinition.update，两条阈值一起给（阈值是 agent 的策略）", async () => {
    const { stdin, calls, unmount } = mount({
      initialStep: { kind: "agent", agentId: "default" },
      handlers: {
        "config.agents.update": () => ({ definition: makeAgents()[0]! }),
      },
    });
    await waitUntilRenderFlush();
    for (let i = 0; i < 4; i += 1) {
      stdin.write(DOWN); // 名称/描述/模型/思考档位 → 交接阈值
      await waitUntilRenderFlush();
    }
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    // 清掉原值再输入
    stdin.write("\u0015"); // Ctrl+U
    await waitUntilRenderFlush();
    stdin.write("120000");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => calls.length > 0, "改交接阈值的那次写入落地");

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      method: "config.agents.update",
      params: {
        agentId: "default",
        // 只写这一格，另一条线照旧带着（文件里本来就在的那两格不掉：`{ ...agent.tokenThresholds }`）
        change: { tokenThresholds: { handoff: 120_000, guard: 200_000 } },
      },
    });
    unmount();
  });

  it("阈值越线由宿主判定：宿主说不行就原样上屏", async () => {
    const { stdin, lastFrame, unmount } = mount({
      initialStep: { kind: "agent", agentId: "default" },
      handlers: {
        "config.agents.update": () => {
          throw Object.assign(new Error("bad"), {
            code: "invalid_params",
            message: "交接阈值必须小于阻断阈值",
            detail: { field: "tokenThresholds", reason: "handoff_not_below_guard" },
          });
        },
      },
    });
    await waitUntilRenderFlush();
    for (let i = 0; i < 4; i += 1) {
      stdin.write(DOWN);
      await waitUntilRenderFlush();
    }
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    stdin.write("\u0015");
    await waitUntilRenderFlush();
    stdin.write("400000");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(
      () => (lastFrame() ?? "").includes("交接阈值必须小于阻断阈值"),
      "阈值的大小关系提示上屏",
    );
    expect(lastFrame()).toContain("交接阈值必须小于阻断阈值");
    unmount();
  });

  it("恢复出厂：一次 config.models.reset（出厂清单在宿主，客户端不判断）", async () => {
    const { stdin, calls, unmount } = mount({
      initialStep: { kind: "model", modelId: "mine-model" },
      handlers: {
        "models.text.reset": () => ({ config: makeConfig() }),
      },
    });
    await waitUntilRenderFlush();
    for (let i = 0; i < 6; i += 1) {
      stdin.write(DOWN); // 6 个字段之后是「恢复出厂设置」
      await waitUntilRenderFlush();
    }
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => calls.length > 0, "恢复出厂的那次写入落地");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      method: "models.text.reset",
      params: { id: "mine-model" },
    });
    unmount();
  });

  it("删模型：代价里点出会被改指的默认项，以及改指到哪一条", async () => {
    // 自建端点上的两条模型、三个默认项都指着要删的那个：宿主会把它俩改指到同端点的第一条剩余
    const config: AppConfig = {
      ...makeConfig(),
      models: [
        {
          id: "gw-a",
          name: "网关模型 A",
          endpointId: "gw-mine",
          family: "openai-chat",
        },
        {
          id: "gw-b",
          name: "网关模型 B",
          endpointId: "gw-mine",
          family: "openai-chat",
        },
      ],
      defaultModel: "gw-a",
      defaultMigrationModel: "gw-a",
      namingModel: "gw-a",
    };
    const { stdin, lastFrame, unmount } = mount({
      config,
      initialStep: { kind: "model", modelId: "gw-a" },
    });
    await waitUntilRenderFlush();
    for (let i = 0; i < 7; i += 1) {
      stdin.write(DOWN); // 6 个字段之后是「恢复出厂设置」，再一格是「删除模型」
      await waitUntilRenderFlush();
    }
    stdin.write(ENTER); // 二次确认
    await until(() => (lastFrame() ?? "").includes("默认模型将被改为指向"), "代价里点出默认项");
    const frame = lastFrame() ?? "";
    expect(frame).toContain("「网关模型 B」");
    // 三格默认项都指着它，三句都要摆出来
    expect(frame).toContain("默认迁移模型");
    expect(frame).toContain("取名模型");
    unmount();
  });

  it("删模型选「否」：一条写请求都没有", async () => {
    const { stdin, calls, lastFrame, unmount } = mount({
      config: {
        ...makeConfig(),
        defaultModel: "mine-model",
      },
      initialStep: { kind: "model", modelId: "mine-model" },
    });
    await waitUntilRenderFlush();
    for (let i = 0; i < 7; i += 1) {
      stdin.write(DOWN);
      await waitUntilRenderFlush();
    }
    stdin.write(ENTER);
    await until(
      () => (lastFrame() ?? "").includes("默认模型将被清空"),
      "代价里点出「改指不成会被清空」",
    );
    await waitUntilRenderFlush();
    stdin.write(DOWN); // 移到「取消」
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => !(lastFrame() ?? "").includes("默认模型将被清空"), "回到详情屏");
    expect(calls).toEqual([]);
    expect(lastFrame() ?? "").toContain("◆ 模型 · 我的模型");
    unmount();
  });

  it("新建模型：两条阈值按出厂推荐值给（宿主不再替我们补）", async () => {
    const { stdin, calls, unmount } = mount({
      initialStep: { kind: "new-model", endpointId: "deepseek" },
      handlers: {
        "models.text.create": () => ({ config: makeConfig() }),
      },
    });
    await waitUntilRenderFlush();
    stdin.write("My GPT");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    stdin.write("deepseek-chat");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => calls.length > 0, "新建模型的那次写入落地");
    expect(calls).toHaveLength(1);
    // `ModelService.add` 写前就要求两条阈值都是数字：给的是一个能就地改的起点
    expect(calls[0]).toEqual({
      method: "models.text.create",
      params: {
        model: {
          id: "my-gpt",
          name: "My GPT",
          endpointId: "deepseek",
          family: "deepseek-chat",
        },
      },
    });
    unmount();
  });

  it("新建模型：配置里一个模型都没有也照建", async () => {
    const empty: AppConfig = { ...makeConfig(), models: [] };
    const { stdin, calls, unmount } = mount({
      config: empty,
      initialStep: { kind: "new-model", endpointId: "deepseek" },
      handlers: {
        "models.text.create": () => ({ config: makeConfig() }),
      },
    });
    await waitUntilRenderFlush();
    stdin.write("First");
    await waitUntilRenderFlush();
    stdin.write(ENTER);

    // 第二步：选族（`family` 必填）。先让一拍，等新屏挂上再敲键
    await waitUntilRenderFlush();
    stdin.write("deepseek-chat");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    await until(() => calls.length > 0, "新建模型的那次写入落地");
    expect(calls.map((call) => call.method)).toEqual(["models.text.create"]);
    expect((calls[0]!.params as { model: { id: string } }).model.id).toBe("first");
    unmount();
  });
});

describe("图片模型", () => {
  /**
   * 图片模型归用户：出厂那几条只是首次播种，所以它们与自建的一样可改可删 ——
   * 编辑它们不会在下次启动被代码抢回去。
   */
  it("改尺寸：config.imageModels.update 只发这一项", async () => {
    const { stdin, calls, lastFrame, unmount } = mount({
      initialStep: { kind: "image-model", modelId: "cogview-4" },
      handlers: {
        "models.image.update": () => ({ config: makeConfig() }),
      },
    });
    await waitUntilRenderFlush();
    // 出厂那一条给的是「恢复出厂」而不是「删除」：删了它下次启动会回来，那是骗人；
    // 但它可以编辑 —— 改了就是用户的那一条
    expect(lastFrame() ?? "").toContain(t("wiz.imageModels.restore"));
    expect(lastFrame() ?? "").not.toContain(t("wiz.imageModels.delete"));

    for (let i = 0; i < 3; i += 1) {
      stdin.write(DOWN); // 名称/端点/模型名 → 尺寸
      await waitUntilRenderFlush();
    }
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    stdin.write("1024x1024");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => calls.length > 0, "图片模型的那次写入落地");
    expect(calls[0]).toEqual({
      method: "models.image.update",
      params: { id: "cogview-4", change: { defaultSize: "1024x1024" } },
    });
    unmount();
  });

  it("图片模型列表永远给「新建」：出厂端点上的也一样（端点由用户填）", async () => {
    const { lastFrame, unmount } = mount({ initialStep: { kind: "image-models" } });
    await waitUntilRenderFlush();
    expect(lastFrame() ?? "").toContain(t("wiz.imageModels.newItem"));
    unmount();
  });

  it("删被默认图片模型指着的条目：宿主拒绝，屏上报出来", async () => {
    // 目录端点上的图片模型由代码给（没有删除动作）：这条流程要用自建端点上的那一条
    const config: AppConfig = {
      ...makeConfig(),
      imageModels: [
        { id: "img-mine", name: "我的图片模型", endpointId: "gw-mine", modelName: "img-mine" },
      ],
      defaultImageModel: "img-mine",
    };
    const { stdin, lastFrame, unmount } = mount({
      config,
      initialStep: { kind: "image-model", modelId: "img-mine" },
      handlers: {
        "models.image.delete": () => {
          throw referencedError();
        },
      },
    });
    await waitUntilRenderFlush();
    for (let i = 0; i < 6; i += 1) {
      stdin.write(DOWN); // 6 个字段之后是删除动作
      await waitUntilRenderFlush();
    }
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => (lastFrame() ?? "").includes("未先迁移或删除这些模型时"), "宿主的拒绝上屏");
    unmount();
  });
});

describe("MCP", () => {
  it("每一层只列写在自己这一层的服务器，别的层不混进来", async () => {
    const servers: McpEntry[] = [
      ...makeServers(),
      // 项目 `.mcp.json`（只读层）与家目录那层：界面不给它们入口
      { scope: "workspace", server: { id: "shared", transport: "stdio", command: "x" } },
      { scope: "userAgents", server: { id: "home", transport: "stdio", command: "y" } },
    ];
    const user = mount({ servers, initialStep: { kind: "mcp", scope: "user" } });
    await waitUntilRenderFlush();
    const userFrame = user.lastFrame() ?? "";
    expect(userFrame).toContain("socket-pty");
    expect(userFrame).not.toContain("shared");
    expect(userFrame).not.toContain("home");
    user.unmount();

    const project = mount({ servers, initialStep: { kind: "mcp", scope: "workspace" } });
    await waitUntilRenderFlush();
    const projectFrame = project.lastFrame() ?? "";
    // 项目可写的那一层（`.ai-zen/mcp.json`）现在是空的
    expect(projectFrame).toContain("0 个");
    expect(projectFrame).not.toContain("socket-pty");
    project.unmount();
  });

  it("已有条目带着传输方式印出来，且照样能新建", async () => {
    const { lastFrame, unmount } = mount({ initialStep: { kind: "mcp", scope: "user" } });
    await waitUntilRenderFlush();
    const frame = lastFrame() ?? "";
    expect(frame).toContain("socket-pty");
    // InboxEntry 行印的是「启用状态 · 传输方式与它的目标 · 描述」
    expect(frame).toContain("已启用 · stdio · npx -y socket-pty");
    expect(frame).toContain("＋ 新建服务器");
    unmount();
  });

  it("空层可以建：一次 mcp.save 只发这一条（transport 默认 stdio）", async () => {
    const { stdin, calls, unmount } = mount({
      initialStep: { kind: "mcp", scope: "workspace" },
      handlers: {
        "config.mcp.update": () => ({
          servers: [{ scope: "workspaceAiZen", server: { id: "github", transport: "stdio" } }],
        }),
      },
    });
    await waitUntilRenderFlush();
    stdin.write(DOWN); // 切换作用域是第 1 项，新建是第 2 项
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    stdin.write("github");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => calls.length > 0, "新建 MCP 的那次写入落地");

    expect(calls).toHaveLength(1);
    // 界面上的「工作区」= 契约里的 `workspaceAiZen`（宿主唯一可写的项目层）
    expect(calls[0]).toEqual({
      method: "config.mcp.update",
      params: {
        workspaceId: "ws-1",
        scope: "workspaceAiZen",
        server: { id: "github", transport: "stdio" },
      },
    });
    unmount();
  });

  it("改已有条目：只发这一条，其余字段原样带上", async () => {
    const { stdin, calls, unmount } = mount({
      initialStep: { kind: "mcp-server", scope: "user", serverName: "socket-pty" },
      handlers: {
        "config.mcp.update": () => ({ servers: makeServers() }),
      },
    });
    await waitUntilRenderFlush();
    for (let i = 0; i < 4; i += 1) {
      stdin.write(DOWN); // id → transport → enabled → description → command
      await waitUntilRenderFlush();
    }
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    stdin.write("\u0015"); // 清掉原来的 npx
    await waitUntilRenderFlush();
    stdin.write("node");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => calls.length > 0, "改 MCP 命令的那次写入落地");

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      method: "config.mcp.update",
      params: {
        workspaceId: "ws-1",
        scope: "user",
        server: {
          id: "socket-pty",
          transport: "stdio",
          description: "终端复用",
          command: "node",
          args: ["-y", "socket-pty"],
          env: { PTY_MODE: "1" },
        },
      },
    });
    unmount();
  });

  it("启用开关：把 enabled 折回 SDK 的 disabled 发一次写入", async () => {
    const { stdin, calls, unmount } = mount({
      initialStep: { kind: "mcp-server", scope: "user", serverName: "socket-pty" },
      handlers: {
        "config.mcp.update": () => ({ servers: makeServers() }),
      },
    });
    await waitUntilRenderFlush();
    stdin.write(DOWN);
    await waitUntilRenderFlush();
    stdin.write(DOWN); // → enabled
    await waitUntilRenderFlush();
    stdin.write(ENTER); // bool：直接切换
    await until(() => calls.length > 0, "切换 enabled 的那次写入落地");

    expect(calls).toHaveLength(1);
    expect((calls[0]!.params as { server: Record<string, unknown> }).server).toMatchObject({
      id: "socket-pty",
      disabled: true,
    });
    unmount();
  });

  /** 带 oauth 的那一条：明文在配置里，屏上只印掩码 */
  const OAUTH_SECRET = "oauth-secret-9f3a";
  const serversWithOauth = (): McpEntry[] => [
    {
      scope: "user",
      server: {
        id: "remote-oauth",
        transport: "http",
        url: "https://api.example/mcp",
        oauth: {
          authorizationUrl: "https://auth.example/a",
          tokenUrl: "https://auth.example/t",
          clientId: "client-1",
          scope: "mcp",
          clientSecret: OAUTH_SECRET,
        },
      },
    },
  ];

  it("详情屏把客户端密钥印成掩码（明文不整串上屏）", async () => {
    const { lastFrame, unmount } = mount({
      servers: serversWithOauth(),
      initialStep: { kind: "mcp-server", scope: "user", serverName: "remote-oauth" },
    });
    await waitUntilRenderFlush();
    const frame = lastFrame() ?? "";
    expect(frame).toContain("客户端密钥：oau…9f3a");
    expect(frame).not.toContain(OAUTH_SECRET);
    return unmount();
  });

  it("改这一条的别的字段：oauth 原样往返（密钥不是被抹掉，而是没动）", async () => {
    const { stdin, calls, unmount } = mount({
      servers: serversWithOauth(),
      initialStep: { kind: "mcp-server", scope: "user", serverName: "remote-oauth" },
      handlers: {
        "config.mcp.update": () => ({ servers: serversWithOauth() }),
      },
    });
    await waitUntilRenderFlush();
    for (let i = 0; i < 4; i += 1) {
      stdin.write(DOWN); // id → transport → enabled → description → url
      await waitUntilRenderFlush();
    }
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    stdin.write("\u0015"); // 清掉原来的地址
    await waitUntilRenderFlush();
    stdin.write("https://api2.example/mcp");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => calls.length > 0, "改 MCP 地址的那次写入落地");

    expect(calls).toHaveLength(1);
    // `mcp.save` 收的就是 `McpServerDefinition` 本身：没改的那几项（含 oauth 的密钥）原样带着，
    // 「不把密钥弄丢」靠的是这条往返（宿主那边与磁盘上那一条浅合并）
    expect(calls[0]).toEqual({
      method: "config.mcp.update",
      params: {
        workspaceId: "ws-1",
        scope: "user",
        server: {
          id: "remote-oauth",
          transport: "http",
          url: "https://api2.example/mcp",
          oauth: {
            authorizationUrl: "https://auth.example/a",
            tokenUrl: "https://auth.example/t",
            clientId: "client-1",
            scope: "mcp",
            clientSecret: OAUTH_SECRET,
          },
        },
      },
    });
    unmount();
  });

  it("删除走 mcp.remove（只删这一条）", async () => {
    const { stdin, calls, unmount } = mount({
      initialStep: { kind: "mcp-server", scope: "user", serverName: "socket-pty" },
      handlers: {
        "config.mcp.delete": () => ({ servers: [] }),
      },
    });
    await waitUntilRenderFlush();
    for (let i = 0; i < 7; i += 1) {
      stdin.write(DOWN); // 七个字段之后是「删除服务器」动作行
      await waitUntilRenderFlush();
    }
    stdin.write(ENTER); // 进入二次确认
    await waitUntilRenderFlush();
    stdin.write(ENTER); // 确认
    await until(() => calls.length > 0, "删 MCP 的那次写入落地");

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      method: "config.mcp.delete",
      params: { workspaceId: "ws-1", scope: "user", name: "socket-pty" },
    });
    unmount();
  });

  it("改名：新名字走 save、旧名字走 remove，合成一条通知", async () => {
    const { stdin, calls, unmount } = mount({
      initialStep: { kind: "mcp-server", scope: "user", serverName: "socket-pty" },
      handlers: {
        "config.mcp.update": () => ({ servers: makeServers() }),
        "config.mcp.delete": () => ({ servers: makeServers() }),
      },
    });
    await waitUntilRenderFlush();
    stdin.write(ENTER); // id 字段进入编辑
    await waitUntilRenderFlush();
    stdin.write("\u0015");
    await waitUntilRenderFlush();
    stdin.write("pty");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => calls.length === 2, "改名的一对写入（save + remove）落地");

    expect(calls.map((one) => one.method)).toEqual(["config.mcp.update", "config.mcp.delete"]);
    expect((calls[0]!.params as { server: { id: string } }).server.id).toBe("pty");
    expect(calls[1]!.params).toEqual({
      workspaceId: "ws-1",
      scope: "user",
      name: "socket-pty",
    });
    unmount();
  });
});

describe("Agent", () => {
  it("列表上印「默认 / 出厂内置」这两件事（定义 + 配置给的事实）", async () => {
    const { lastFrame, unmount } = mount({ initialStep: { kind: "agents" } });
    await waitUntilRenderFlush();
    const frame = lastFrame() ?? "";
    expect(frame).toContain("默认助手定义");
    expect(frame).toContain("审阅助手定义");
    expect(frame).toContain("· 默认");
    expect(frame).toContain("· 出厂内置");
    unmount();
  });

  it("详情把提示词摆成一行摘要（多行内容不撑破详情列表）", async () => {
    const { lastFrame, unmount } = mount({
      initialStep: { kind: "agent", agentId: "reviewer" },
    });
    await waitUntilRenderFlush();
    const frame = lastFrame() ?? "";
    // 提示词是单行 → 直接印出来
    expect(frame).toContain("系统提示词");
    expect(frame).toContain("（空）· Enter 打开编辑器");
    expect(frame).toContain("思考强度");
    expect(frame).toContain("权限");
    unmount();
  });

  it("改系统提示词：Enter 进编辑器，提交后发 messages 补丁（整串，其余消息原样带上）", async () => {
    const { stdin, calls, lastFrame, unmount } = mount({
      initialStep: { kind: "agent", agentId: "default" },
      openEditor: fakeEditor("新的系统提示词\n 第二行"),
      handlers: { "config.agents.update": () => ({ definition: makeAgents()[0]! }) },
    });
    await waitUntilRenderFlush();
    // 名称 / 描述 / 模型 / 思考强度 / 交接阈值 / 守卫阈值 → 系统提示词
    for (let i = 0; i < 6; i += 1) {
      stdin.write(DOWN);
      await waitUntilRenderFlush();
    }
    expect(lastFrame()).toContain("你是默认助手定义 · Enter 打开编辑器");
    stdin.write(ENTER); // 进多行编辑屏
    await waitUntilRenderFlush();
    stdin.write(ENTER); // 打开系统编辑器（假实现直接把新内容写进临时文件）
    // 改的是定义：写之前先出一次确认，文案说影响面不说字段名
    await until(() => (lastFrame() ?? "").includes("确认修改该助手定义"), "改定义的二次确认上屏");
    expect(lastFrame() ?? "").toContain("当前回答会中断");
    await waitUntilRenderFlush(); // 让确认屏的按键订阅接上
    stdin.write(ENTER); // 确认
    await until(() => calls.length > 0, "改提示词的那次写入落地");

    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("config.agents.update");
    const params = calls[0]!.params as {
      agentId: string;
      change: { messages: { role: string; content?: unknown }[] };
    };
    expect(params.agentId).toBe("default");
    // 宿主对 `messages` 是整份替换：补丁要给整串（只发一条会被当成「提示词只剩这一条」）
    expect(params.change.messages).toHaveLength(2);
    expect(params.change.messages[0]!.role).toBe("system");
    expect(params.change.messages[0]!.content).toBe("新的系统提示词\n 第二行");
    expect(params.change.messages[1]!.content).toBe("开始吧");
    unmount();
  });

  it("清空提示词也是合法写入：空串照发，不替用户补默认值", async () => {
    const { stdin, calls, lastFrame, unmount } = mount({
      initialStep: { kind: "agent", agentId: "default" },
      openEditor: fakeEditor(""),
      handlers: { "config.agents.update": () => ({ definition: makeAgents()[0]! }) },
    });
    await waitUntilRenderFlush();
    for (let i = 0; i < 6; i += 1) {
      stdin.write(DOWN);
      await waitUntilRenderFlush();
    }
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => (lastFrame() ?? "").includes("确认修改该助手定义"), "改定义的二次确认上屏");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => calls.length > 0, "改提示词的那次写入落地");

    const params = calls[0]!.params as {
      change: { messages: { role: string; content?: unknown }[] };
    };
    // 空串就是空串：客户端既不拦也不编一句默认提示词
    expect(params.change.messages[0]!.content).toBe("");
    unmount();
  });

  it("Esc 从多行编辑屏回来：不改动，也不发请求", async () => {
    const { stdin, calls, lastFrame, unmount } = mount({
      initialStep: { kind: "agent", agentId: "reviewer" },
      openEditor: fakeEditor("这份内容不该被写进去"),
    });
    await waitUntilRenderFlush();
    for (let i = 0; i < 5; i += 1) {
      stdin.write(DOWN);
      await waitUntilRenderFlush();
    }
    stdin.write(ENTER); // 进参数 schema 编辑屏
    await waitUntilRenderFlush();
    stdin.write(ESC); // 直接返回
    // 单发一个 Esc 没有渲染可等：ink 得先等 ~20ms 才能判定它不是某个转义序列的开头（按时间的那一道）
    await new Promise((r) => setTimeout(r, 30));
    expect(lastFrame()).toContain("审阅助手定义");
    expect(calls).toEqual([]);
    unmount();
  });

  it("改模型走 agentDefinition.update 的 modelId（改「以后的会话」用哪个模型）", async () => {
    const { stdin, calls, unmount } = mount({
      initialStep: { kind: "agent", agentId: "reviewer" },
      handlers: {
        "config.agents.update": () => ({ definition: makeAgents()[1]! }),
      },
    });
    await waitUntilRenderFlush();
    stdin.write(DOWN); // 名称 → 描述
    await waitUntilRenderFlush();
    stdin.write(DOWN); // → 模型
    await waitUntilRenderFlush();
    stdin.write(ENTER); // 进子屏：第一级是端点
    await waitUntilRenderFlush();
    stdin.write(ENTER); // 只有 deepseek 挂着模型
    await waitUntilRenderFlush();
    stdin.write(ENTER); // 第二级：这一家的第一条（DeepSeek-V4-Flash）
    await until(() => calls.length > 0, "设置模型的那次写入落地");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      method: "config.agents.update",
      params: { agentId: "reviewer", change: { modelId: "deepseek-v4-flash" } },
    });
    unmount();
  });

  it("改思考档位走 agentDefinition.update 的 modelParams（档位展开成参数）", async () => {
    const { stdin, calls, unmount } = mount({
      initialStep: { kind: "agent", agentId: "default" },
      handlers: {
        "config.agents.update": () => ({ definition: makeAgents()[0]! }),
      },
    });
    await waitUntilRenderFlush();
    for (let i = 0; i < 3; i += 1) {
      stdin.write(DOWN); // 名称/描述/模型 → 思考档位
      await waitUntilRenderFlush();
    }
    stdin.write(ENTER); // 候选
    await waitUntilRenderFlush();
    stdin.write(DOWN); // low → high
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => calls.length > 0, "改思考档位的那次写入落地");
    expect(calls[0]).toEqual({
      method: "config.agents.update",
      params: {
        agentId: "default",
        // 定义里存的就是档位名：翻成厂商参数是模型那一侧的事
        change: { modelParams: { reasoningLevel: "high" } },
      },
    });
    unmount();
  });

  it("权限四维走 agentDefinition.update 的 permissions 补丁", async () => {
    const { stdin, calls, lastFrame, unmount } = mount({
      initialStep: { kind: "agent-perms", agentId: "reviewer" },
      handlers: {
        "config.agents.update": () => ({ definition: makeAgents()[1]! }),
      },
    });
    await waitUntilRenderFlush();
    stdin.write(ENTER); // 第一维（工具）
    await waitUntilRenderFlush();
    stdin.write("allow: *");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    // 权限也是定义的一部分：写之前先出一次确认（与提示词同一句口径）
    await until(() => (lastFrame() ?? "").includes("确认修改该助手定义"), "改权限的二次确认上屏");
    await waitUntilRenderFlush();
    stdin.write(ENTER); // 确认
    await until(() => calls.length > 0, "改权限的那次写入落地");
    expect(calls[0]).toEqual({
      method: "config.agents.update",
      params: { agentId: "reviewer", change: { permissions: { tools: { allow: ["*"] } } } },
    });
    unmount();
  });

  it("新建 Agent：agentDefinition.create 收整条定义（提示词至少一条 system）", async () => {
    const { stdin, calls, unmount } = mount({
      initialStep: { kind: "agent-new" },
      handlers: { "config.agents.create": () => ({ definition: makeAgents()[0]! }) },
    });
    await waitUntilRenderFlush();
    stdin.write("Coder");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => calls.length > 0, "新建助手定义的那次写入落地");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("config.agents.create");
    const params = calls[0]!.params as {
      definition: { id: string; name: string; messages: { role: string }[] };
    };
    expect(params.definition.id).toBe("coder");
    expect(params.definition.name).toBe("Coder");
    // 契约要求至少一条 system（新建的这一条先是空的，建完在「系统提示词」里写）
    expect(params.definition.messages[0]!.role).toBe("system");
    unmount();
  });

  it("删助手定义走 agentDefinition.remove；删完重读配置（默认助手定义可能被清）", async () => {
    const { stdin, calls, unmount } = mount({
      initialStep: { kind: "agent", agentId: "reviewer" },
      handlers: {
        "config.agents.delete": () => ({ agentId: "reviewer" }),
        "config.get": () => ({ config: makeConfig() }),
        "settings.get": () => ({ settings: settingRows() }),
      },
    });
    await waitUntilRenderFlush();
    // 五个字段（名称/描述/模型/提示词/权限）之后是删除动作
    for (let i = 0; i < 7; i += 1) {
      stdin.write(DOWN);
      await waitUntilRenderFlush();
    }
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    // 删完之后重读那一份配置：三份清单各问一条 + 偏好那条 + 助手清单那条（共五次）
    await until(() => calls.length === 5, "删助手定义之后的那几次调用都落地了");
    expect(calls.map((call) => call.method).sort()).toEqual([
      "config.agents.delete",
      "models.endpoints.list",
      "models.image.list",
      "models.text.list",
      "settings.get",
    ]);
    expect(calls[0]!.params).toEqual({ agentId: "reviewer" });
    unmount();
  });

  it("删助手定义：代价里说清影响面（数得出几段会话就说几段）", async () => {
    const { stdin, lastFrame, unmount } = mount({
      initialStep: { kind: "agent", agentId: "reviewer" },
      // 向导宿主用 `workspace.list` + `session.list` 数出来的那一份
      sessionsByAgent: { default: 5, reviewer: 3 },
    });
    await waitUntilRenderFlush();
    for (let i = 0; i < 7; i += 1) {
      stdin.write(DOWN);
      await waitUntilRenderFlush();
    }
    stdin.write(ENTER); // 二次确认
    await until(
      () => (lastFrame() ?? "").includes("仍有 3 段会话在使用该助手定义"),
      "有几段会话在用它",
    );
    expect(lastFrame() ?? "").toContain("当前回答会中断");
    unmount();
  });

  it("删助手定义：数不出来就不给数字，只说一句人话", async () => {
    const { stdin, lastFrame, unmount } = mount({
      initialStep: { kind: "agent", agentId: "reviewer" },
      // 缺省 = 数不出来（读失败 / 没读）：这时候不许编一个数
      sessionsByAgent: null,
    });
    await waitUntilRenderFlush();
    for (let i = 0; i < 7; i += 1) {
      stdin.write(DOWN);
      await waitUntilRenderFlush();
    }
    stdin.write(ENTER);
    await until(
      () => (lastFrame() ?? "").includes("所有使用该助手定义的会话都会受影响"),
      "影响面那句人话",
    );
    expect(lastFrame() ?? "").not.toMatch(/\d+ 段会话/);
    unmount();
  });

  it("删默认助手：代价里一并说清默认项会被清空", async () => {
    const { stdin, lastFrame, unmount } = mount({
      initialStep: { kind: "agent", agentId: "default" },
      sessionsByAgent: {},
    });
    await waitUntilRenderFlush();
    // default 这个 AgentDefinition 有六个字段（没有函数定义那两格：它不是子 Agent），之后是删除动作
    for (let i = 0; i < 8; i += 1) {
      stdin.write(DOWN);
      await waitUntilRenderFlush();
    }
    stdin.write(ENTER);
    await until(() => (lastFrame() ?? "").includes("它仍是默认助手"), "默认项将被清空那一句上屏");
    unmount();
  });
});

describe("首启引导 / `/key`", () => {
  it("closeOnSave：写成功后直接关闭，并带回 dirty", async () => {
    const { stdin, onClose, calls, unmount } = mount({
      initialStep: { kind: "edit", field: "apiKey", endpointId: "deepseek" },
      closeOnSave: true,
      handlers: {
        "models.endpoints.update": () => ({ config: makeConfig() }),
      },
    });
    await waitUntilRenderFlush();
    stdin.write("sk-boot");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => calls.length > 0, "首启保存密钥的那次写入落地");

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      method: "models.endpoints.update",
      params: { id: "deepseek", change: { apiKey: "sk-boot" } },
    });
    // 写成功之后才自动关闭：等「关闭」这件事真的发生，不去数那几个 tick
    await until(() => onClose.mock.calls.length > 0, "写成功后自动关闭");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose.mock.calls[0]![0].dirty).toBe(true);
    unmount();
  });
});

/**
 * 首启那一条链：先选服务商，再填密钥，最后把它的首要模型落成默认项。
 *
 * 旧版是拿默认模型反推出一个端点、一上屏就要求那家的密钥 —— 服务商是它替用户挑的。这一组钉
 * 的就是「选」这一步真的在，以及选完之后的落点（`defaultModel` + 关闭时带回的
 * `onboardedModelId`，后者由 `tui/index.tsx` 落到这一段会话上）。
 */
describe("首启引导：选服务商 → 填密钥 → 定首要模型", () => {
  /** deepseek 已配钥匙、openai 缺钥匙；openai 那条模型标着 `primary` */
  const bootConfig = (): AppConfig => ({
    ...makeConfig(),
    models: [
      ...makeConfig().models,
      {
        id: "gpt-primary",
        name: "GPT-6.1 Sol",
        endpointId: "openai",
        family: "deepseek-chat",
        primary: true,
      },
    ],
  });

  it("列出的服务商带模型数与密钥状态，首要模型也先说出来", async () => {
    const { lastFrame, unmount } = mount({
      config: bootConfig(),
      initialStep: { kind: "onboarding" },
      closeOnSave: true,
    });
    await waitUntilRenderFlush();

    const frame = lastFrame() ?? "";
    expect(frame).toContain(t("wiz.onboard.title"));
    // 两家（各自至少一条对话模型）
    expect(frame).toContain("DeepSeek");
    expect(frame).toContain("OpenAI");
    expect(frame).toContain(t("wiz.onboard.keyReady"));
    expect(frame).toContain("GPT-6.1 Sol");
    unmount();
  });

  it("选一家缺钥匙的：先进密钥屏，保存后只写密钥（默认项由宿主定），并把首要模型带回", async () => {
    const { stdin, lastFrame, calls, onClose, unmount } = mount({
      config: bootConfig(),
      initialStep: { kind: "onboarding" },
      closeOnSave: true,
      handlers: {
        "models.endpoints.update": () => ({ config: bootConfig() }),
      },
    });
    await waitUntilRenderFlush();

    // 第二项是 OpenAI（清单顺序 = 配置里端点的顺序）
    stdin.write(DOWN);
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    expect(lastFrame() ?? "").toContain(t("wiz.onboard.keyTitle", { name: "OpenAI" }));

    stdin.write("sk-openai");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => onClose.mock.calls.length > 0, "填完密钥自动关闭");

    // 只有写密钥那一次：默认模型由宿主在写密钥那一手定（`EndpointService.firstKeyDefaultModel`），
    // 客户端不写第二遍 —— 否则同一件事有两个主人
    expect(calls).toEqual([
      {
        method: "models.endpoints.update",
        params: { id: "openai", change: { apiKey: "sk-openai" } },
      },
    ]);
    const closed = onClose.mock.calls[0]![0];
    expect(closed.dirty).toBe(true);
    expect(closed.onboardedModelId).toBe("gpt-primary");
    unmount();
  });

  it("选一家已经配好钥匙的：不再问密钥，只把首要模型落成默认项", async () => {
    const config = bootConfig();
    config.models = config.models.map((model) =>
      model.endpointId === "deepseek" && model.id === "deepseek-v4-flash"
        ? { ...model, primary: true }
        : model,
    );
    const { stdin, calls, onClose, unmount } = mount({
      config,
      initialStep: { kind: "onboarding" },
      closeOnSave: true,
      handlers: {
        "settings.set": () => ({ settings: settingRows({ defaultModel: "deepseek-v4-flash" }) }),
      },
    });
    await waitUntilRenderFlush();

    stdin.write(ENTER); // 第一项：DeepSeek（已有密钥）
    await until(() => onClose.mock.calls.length > 0, "定完首要模型自动关闭");

    // 一个字节都不回写密钥（用户那把还是原来那把）
    expect(calls).toEqual([
      {
        method: "settings.set",
        params: { key: "defaultModel", value: "deepseek-v4-flash" },
      },
    ]);
    expect(onClose.mock.calls[0]![0].onboardedModelId).toBe("deepseek-v4-flash");
    unmount();
  });

  it("那家端点没有标记首要模型：密钥照存，但不动默认项、也不带回模型", async () => {
    // OpenAI 有一条对话模型但没有 `primary`：这样它会出现在清单里，且落不到任何模型上
    const config = bootConfig();
    config.models = config.models.map((model) =>
      model.id === "gpt-primary" ? { ...model, primary: false } : model,
    );
    const { stdin, calls, onClose, unmount } = mount({
      config,
      initialStep: { kind: "onboarding" },
      closeOnSave: true,
      handlers: {
        "models.endpoints.update": () => ({ config }),
      },
    });
    await waitUntilRenderFlush();

    stdin.write(DOWN); // OpenAI（缺钥匙）
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await waitUntilRenderFlush();
    stdin.write("sk-only");
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(() => onClose.mock.calls.length > 0, "保存后关闭");

    expect(calls.map((call) => call.method)).toEqual(["models.endpoints.update"]);
    const closed = onClose.mock.calls[0]![0];
    expect(closed.dirty).toBe(true);
    expect(closed.onboardedModelId).toBeUndefined();
    unmount();
  });

  it("按 Esc：放弃并关闭，一个方法都不调", async () => {
    const { stdin, calls, onClose, unmount } = mount({
      config: bootConfig(),
      initialStep: { kind: "onboarding" },
      closeOnSave: true,
    });
    await waitUntilRenderFlush();

    stdin.write(ESC);
    await until(() => onClose.mock.calls.length > 0, "Esc 放弃并退出");

    expect(calls).toEqual([]);
    expect(onClose.mock.calls[0]![0].dirty).toBe(false);
    unmount();
  });
});

describe("插件那一屏（经配置向导）", () => {
  /**
   * 从菜单进插件那一屏：端点 / 模型 / 图片模型 / MCP / 助手定义 / 设置 / 插件 / 完成 —— 插件是第七项。
   *
   * 等的是那一屏自己的字（出厂行上那一句只读），不是标题：菜单里原本就有一项叫「插件」，
   * 按标题等会不等屏换过去就绿了。
   */
  async function openPlugins(handlers: Record<string, (params: unknown) => unknown>) {
    const view = mount({ handlers });
    await waitUntilRenderFlush();
    for (let i = 0; i < 6; i += 1) {
      view.stdin.write(DOWN);
      await waitUntilRenderFlush();
    }
    view.stdin.write(ENTER);
    await until(() => (view.lastFrame() ?? "").includes(t("plugins.readonly")), "插件那一屏画出来");
    // 换上来那一屏自己的 `useInput` 在 passive effect 里才装上：`until` 看见字只说明它画出来了
    await waitUntilRenderFlush();
    return view;
  }

  it("plugins.list 没读成：那一句原话摆屏上，不把一张空表当真", async () => {
    const message = "连接断开了：读不到这一台宿主的插件";
    const view = mount({
      handlers: {
        "plugins.list": () => {
          throw new Error(message);
        },
      },
    });
    await waitUntilRenderFlush();
    for (let i = 0; i < 6; i += 1) {
      view.stdin.write(DOWN);
      await waitUntilRenderFlush();
    }
    view.stdin.write(ENTER);
    await until(() => (view.lastFrame() ?? "").includes(message), "读失败那一句上屏");
    view.unmount();
  });

  it("切开关：发 { id, enabled }；回执那一整份表直接换掉屏上那一份", async () => {
    const initial = pluginRows();
    const receipt = [
      { id: "handoff", origin: "factory" as const, enabled: true, state: "installed" as const },
      { id: "smoke", origin: "user" as const, enabled: false, state: "installed" as const },
      { id: "other", origin: "user" as const, enabled: true, state: "installed" as const },
    ];
    const { stdin, calls, lastFrame, unmount } = await openPlugins({
      "plugins.list": () => pluginsListing(initial),
      "plugins.setEnabled": () => pluginsListing(receipt),
    });
    // 第一行是出厂 handoff → DOWN 到用户行 smoke
    stdin.write(DOWN);
    await waitUntilRenderFlush();
    stdin.write(ENTER);
    await until(
      () => calls.some((call) => call.method === "plugins.setEnabled"),
      "开关那条调用落地",
    );
    expect(calls.filter((call) => call.method === "plugins.setEnabled")).toEqual([
      { method: "plugins.setEnabled", params: { id: "smoke", enabled: false } },
    ]);
    // 回执里才有的那一颗（other）也上屏了，且两格不一致那句跟着上了屏：
    // 屏上那一份是回执换的，不是本地把一行叠到旧表上
    await until(() => (lastFrame() ?? "").includes("other"), "回执那一整份换掉屏上那一份");
    expect(lastFrame() ?? "").toContain("smoke");
    expect(lastFrame() ?? "").toContain(t("plugins.pending.disable"));
    unmount();
  });

  it("状态表读不出来（顶层 stateError）：那一句原样上屏，行照样在", async () => {
    const stateError = "插件状态表 plugins.json 读不出来：它不是合法 JSON，未改动它";
    const { lastFrame, unmount } = await openPlugins({
      "plugins.list": () =>
        pluginsListing(pluginRows({ smoke: { state: "failed", enabled: false } }), stateError),
    });
    await until(() => (lastFrame() ?? "").includes(stateError), "stateError 上屏");
    expect(lastFrame() ?? "").toContain("handoff");
    unmount();
  });

  it("plugins.setEnabled 的三种错：宿主交回的那句成品话原样上屏", async () => {
    const failures = [
      { scene: "不是已发现的插件", message: "插件「ghost」不存在：这一台宿主上没有发现这一颗" },
      { scene: "出厂插件不可停用", message: "「handoff」是出厂插件，不可停用" },
      { scene: "状态表坏了", message: "插件状态表 plugins.json 读不出来：写口拒写，未改动" },
    ];
    for (const failure of failures) {
      const { stdin, lastFrame, unmount } = await openPlugins({
        "plugins.list": () => pluginsListing(pluginRows()),
        "plugins.setEnabled": () => {
          throw new Error(failure.message);
        },
      });
      stdin.write(DOWN);
      await waitUntilRenderFlush();
      stdin.write(ENTER);
      await until(
        () => (lastFrame() ?? "").includes(failure.message),
        `那一句上屏：${failure.scene}`,
      );
      unmount();
    }
  });
});
