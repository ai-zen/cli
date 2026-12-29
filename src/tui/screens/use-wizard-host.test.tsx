import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, waitUntilRenderFlush } from "../../test-support/ink.js";
import { Text, useInput } from "ink";
import { DEFAULT_LOCALE, setLocale, t } from "../../i18n/index.js";
import type { HostHandles } from "../../server-client/index.js";

afterEach(() => setLocale(DEFAULT_LOCALE));

const { calls } = vi.hoisted(() => {
  const calls: {
    notify: [string, string?][];
    restarted: number;
    reloaded: number;
    methods: { method: string; params: unknown }[];
  } = { notify: [], restarted: 0, reloaded: 0, methods: [] };
  return { calls };
});

import { useWizardHost } from "./use-wizard-host.js";
import { until } from "../../test-support/clock.js";
import { settingRows } from "../../test-support/settings.js";

const fakeConfig = () => ({
  endpoints: [{ id: "e1", name: "E1", base_url: "https://example.test/v1", api_key: "sk-test" }],
  models: [
    {
      id: "gpt-6",
      name: "GPT 6",
      endpoint_id: "e1",
      family: "deepseek-chat",
      token_thresholds: { handoff: 1000, guard: 2000 },
    },
  ],
  image_models: [],
  default_agent: "default",
});

const fakePresets = () => ({});

const fakeDefinitions = () => [
  {
    id: "default",
    name: "Default",
    messages: [],
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  },
];

const fakeServers = () => [
  { scope: "user", server: { id: "pty", transport: "stdio", command: "npx" } },
];

let configImpl: () => Promise<unknown> = async () => ({ config: fakeConfig() });

let workspacesImpl: () => Promise<unknown> = async () => [{ id: "ws-1", cwd: "/work/demo" }];
let sessionsImpl: () => Promise<unknown> = async () => [];

const fakeClient = new Proxy(Object.create(null) as object, {
  get(_target, property: string) {
    return make(["", property]);
  },
}) as unknown as HostHandles["client"];

function make(path: string[]): unknown {
  return new Proxy(Object.create(null) as object, {
    get(_target, property: string) {
      if (property === "query" || property === "mutate") {
        const method = path.slice(1).join(".");
        return async (params: unknown = {}) => {
          calls.methods.push({ method, params });
          switch (method) {
            case "models.endpoints.list": {
              const doc = (await configImpl()) as { config?: Record<string, unknown> };
              return { endpoints: doc.config?.["endpoints"] ?? [] };
            }
            case "models.text_models.list": {
              const doc = (await configImpl()) as { config?: Record<string, unknown> };
              return { text_models: doc.config?.["models"] ?? [] };
            }
            case "models.image_models.list": {
              const doc = (await configImpl()) as { config?: Record<string, unknown> };
              return { image_models: doc.config?.["image_models"] ?? [] };
            }
            case "settings.get":
              return { settings: settingRows() };
            case "agents.list":
              return { agents: fakeDefinitions() };
            case "mcp.servers.list":
              return { servers: fakeServers() };
            case "workspace.list":
              return { workspaces: await workspacesImpl() };
            case "session.list":
              return { sessions: await sessionsImpl() };
            default:
              throw new Error(`用例没有准备 ${method}`);
          }
        };
      }
      return make([...path, property]);
    },
  });
}

const HOST_MODULES = ["handoff", "guard", "mcp", "upgrades"] as const;

function Probe({
  hasSession,
  modules = HOST_MODULES,
}: {
  hasSession: boolean;
  modules?: readonly string[];
}) {
  const w = useWizardHost({
    client: fakeClient,
    modules,
    model_id: "gpt-6",
    workspace_id: "ws-1",
    notify: (text, tone) => calls.notify.push([text, tone]),
    hasSession: () => hasSession,
    restart: () => {
      calls.restarted += 1;
    },
    reloadSession: () => {
      calls.reloaded += 1;
    },
  });
  useInput((char) => {
    if (char === "o") void w.openWizard({ kind: "menu" });
    if (char === "k") void w.openKeyEditor();
    if (char === "c") {
      w.closeWizard({ dirty: true, summary: ["模型名 → NewName", "思考档位 → high"] });
    }
    if (char === "n") {
      w.closeWizard({ dirty: false, summary: [] });
    }
  });
  return (
    <Text>
      {[
        `step=${w.wizardStep ? w.wizardStep.kind : "null"}`,
        `config=${w.wizardConfig ? "loaded" : "null"}`,
        `agents=${w.wizardAgents ? w.wizardAgents.agents.length : "null"}`,
        `servers=${w.wizardServers ? w.wizardServers.length : "null"}`,
        `counts=${w.wizardSessionsByAgent ? JSON.stringify(w.wizardSessionsByAgent) : "null"}`,
      ].join(" ")}
    </Text>
  );
}

