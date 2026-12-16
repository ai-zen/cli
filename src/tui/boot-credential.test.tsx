/**
 * 开会话之前那一趟（`boot-credential.tsx`）：把「还没配好」与「真失败」分开的那两半。
 *
 * 两层：`missingCredential` 是那一条判据本身（缺哪一格、哪一格不算缺）；`ensureBootCredential`
 * 是判据成立之后那一屏与它交回来的结果。后者钉三件只能靠读代码确认的事：
 *
 * 1. **一台模型都没有**（空配置首启）：摆的是配置向导的上手那一屏，不是一句 `bootFailed` 红字；
 * 2. **有模型、这台端点没有密钥**（出厂清单播下来的那一份）：同样是那一屏，而且填完密钥那一下
 *    就把这一趟收尾（带回选中的那台模型，向导自动关闭）；
 * 3. **宿主拒了读配置**：那是真失败 —— 宿主那一句原样抛出去，向导一次都不摆（判据不把真失败
 *    折成「还没配好」）。
 *
 * 屏上的断言逐字比中文原文，而语言是模块级状态（`vitest.config.ts` 的 `isolate: false`）：
 * 锁了就要还原，不然这几句会漏给下一个跑到的文件。
 */
import { EventEmitter } from "node:events";
import { render as inkRender } from "ink";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AgentDefinition, AppConfig } from "../config.js";
import { DEFAULT_LOCALE, setLocale, t } from "../i18n/index.js";
import type { HostHandles } from "../server-client/index.js";
import { ensureBootCredential, missingCredential } from "./boot-credential.js";
import { appliedRows, settingRows } from "../test-support/settings.js";
import { until } from "../test-support/clock.js";

beforeEach(() => setLocale("zh"));
afterEach(() => setLocale(DEFAULT_LOCALE));

