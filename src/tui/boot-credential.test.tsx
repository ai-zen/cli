import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AgentDefinition, AppConfig } from "../config.js";
import { DEFAULT_LOCALE, setLocale, t } from "../i18n/index.js";
import type { HostHandles } from "../server-client/index.js";
import { ensureBootCredential, missingCredential } from "./boot-credential.js";
import { appliedRows, settingRows } from "../test-support/settings.js";
import { until } from "../test-support/clock.js";
import { render, waitUntilRenderFlush } from "../test-support/ink.js";
import type { Rendered } from "../test-support/ink.js";

beforeEach(() => setLocale("zh"));
afterEach(() => setLocale(DEFAULT_LOCALE));

const DOWN = "\u001B[B";
const ENTER = "\r";
const ESC = "\u001B";

function harness() {
  const screens: Rendered[] = [];
  const mount = (node: ReactElement): Promise<unknown> => {
    const view = render(node);
    const exited = view.waitUntilExit();
    screens.push(view);
    return exited;
  };
  return { mount, screens };
}

interface RecordedCall {
  readonly method: string;
  readonly params: unknown;
}

function docOf(
  routes: Record<string, (params: Record<string, unknown>) => unknown>,
): Record<string, unknown> | undefined {
  return (routes["config.get"]?.({}) as { config?: Record<string, unknown> } | undefined)?.config;
}

function fakeHost(
  handlers: Record<string, (params: Record<string, unknown>) => unknown>,
  modules: readonly string[] = ["handoff", "guard", "mcp", "upgrades"],
  rows = settingRows(),
) {
  const calls: RecordedCall[] = [];
  const routes: Record<string, (params: Record<string, unknown>) => unknown> = {
    "models.endpoints.list": () => ({ endpoints: (docOf(routes) ?? {}).endpoints ?? [] }),
    "models.text_models.list": () => ({ text_models: (docOf(routes) ?? {}).models ?? [] }),
    "models.image_models.list": () => ({ image_models: (docOf(routes) ?? {}).image_models ?? [] }),
    "settings.get": () => ({ settings: rows }),
    "settings.set": (params) => {
      const key = String(params["key"]);
      const settings = appliedRows(rows, key, params["value"]);
      return { setting: settings.find((row) => row.key === key)! };
    },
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
    host: { client: make([]) as HostHandles["client"], modules } as unknown as HostHandles,
    calls,
  };
}

const definition = (): AgentDefinition => ({ id: "default", name: "默认助手定义" });

const factoryConfig = (): AppConfig => ({
  endpoints: [
    { id: "openai", name: "OpenAI", base_url: "https://api.openai.com/v1", api_key: "" },
    { id: "deepseek", name: "DeepSeek", base_url: "https://api.deepseek.com/v1", api_key: "" },
  ],
  models: [
    { id: "gpt-6.1-sol", name: "GPT-6.1 Sol", endpoint_id: "openai", primary: true },
    { id: "deepseek-flash", name: "DeepSeek Flash", endpoint_id: "deepseek", primary: true },
  ],
  image_models: [],
  default_agent: "default",
  ...DEFAULTS(),
});

function DEFAULTS() {
  return {
    language: "en",
    auto_title: true,
    max_tool_output: 32768,
    aborted_strategy: "keep",
    default_model: null,
    default_image_model: null,
    default_migration_model: null,
    naming_model: null,
    view_mode: "detailed",
    bell_on_idle: true,
  } as const;
}

const DOC = (overrides: Record<string, unknown> = {}) => ({
  endpoints: [],
  models: [],
  image_models: [],
  ...overrides,
});

const documentOf = (config: AppConfig) =>
  DOC({ endpoints: config.endpoints, models: config.models, image_models: config.image_models });

describe("missingCredential：什么时候算「还没配好」", () => {
  it("配置里一台模型都没有：没配好", () => {
    const config: AppConfig = { ...DOC(), ...DEFAULTS(), default_agent: "default" };
    expect(missingCredential(config, undefined)).toBe("no-model");
  });

  it("有模型而没有一台被选中：没配好（出厂清单就是这个状态）", () => {
    expect(missingCredential(factoryConfig(), undefined)).toBe("no-model-chosen");
    expect(missingCredential(factoryConfig(), "deepseek-flash")).toBe("no-key");
  });

  it("选中的那一台的端点没有密钥：没配好", () => {
    const config = factoryConfig();
    expect(missingCredential({ ...config, default_model: "gpt-6.1-sol" }, undefined)).toBe(
      "no-key",
    );
    expect(missingCredential({ ...config, default_model: "" }, undefined)).toBe("no-model-chosen");
  });

  it("配好了：不缺（助手绑的那台盖过全局默认）", () => {
    const config: AppConfig = {
      ...factoryConfig(),
      endpoints: [
        { id: "openai", name: "OpenAI", base_url: "https://api.openai.com/v1", api_key: "sk-x" },
        { id: "deepseek", name: "DeepSeek", base_url: "https://api.deepseek.com/v1", api_key: "" },
      ],
      default_model: "deepseek-flash",
    };
    expect(missingCredential(config, "gpt-6.1-sol")).toBeNull();
  });

  it("指不到模型：不算「没配好」（那是宿主建会话时说的真失败）", () => {
    const config: AppConfig = { ...factoryConfig(), default_model: "没有这一条" };
    expect(missingCredential(config, undefined)).toBeNull();
    const orphan: AppConfig = {
      ...factoryConfig(),
      models: [{ id: "ghost", endpoint_id: "不在", primary: true }],
      default_model: "ghost",
    };
    expect(missingCredential(orphan, undefined)).toBeNull();
  });
});