async function probe(hasSession = true, modules: readonly string[] = HOST_MODULES) {
  const { stdin, lastFrame, unmount } = render(<Probe hasSession={hasSession} modules={modules} />);
  const frame = () => (lastFrame() ?? "").trim();
  const idle = "step=null config=null agents=null servers=null counts=null";
  await until(() => frame() === idle, "探针画出来");
  await waitUntilRenderFlush();
  const press = async (char: string) => {
    await waitUntilRenderFlush();
    stdin.write(char);
    await waitUntilRenderFlush();
  };
  return { press, frame, idle, unmount };
}

const MENU = "step=menu config=loaded agents=1 servers=1 counts={}";

describe("useWizardHost", () => {
  beforeEach(() => {
    setLocale("zh");
    calls.notify = [];
    calls.restarted = 0;
    calls.reloaded = 0;
    calls.methods = [];
    configImpl = async () => ({ config: fakeConfig() });
    workspacesImpl = async () => [{ id: "ws-1", cwd: "/work/demo" }];
    sessionsImpl = async () => [];
  });

  it("打开向导：先读齐三份快照再接管", async () => {
    const p = await probe();
    expect(p.frame()).toBe(p.idle);
    await p.press("o");
    await until(() => p.frame() === MENU, "向导接管（三份快照读齐）");
    expect(calls.methods.map((item) => item.method).sort()).toEqual([
      "agents.list",
      "mcp.servers.list",
      "models.endpoints.list",
      "models.image_models.list",
      "models.text_models.list",
      "session.list",
      "settings.get",
      "workspace.list",
    ]);
    p.unmount();
  });

  it("读 MCP 清单时带上这段会话的项目 id（`mcp.list` 只认它）", async () => {
    const p = await probe();
    await p.press("o");
    await until(() => p.frame() === MENU, "向导接管（三份快照读齐）");
    const list = calls.methods.find((item) => item.method === "mcp.servers.list");
    expect(list?.params).toEqual({ workspace_id: "ws-1" });
    p.unmount();
  });

  it("宿主没装 mcp 那一颗：不问 MCP 清单，其余快照照读（一条链不被那一颗拦在门外）", async () => {
    const p = await probe(true, ["handoff", "guard", "upgrades"]);
    await p.press("o");
    await until(
      () => p.frame() === "step=menu config=loaded agents=1 servers=0 counts={}",
      "向导照常接管，MCP 那一格是空",
    );
    expect(calls.methods.map((item) => item.method)).not.toContain("mcp.servers.list");
    p.unmount();
  });

  it("读配置失败时只报错，不进向导", async () => {
    configImpl = async () => {
      throw new Error("EACCES");
    };
    const p = await probe();
    await p.press("o");
    await until(() => calls.notify.length > 0, "读取失败的通知发出去了");
    expect(p.frame()).toBe(p.idle);
    expect(calls.notify).toEqual([[t("chat.configReadFailed", { error: "EACCES" }), "error"]]);
    p.unmount();
  });

  it("会话数统计失败：照样进向导，并把失败报出来", async () => {
    sessionsImpl = async () => {
      throw new Error("session.list 挂了");
    };
    const p = await probe();
    await p.press("o");
    await until(
      () => p.frame() === "step=menu config=loaded agents=1 servers=1 counts=null",
      "向导接管（会话数没统计到也照进）",
    );
    expect(calls.notify).toEqual([
      [t("chat.sessionCountFailed", { error: "session.list 挂了" }), "error"],
    ]);
    p.unmount();
  });

  it("`/key`：当前模型没绑端点时提示，不进向导", async () => {
    configImpl = async () => ({
      config: {
        ...fakeConfig(),
        models: [
          {
            id: "gpt-6",
            name: "GPT 6",
            endpoint_id: "missing",
            family: "deepseek-chat",
            token_thresholds: { handoff: 1, guard: 2 },
          },
        ],
        endpoints: [],
      },
      presets: fakePresets(),
    });
    const p = await probe();
    await p.press("k");
    await until(() => calls.notify.length > 0, "「没绑端点」的提示发出去了");
    expect(p.frame()).toBe(p.idle);
    expect(calls.notify[0]?.[1]).toBe("error");
    expect(calls.notify[0]?.[0]).toContain("没有可用端点");
    p.unmount();
  });

  it("打开向导时顺手数清每个助手挂着几段会话（删助手的代价要这个数）", async () => {
    sessionsImpl = async () => [
      { agent_id: "default" },
      { agent_id: "default" },
      { agent_id: "reviewer" },
    ];
    const p = await probe();
    await p.press("o");
    await until(
      () => p.frame().includes('counts={"default":2,"reviewer":1}'),
      "向导接管时那一份会话计数",
    );
    p.unmount();
  });

  it("数不出来就是 null（代价那一句到时候只说人话，不编数字）", async () => {
    workspacesImpl = async () => {
      throw new Error("EACCES");
    };
    const p = await probe();
    await p.press("o");
    await until(
      () => p.frame().includes("step=menu") && p.frame().includes("counts=null"),
      "向导照常接管",
    );
    p.unmount();
  });

  it("`/key`：有端点时直达该端点的密钥编辑步骤", async () => {
    const p = await probe();
    await p.press("k");
    await until(() => p.frame().includes("step=edit"), "直达密钥编辑步骤");
    expect(p.frame()).toContain("config=loaded");
    expect(calls.methods.map((item) => item.method).sort()).toEqual([
      "agents.list",
      "mcp.servers.list",
      "models.endpoints.list",
      "models.image_models.list",
      "models.text_models.list",
      "settings.get",
    ]);
    p.unmount();
  });

  it("关闭时把同一批摘要合成一条通知（只占一个队列槽位），且清空向导状态", async () => {
    const p = await probe();
    await p.press("o");
    await until(() => p.frame() === MENU, "向导接管（三份快照读齐）");
    await p.press("c");
    await until(() => calls.notify.length > 0, "变更摘要的通知发出去了");
    expect(p.frame()).toBe(p.idle);
    expect(calls.notify).toHaveLength(1);
    const [text] = calls.notify[0]!;
    expect(text).toContain("配置已更新");
    expect(text).toContain("模型名 → NewName");
    expect(text).toContain("思考档位 → high");
    const itemLines = text.split("\n").slice(1);
    expect(itemLines).toHaveLength(2);
    for (const line of itemLines) {
      expect(line.startsWith("  ")).toBe(true);
      expect(line.startsWith("   ")).toBe(false);
      expect(line).not.toContain("·");
    }
    p.unmount();
  });

  it("有改动且会话已建好 → 让会话重读自己的事实（不重启）", async () => {
    const p = await probe();
    await p.press("o");
    await until(() => p.frame() === MENU, "向导接管（三份快照读齐）");
    await p.press("c");
    await until(() => calls.reloaded === 1, "会话重读了自己的事实");
    expect(calls.restarted).toBe(0);
    p.unmount();
  });

  it("没有改动落下 → 只显示摘要，不重载也不重启", async () => {
    const p = await probe();
    await p.press("o");
    await until(() => p.frame() === MENU, "向导接管（三份快照读齐）");
    await p.press("n");
    await until(() => p.frame() === p.idle, "向导关掉了");
    expect(calls.notify).toHaveLength(0);
    expect(calls.reloaded).toBe(0);
    expect(calls.restarted).toBe(0);
    p.unmount();
  });

  it("会话还没建好就改了配置 → 重启", async () => {
    const p = await probe(false);
    await p.press("o");
    await until(() => p.frame() === MENU, "向导接管（三份快照读齐）");
    await p.press("c");
    await until(() => calls.restarted === 1, "重启了");
    expect(calls.reloaded).toBe(0);
    p.unmount();
  });
});