/** 让出几拍宏任务：让的是执行顺序，不是时长（敲键之前必须先让一拍） */
const settle = async (turns = 2) => {
  for (let turn = 0; turn < turns; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

/** 帧是在 commit 里画的，而 `useInput` 的订阅落在 passive effect 里（排在画帧之后）：先让一拍执行顺序，再计那 4ms 真时间 */
const tick = async () => {
  await settle(1);
  await new Promise((r) => setTimeout(r, 4));
};

const DOWN = "\u001B[B";
const ENTER = "\r";
const ESC = "\u001B";

/**
 * 一台假终端，与 `ink-testing-library` 那两格同形（列数 100、每一帧留下来）。
 *
 * 为什么不用 `ink-testing-library` 的 `render`：这一册要的判据就是 `mount` 交回来的那一格
 * ——「屏退出去时 `exit(value)` 交的那个值」，只有 ink 自己的 `waitUntilExit` 给得出来。
 */
class FakeStdout extends EventEmitter {
  get columns(): number {
    return 100;
  }
  frames: string[] = [];
  private last: string | undefined;
  write = (frame: string): void => {
    this.frames.push(frame);
    this.last = frame;
  };
  lastFrame = (): string | undefined => this.last;
}

class FakeStdin extends EventEmitter {
  isTTY = true;
  private data: string | null = null;
  write = (data: string): void => {
    this.data = data;
    this.emit("readable");
    this.emit("data", data);
  };
  setEncoding = (): void => {};
  setRawMode = (): void => {};
  resume = (): void => {};
  pause = (): void => {};
  ref = (): void => {};
  unref = (): void => {};
  read = (): string | null => {
    const { data } = this;
    this.data = null;
    return data;
  };
}

interface Mounted {
  readonly stdin: FakeStdin;
  readonly stdout: FakeStdout;
  readonly exited: Promise<unknown>;
}

/** 假 `mount`：真 ink 渲染、真的 `exit(value)` 通路（交回的就是屏退出去那一刻的值） */
function harness() {
  const screens: Mounted[] = [];
  const mount = (node: ReactElement): Promise<unknown> => {
    const stdout = new FakeStdout();
    const stdin = new FakeStdin();
    const instance = inkRender(node, {
      stdout: stdout as never,
      stdin: stdin as never,
      debug: true,
      exitOnCtrlC: false,
      patchConsole: false,
    });
    const exited = instance.waitUntilExit();
    screens.push({ stdin, stdout, exited });
    return exited;
  };
  return { mount, screens };
}

interface RecordedCall {
  readonly method: string;
  readonly params: unknown;
}

/**
 * 那一份台面文档：从 `config.get` 那个桩取（它交回的 `{ config }` 里那一份）。
 *
 * 三条列表读口从这一份折出来 —— 用例的台面写的是一份文档（`configDoc()` 那一份），拆三遍是把同一件
 * 事写三遍、漏一处就是「模型空着端点满着」那种半份答案。
 */
function docOf(
  routes: Record<string, (params: Record<string, unknown>) => unknown>,
): Record<string, unknown> | undefined {
  return (routes["config.get"]?.({}) as { config?: Record<string, unknown> } | undefined)?.config;
}

/**
 * 一台假宿主：按过程名回答，把每一次调用记下来。
 *
 * 没登记的那一条当场抛：「这一趟多调了一条」红在用例里，而不是等在界面上少一行。
 *
 * `settings.get` / `settings.set` 是默认就答的那两条（偏好那一半新形状走它们）：缺省给一份出厂
 * 那张表，用例要演「用户改过哪几格」就传 `rows` 覆盖。
 */
function fakeHost(
  handlers: Record<string, (params: Record<string, unknown>) => unknown>,
  modules: readonly string[] = ["handoff", "guard", "mcp", "upgrades"],
  rows = settingRows(),
) {
  const calls: RecordedCall[] = [];
  const routes: Record<string, (params: Record<string, unknown>) => unknown> = {
    // 三条列表读口：台面手里那一份 `config` 文档（`config.get` 那个桩）折成三份 —— 与真宿主那三条
    // 列表读口同形。用例那边仍写一份 `config.get` 桩（一份文档到处当夹具），不必每处写三遍。
    "models.endpoints.list": () => ({ endpoints: (docOf(routes) ?? {}).endpoints ?? [] }),
    "models.text.list": () => ({ models: (docOf(routes) ?? {}).models ?? [] }),
    "models.image.list": () => ({ imageModels: (docOf(routes) ?? {}).imageModels ?? [] }),
    "settings.get": () => ({ settings: rows }),
    "settings.set": (params) => ({
      settings: appliedRows(rows, String(params["key"]), params["value"]),
    }),
    ...handlers,
  };
  const make = (path: string[]): unknown =>
    new Proxy(Object.create(null) as object, {
      get(_target, property: string) {
        if (property === "query" || property === "mutate") {
          const method = path.join(".");
          return async (params: Record<string, unknown> = {}) => {
            calls.push({ method, params });
            const handler = routes[method];
            if (!handler) throw new Error(`用例没预料到的 procedure：${method}`);
            return handler(params);
          };
        }
        return make([...path, property]);
      },
    });
  return {
    host: { api: make([]) as HostHandles["api"], modules } as unknown as HostHandles,
    calls,
  };
}

/** 那条默认助手：出厂那份定义不绑模型（`factory/` 的口径），于是三级解析只剩全局默认那一级 */
const definition = (): AgentDefinition => ({ id: "default", name: "默认助手定义" });

/**
 * 出厂清单播下来的那一份：四个端点都不带密钥、模型都在、没有 `defaultModel`。
 *
 * 这一份是空数据根首启**真实**落到的状态（`packages/sdk/src/factory/index.ts`）——「一台模型都
 * 没有」与它只差一个「有没有出厂模型」，两种都要落进上手那一屏。
 */
const factoryConfig = (): AppConfig => ({
  endpoints: [
    { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", apiKey: "" },
    { id: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", apiKey: "" },
  ],
  models: [
    { id: "gpt-6.1-sol", name: "GPT-6.1 Sol", endpointId: "openai", primary: true },
    { id: "deepseek-flash", name: "DeepSeek Flash", endpointId: "deepseek", primary: true },
  ],
  imageModels: [],
  defaultAgent: "default",
  ...DEFAULTS(),
});

/** 偏好那十格的默认（一份装一出厂的宿主：`test-support/settings.ts` 那一张表的读数） */
function DEFAULTS() {
  return {
    language: "en",
    autoTitle: true,
    maxToolOutput: 32768,
    abortedMessageStrategy: "keep",
    abortedToolRoundStrategy: "fill",
    defaultModel: null,
    defaultImageModel: null,
    defaultMigrationModel: null,
    namingModel: null,
  } as const;
}

/** 一份只有三份清单的文档（`config.get` 交回的那一半；偏好那一半走 `settings.get`） */
const DOC = (overrides: Record<string, unknown> = {}) => ({
  endpoints: [],
  models: [],
  imageModels: [],
  ...overrides,
});

/** 把一份 `AppConfig` 的清单那一半抽出来（假宿主交回的那一格不该带偏好） */
const documentOf = (config: AppConfig) =>
  DOC({ endpoints: config.endpoints, models: config.models, imageModels: config.imageModels });

describe("missingCredential：什么时候算「还没配好」", () => {
  it("配置里一台模型都没有：没配好", () => {
    const config: AppConfig = { ...DOC(), ...DEFAULTS(), defaultAgent: "default" };
    expect(missingCredential(config, undefined)).toBe("no-model");
  });

  it("有模型而没有一台被选中：没配好（出厂清单就是这个状态）", () => {
    expect(missingCredential(factoryConfig(), undefined)).toBe("no-model-chosen");
    // 默认助手绑了模型就不再缺这一格
    expect(missingCredential(factoryConfig(), "deepseek-flash")).toBe("no-key");
  });

  it("选中的那一台的端点没有密钥：没配好", () => {
    const config = factoryConfig();
    expect(missingCredential({ ...config, defaultModel: "gpt-6.1-sol" }, undefined)).toBe("no-key");
    // 端点一把钥匙都没有的时候，空串与没写同一条路
    expect(missingCredential({ ...config, defaultModel: "" }, undefined)).toBe("no-model-chosen");
  });

  it("配好了：不缺（助手绑的那台盖过全局默认）", () => {
    const config: AppConfig = {
      ...factoryConfig(),
      endpoints: [
        { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", apiKey: "sk-x" },
        { id: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", apiKey: "" },
      ],
      defaultModel: "deepseek-flash",
    };
    // 默认那一台没密钥，但这一段跑的助手绑的是有密钥的那一台
    expect(missingCredential(config, "gpt-6.1-sol")).toBeNull();
  });

  it("指不到模型：不算「没配好」（那是宿主建会话时说的真失败）", () => {
    const config: AppConfig = { ...factoryConfig(), defaultModel: "没有这一条" };
    expect(missingCredential(config, undefined)).toBeNull();
    // 模型在、它指的端点不在配置里
    const orphan: AppConfig = {
      ...factoryConfig(),
      models: [{ id: "ghost", endpointId: "不在", primary: true }],
      defaultModel: "ghost",
    };
    expect(missingCredential(orphan, undefined)).toBeNull();
  });
});

describe("ensureBootCredential：开会话之前那一趟", () => {
  it("一台模型都没有：摆的是配置向导的上手那一屏（不是一句 bootError 红字）", async () => {
    const config = DOC();
    const { host } = fakeHost({
      "config.get": () => ({ config }),
      "config.agents.list": () => [definition()],
      "config.mcp.list": () => ({ servers: [] }),
    });
    const { mount, screens } = harness();

    const pending = ensureBootCredential({ host, workspaceId: "ws-1", agentId: "default", mount });
    await until(() => screens.length === 1, "上手那一屏挂上来");
    await tick();

    const frame = screens[0]!.stdout.lastFrame() ?? "";
    expect(frame).toContain(t("wiz.onboard.title"));
    // 那一屏不是失败屏：宿主那一句「无法启动会话」一个字都不该出现
    expect(frame).not.toContain("无法启动会话");
    // 一家带模型的端点都没有：清单不是一句「空」+ 只剩 Esc（那是一条出不去也进不来的路），
    // 而是一个能走的入口
    expect(frame).toContain(t("wiz.endpoints.newItem"));
    expect(frame).not.toContain(t("wiz.listEmpty"));

    // 向导里放弃（Esc）：不进界面，也不是失败
    screens[0]!.stdin.write(ESC);
    await expect(pending).resolves.toEqual({ kind: "cancelled" });
  });

  it("一台模型都没有：从那一行进场能走通 —— 建端点 → 建那一条模型 → 回清单选它 → onboarded", async () => {
    // 假宿主手里那一份文档：三笔写（建端点 / 建模型 / 默认项）逐笔落到它上面，返回的也是它
    let doc: Record<string, unknown> = DOC();
    const { host, calls } = fakeHost({
      "config.get": () => ({ config: doc }),
      "config.agents.list": () => [definition()],
      "config.mcp.list": () => ({ servers: [] }),
      "models.endpoints.create": (params) => {
        doc = {
          ...doc,
          endpoints: [...(doc.endpoints as unknown[]), params["endpoint"]],
        };
        // 新过程各交自己那一份清单（`{ endpoints }` / `{ models }`），不是旧那一份文档
        return { endpoints: doc["endpoints"] };
      },
      "models.text.create": (params) => {
        doc = { ...doc, models: [...(doc.models as unknown[]), params["model"]] };
        return { models: doc["models"] };
      },
    });
    const { mount, screens } = harness();

    const pending = ensureBootCredential({ host, workspaceId: "ws-1", agentId: "default", mount });
    await until(() => screens.length === 1, "上手那一屏挂上来");
    await tick();
    const screen = screens[0]!;

    // 第一下：那一个入口（不是 Esc）
    screen.stdin.write(ENTER);
    await tick();
    expect(screen.stdout.lastFrame() ?? "").toContain(t("wiz.newEndpoint.nameTitle"));

    screen.stdin.write("网关");
    await tick();
    screen.stdin.write(ENTER);
    await tick();
    expect(screen.stdout.lastFrame() ?? "").toContain(t("wiz.newEndpoint.baseUrlTitle"));

    screen.stdin.write("https://gw.example.com/v1");
    await tick();
    screen.stdin.write(ENTER);
    await tick();
    screen.stdin.write("sk-gw");
    await tick();
    screen.stdin.write(ENTER);
    await until(
      () => calls.some((call) => call.method === "models.endpoints.create"),
      "建端点那一笔落地",
    );

    // 端点建完不停：这一家还没有模型，接着问那一条
    await until(
      () => (screen.stdout.lastFrame() ?? "").includes(t("wiz.models.createTitle")),
      "接着问那一条模型",
    );
    await tick();
    screen.stdin.write("我的模型");
    await tick();
    screen.stdin.write(ENTER);
    await tick();
    expect(screen.stdout.lastFrame() ?? "").toContain(t("wiz.models.familyTitle"));

    screen.stdin.write("openai-chat");
    await tick();
    screen.stdin.write(ENTER);
    await until(
      () => calls.some((call) => call.method === "models.text.create"),
      "建模型那一笔落地",
    );

    // 那一笔就是那家的第一台：标成首要模型，回到清单选它那一下才落得下默认项
    expect(calls.find((call) => call.method === "models.text.create")?.params).toMatchObject({
      model: { id: "model", endpointId: "endpoint", primary: true },
    });

    // 回到上手那一屏：那一家有模型了，选它 → 它带着钥匙 → 直接把默认项落下并关屏
    await until(
      () => (screen.stdout.lastFrame() ?? "").includes(t("wiz.onboard.title")),
      "回到上手那一屏",
    );
    // 新那一屏的键是在 passive effect 里订上的（排在画帧之后）：敲键前先让一拍
    await tick();
    screen.stdin.write(ENTER);
    await until(() => calls.some((call) => call.method === "settings.set"), "默认项那一笔落地");
    expect(calls.find((call) => call.method === "settings.set")?.params).toEqual({
      key: "defaultModel",
      value: "model",
    });
    // 走通的那一条路交回的是 onboarded（不是 cancelled）
    await expect(pending).resolves.toEqual({ kind: "onboarded", modelId: "model" });
  });

  it("有模型但这台端点没有密钥：同样是那一屏，填完密钥那一下就把这一趟收尾", async () => {
    const before = factoryConfig();
    // 宿主在第一次写密钥时顺手把这一家的首要模型落成默认项（`config/endpoints.ts` 的
    // `firstKeyDefaultModel`）—— 这四家出厂的端点都没有密钥，于是空数据根首启落到的正是这一条路
    const after: AppConfig = { ...before, defaultModel: "deepseek-flash" };
    const { host, calls } = fakeHost({
      "config.get": () => ({
        config: calls.some((call) => call.method === "models.endpoints.update") ? after : before,
      }),
      "config.agents.list": () => [definition()],
      "config.mcp.list": () => ({ servers: [] }),
      "models.endpoints.update": () => ({ endpoints: after.endpoints }),
    });
    const { mount, screens } = harness();

    const pending = ensureBootCredential({ host, workspaceId: "ws-1", agentId: "default", mount });
    await until(() => screens.length === 1, "上手那一屏挂上来");
    await tick();

    const screen = screens[0]!;
    const list = screen.stdout.lastFrame() ?? "";
    expect(list).toContain(t("wiz.onboard.title"));
    expect(list).not.toContain("无法启动会话");
    // 两家都没有密钥：每一行都说出来，否则「先选哪一家」这一步没有依据
    expect(list).toContain("OpenAI");
    expect(list).toContain("DeepSeek");
    expect(list).toContain(t("wiz.endpoint.noKey"));

    // 选第二家（DeepSeek）→ 密钥那一屏 → 填上钥匙 → 保存后直接收尾
    screen.stdin.write(DOWN);
    await tick();
    screen.stdin.write(ENTER);
    await tick();
    expect(screen.stdout.lastFrame() ?? "").toContain(
      t("wiz.onboard.keyTitle", { name: "DeepSeek" }),
    );

    screen.stdin.write("sk-live");
    await tick();
    screen.stdin.write(ENTER);
    await until(
      () => calls.some((call) => call.method === "models.endpoints.update"),
      "写密钥那一次落地",
    );

    // 写的是那一家的密钥（默认模型由宿主顺手落下，客户端不写第二遍）
    expect(calls.find((call) => call.method === "models.endpoints.update")).toEqual({
      method: "models.endpoints.update",
      params: { id: "deepseek", change: { apiKey: "sk-live" } },
    });
    // 默认模型由宿主顺手落，这一侧不写第二遍：偏好那一半一笔 `settings.set` 都没发
    expect(calls.some((call) => call.method === "settings.set")).toBe(false);
    // 配完回来：这一台新会话跑向导里选中的那一台
    await expect(pending).resolves.toEqual({ kind: "onboarded", modelId: "deepseek-flash" });
  });

  it("宿主拒了读配置：真失败原样抛出去，向导一次都不摆", async () => {
    const { host } = fakeHost({
      "config.get": () => {
        throw new Error("宿主：config.get 这一条被拒了");
      },
      "config.agents.list": () => [definition()],
    });
    const { mount, screens } = harness();

    await expect(
      ensureBootCredential({ host, workspaceId: "ws-1", agentId: "default", mount }),
    ).rejects.toThrow("宿主：config.get 这一条被拒了");
    expect(screens).toHaveLength(0);
  });

  it("宿主没装 mcp 那一颗：不去问 `config.mcp.list`（那一问会拿到 procedure-missing）", async () => {
    const config = factoryConfig();
    const { host, calls } = fakeHost(
      {
        "config.get": () => ({ config }),
        "config.agents.list": () => [definition()],
      },
      ["handoff", "guard"],
    );
    const { mount, screens } = harness();

    const pending = ensureBootCredential({ host, workspaceId: "ws-1", agentId: "default", mount });
    await until(() => screens.length === 1, "上手那一屏挂上来");
    expect(calls.map((call) => call.method)).not.toContain("config.mcp.list");

    screens[0]!.stdin.write(ESC);
    await expect(pending).resolves.toEqual({ kind: "cancelled" });
  });

  it("配好了就不摆屏：清单与偏好各读一次、助手清单一次就往下走", async () => {
    const config: AppConfig = {
      ...factoryConfig(),
      endpoints: [
        { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", apiKey: "" },
        {
          id: "deepseek",
          name: "DeepSeek",
          baseUrl: "https://api.deepseek.com/v1",
          apiKey: "sk-x",
        },
      ],
      defaultModel: "deepseek-flash",
    };
    const { host, calls } = fakeHost(
      {
        "config.get": () => ({ config: documentOf(config) }),
        "config.agents.list": () => [definition()],
      },
      ["handoff", "guard", "mcp", "upgrades"],
      settingRows({ defaultModel: "deepseek-flash" }),
    );
    const { mount, screens } = harness();

    await expect(
      ensureBootCredential({ host, workspaceId: "ws-1", agentId: "default", mount }),
    ).resolves.toEqual({ kind: "ready" });
    expect(screens).toHaveLength(0);
    // 清单与偏好那两半各问一条（并发），加上那一份助手清单：三条，不多不少
    expect(calls.map((call) => call.method).sort()).toEqual([
      "config.agents.list",
      "models.endpoints.list",
      "models.image.list",
      "models.text.list",
      "settings.get",
    ]);
  });
});