describe("ensureBootCredential：开会话之前那一趟", () => {
  it("一台模型都没有：摆的是配置向导的上手那一屏（不是一句 bootError 红字）", async () => {
    const config = DOC();
    const { host } = fakeHost({
      "config.get": () => ({ config }),
      "agents.list": () => ({ agents: [definition()] }),
      "mcp.servers.list": () => ({ servers: [] }),
    });
    const { mount, screens } = harness();

    const pending = ensureBootCredential({
      host,
      workspace_id: "ws-1",
      agent_id: "default",
      mount,
    });
    await until(() => screens.length === 1, "上手那一屏挂上来");
    await waitUntilRenderFlush();

    const frame = screens[0]!.stdout.lastFrame() ?? "";
    expect(frame).toContain(t("wiz.onboard.title"));
    expect(frame).not.toContain("无法启动会话");
    expect(frame).toContain(t("wiz.endpoints.newItem"));
    expect(frame).not.toContain(t("wiz.listEmpty"));

    screens[0]!.stdin.write(ESC);
    await expect(pending).resolves.toEqual({ kind: "cancelled" });
  });

  it("一台模型都没有：从那一行进场能走通 —— 建端点 → 建那一条模型 → 回清单选它 → onboarded", async () => {
    let doc: Record<string, unknown> = DOC();
    const { host, calls } = fakeHost({
      "config.get": () => ({ config: doc }),
      "agents.list": () => ({ agents: [definition()] }),
      "mcp.servers.list": () => ({ servers: [] }),
      "models.endpoints.create": (params) => {
        doc = {
          ...doc,
          endpoints: [...(doc.endpoints as unknown[]), params["endpoint"]],
        };
        return { endpoint: params["endpoint"] };
      },
      "models.text_models.create": (params) => {
        doc = { ...doc, models: [...(doc.models as unknown[]), params["textModel"]] };
        return { textModel: params["textModel"] };
      },
    });
    const { mount, screens } = harness();

    const pending = ensureBootCredential({
      host,
      workspace_id: "ws-1",
      agent_id: "default",
      mount,
    });
    await until(() => screens.length === 1, "上手那一屏挂上来");
    await waitUntilRenderFlush();
    const screen = screens[0]!;

    screen.stdin.write(ENTER);
    await waitUntilRenderFlush();
    expect(screen.stdout.lastFrame() ?? "").toContain(t("wiz.newEndpoint.nameTitle"));

    screen.stdin.write("网关");
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await waitUntilRenderFlush();
    expect(screen.stdout.lastFrame() ?? "").toContain(t("wiz.newEndpoint.baseUrlTitle"));

    screen.stdin.write("https://gw.example.com/v1");
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await waitUntilRenderFlush();
    screen.stdin.write("sk-gw");
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await until(
      () => calls.some((call) => call.method === "models.endpoints.create"),
      "建端点那一笔落地",
    );

    await until(
      () => (screen.stdout.lastFrame() ?? "").includes(t("wiz.models.createTitle")),
      "接着问那一条模型",
    );
    await waitUntilRenderFlush();
    screen.stdin.write("我的模型");
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await waitUntilRenderFlush();
    expect(screen.stdout.lastFrame() ?? "").toContain(t("wiz.models.familyTitle"));

    screen.stdin.write("openai-chat");
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await until(
      () => calls.some((call) => call.method === "models.text_models.create"),
      "建模型那一笔落地",
    );

    expect(calls.find((call) => call.method === "models.text_models.create")?.params).toMatchObject(
      {
        textModel: { id: "model", endpoint_id: "endpoint", primary: true },
      },
    );

    await until(
      () => (screen.stdout.lastFrame() ?? "").includes(t("wiz.onboard.title")),
      "回到上手那一屏",
    );
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await until(() => calls.some((call) => call.method === "settings.set"), "默认项那一笔落地");
    expect(calls.find((call) => call.method === "settings.set")?.params).toEqual({
      key: "default_model",
      value: "model",
    });
    await expect(pending).resolves.toEqual({ kind: "onboarded", model_id: "model" });
  });

  it("有模型但这台端点没有密钥：同样是那一屏，填完密钥那一下就把这一趟收尾", async () => {
    const before = factoryConfig();
    const after: AppConfig = { ...before, default_model: "deepseek-flash" };
    const { host, calls } = fakeHost({
      "config.get": () => ({
        config: calls.some((call) => call.method === "models.endpoints.update") ? after : before,
      }),
      "agents.list": () => ({ agents: [definition()] }),
      "mcp.servers.list": () => ({ servers: [] }),
      "models.endpoints.update": () => ({
        endpoint: after.endpoints.find((endpoint) => endpoint.id === "deepseek"),
      }),
    });
    const { mount, screens } = harness();

    const pending = ensureBootCredential({
      host,
      workspace_id: "ws-1",
      agent_id: "default",
      mount,
    });
    await until(() => screens.length === 1, "上手那一屏挂上来");
    await waitUntilRenderFlush();

    const screen = screens[0]!;
    const list = screen.stdout.lastFrame() ?? "";
    expect(list).toContain(t("wiz.onboard.title"));
    expect(list).not.toContain("无法启动会话");
    expect(list).toContain("OpenAI");
    expect(list).toContain("DeepSeek");
    expect(list).toContain(t("wiz.endpoint.noKey"));

    screen.stdin.write(DOWN);
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await waitUntilRenderFlush();
    expect(screen.stdout.lastFrame() ?? "").toContain(
      t("wiz.onboard.keyTitle", { name: "DeepSeek" }),
    );

    screen.stdin.write("sk-live");
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await until(
      () => calls.some((call) => call.method === "models.endpoints.update"),
      "写密钥那一次落地",
    );

    expect(calls.find((call) => call.method === "models.endpoints.update")).toEqual({
      method: "models.endpoints.update",
      params: { endpoint_id: "deepseek", change: { api_key: "sk-live" } },
    });
    expect(calls.some((call) => call.method === "settings.set")).toBe(false);
    await expect(pending).resolves.toEqual({ kind: "onboarded", model_id: "deepseek-flash" });
  });

  it("宿主拒了读配置：真失败原样抛出去，向导一次都不摆", async () => {
    const { host } = fakeHost({
      "config.get": () => {
        throw new Error("宿主：config.get 这一条被拒了");
      },
      "agents.list": () => ({ agents: [definition()] }),
    });
    const { mount, screens } = harness();

    await expect(
      ensureBootCredential({ host, workspace_id: "ws-1", agent_id: "default", mount }),
    ).rejects.toThrow("宿主：config.get 这一条被拒了");
    expect(screens).toHaveLength(0);
  });

  it("宿主没装 mcp 那一颗：不去问 `mcp.servers.list`（那一问会拿到 procedure-missing）", async () => {
    const config = factoryConfig();
    const { host, calls } = fakeHost(
      {
        "config.get": () => ({ config }),
        "agents.list": () => ({ agents: [definition()] }),
      },
      ["handoff", "guard"],
    );
    const { mount, screens } = harness();

    const pending = ensureBootCredential({
      host,
      workspace_id: "ws-1",
      agent_id: "default",
      mount,
    });
    await until(() => screens.length === 1, "上手那一屏挂上来");
    expect(calls.map((call) => call.method)).not.toContain("mcp.servers.list");

    screens[0]!.stdin.write(ESC);
    await expect(pending).resolves.toEqual({ kind: "cancelled" });
  });

  it("配好了就不摆屏：清单与偏好各读一次、助手清单一次就往下走", async () => {
    const config: AppConfig = {
      ...factoryConfig(),
      endpoints: [
        { id: "openai", name: "OpenAI", base_url: "https://api.openai.com/v1", api_key: "" },
        {
          id: "deepseek",
          name: "DeepSeek",
          base_url: "https://api.deepseek.com/v1",
          api_key: "sk-x",
        },
      ],
      default_model: "deepseek-flash",
    };
    const { host, calls } = fakeHost(
      {
        "config.get": () => ({ config: documentOf(config) }),
        "agents.list": () => ({ agents: [definition()] }),
      },
      ["handoff", "guard", "mcp", "upgrades"],
      settingRows({ default_model: "deepseek-flash" }),
    );
    const { mount, screens } = harness();

    await expect(
      ensureBootCredential({ host, workspace_id: "ws-1", agent_id: "default", mount }),
    ).resolves.toEqual({ kind: "ready" });
    expect(screens).toHaveLength(0);
    expect(calls.map((call) => call.method).sort()).toEqual([
      "agents.list",
      "models.endpoints.list",
      "models.image_models.list",
      "models.text_models.list",
      "settings.get",
    ]);
  });
});
