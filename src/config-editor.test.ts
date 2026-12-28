import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentNS, Message } from "@ai-zen/agents-core";
import type {
  AgentDefinition,
  ConfigDocument,
  EndpointDefinition,
  ModelDefinition,
} from "./config.js";
import {
  agentPromptText,
  apiKeyGuide,
  endpointKeyState,
  findEndpoint,
  findModel,
  formatAgentPermission,
  formatArgs,
  formatPermission,
  kvEntries,
  kvSummary,
  maskSecret,
  modelsUsingEndpoint,
  parseArgs,
  parseKvInput,
  parsePermission,
  patchPermission,
  resolveCredential,
  summarizeEndpoints,
  summarizePermissions,
  uniqueAgentId,
  uniqueEndpointId,
  uniqueImageModelId,
  uniqueModelId,
  withAgentPrompt,
} from "./config-editor.js";
import { DEFAULT_LOCALE, setLocale } from "./i18n/index.js";

beforeEach(() => setLocale("zh"));
afterEach(() => setLocale(DEFAULT_LOCALE));

const endpointOf = (over: Partial<EndpointDefinition> = {}): EndpointDefinition => ({
  id: "deepseek",
  name: "DeepSeek",
  base_url: "https://api.deepseek.com",
  api_key: "sk-live-9f3a",
  description: undefined,
  ...over,
});

const modelOf = (over: Partial<ModelDefinition> = {}): ModelDefinition => ({
  id: "deepseek-flash",
  name: "DeepSeek Flash",
  endpoint_id: "deepseek",
  family: "deepseek-chat",
  default_params: {},
  ...over,
});

const configOf = (over: Partial<ConfigDocument> = {}): ConfigDocument => ({
  endpoints: [],
  models: [],
  image_models: [],
  ...over,
});

const permissionsOf = (): NonNullable<AgentDefinition["permissions"]> => ({
  tools: { allow: ["*"] },
});

describe("config-editor / 查询", () => {
  it("findModel / findEndpoint 命中与未命中", () => {
    const config = configOf({ models: [modelOf()], endpoints: [endpointOf()] });
    expect(findModel(config, "deepseek-flash")?.id).toBe("deepseek-flash");
    expect(findModel(config, "nope")).toBeUndefined();
    expect(findModel(config, undefined)).toBeUndefined();
    expect(findEndpoint(config, "deepseek")?.name).toBe("DeepSeek");
    expect(findEndpoint(config, "nope")).toBeUndefined();
  });

  it("modelsUsingEndpoint 列出引用该端点的模型", () => {
    const config = configOf({
      models: [
        modelOf({ id: "a", endpoint_id: "deepseek" }),
        modelOf({ id: "b", endpoint_id: "other" }),
        modelOf({ id: "c", endpoint_id: "deepseek" }),
      ],
    });
    expect(modelsUsingEndpoint(config, "deepseek").map((model) => model.id)).toEqual(["a", "c"]);
  });

  it("resolveCredential 汇总模型 → 端点凭据（密钥明文在配置里，屏上只给掩码）", () => {
    const config = configOf({ models: [modelOf()], endpoints: [endpointOf()] });
    expect(resolveCredential(config, "deepseek-flash")).toEqual({
      model_id: "deepseek-flash",
      model_name: "DeepSeek Flash",
      endpoint_id: "deepseek",
      endpointName: "DeepSeek",
      base_url: "https://api.deepseek.com",
      api_key_masked: "sk-…9f3a",
      configured: true,
    });
    const noKey = configOf({
      models: [modelOf()],
      endpoints: [endpointOf({ api_key: "" })],
    });
    expect(resolveCredential(noKey, "deepseek-flash")?.configured).toBe(false);
    expect(resolveCredential(noKey, "deepseek-flash")?.api_key_masked).toBe("");
  });

  it("resolveCredential 在模型 / 端点缺失时返回 undefined", () => {
    expect(resolveCredential(configOf(), "deepseek-flash")).toBeUndefined();
    const orphan = configOf({ models: [modelOf({ endpoint_id: "gone" })] });
    expect(resolveCredential(orphan, "deepseek-flash")).toBeUndefined();
  });

  it("summarizeEndpoints 用 ✓ / ✗ 标注密钥状态", () => {
    expect(summarizeEndpoints(configOf())).toBe("无端点");
    const config = configOf({
      endpoints: [
        endpointOf({ id: "a", name: "OpenAI", api_key: "" }),
        endpointOf({ id: "b", name: "DeepSeek", api_key: "sk-x" }),
      ],
    });
    expect(summarizeEndpoints(config)).toBe("OpenAI ✗ · DeepSeek ✓");
  });

  it("maskSecret 只留头三尾四；太短的串连头尾都不留", () => {
    expect(maskSecret("sk-live-9f3a")).toBe("sk-…9f3a");
    expect(maskSecret("abc")).toBe("…");
    expect(maskSecret("12345678")).toBe("…");
    expect(maskSecret("")).toBe("");
  });

  it("endpointKeyState 只说得出「端点还在不在、密钥填没填」", () => {
    const config = configOf({ endpoints: [endpointOf()] });
    expect(endpointKeyState(config, modelOf())).toEqual({ endpointName: "DeepSeek", ready: true });
    expect(
      endpointKeyState(configOf({ endpoints: [endpointOf({ api_key: "" })] }), modelOf()),
    ).toEqual({ endpointName: "DeepSeek", ready: false });
    expect(endpointKeyState(configOf(), modelOf())).toEqual({ endpointName: null, ready: false });
  });

  it("apiKeyGuide 按 base_url 识别厂商", () => {
    expect(apiKeyGuide("https://api.deepseek.com").vendor).toBe("DeepSeek");
    expect(apiKeyGuide("https://open.bigmodel.cn/api").url).toContain("bigmodel.cn");
    expect(apiKeyGuide("https://example.com").vendor).toBe("OpenAI 兼容端点");
    expect(apiKeyGuide(undefined).url).toBeUndefined();
  });
});

describe("config-editor / 派生 id（id 由客户端定，宿主只落盘）", () => {
  it("uniqueEndpointId / uniqueModelId / uniqueImageModelId 派生合法 id 并避让冲突", () => {
    const config = configOf({
      endpoints: [endpointOf({ id: "my-gateway" })],
      models: [modelOf({ id: "glm-5" })],
      image_models: [
        {
          id: "image-1",
          name: "Image 1",
          endpoint_id: "deepseek",
          model_name: "img",
        },
      ],
    });
    expect(uniqueEndpointId(config, "My Gateway")).toBe("my-gateway-2");
    expect(uniqueEndpointId(config, "Other!")).toBe("other");
    expect(uniqueEndpointId(config, "")).toBe("endpoint");
    expect(uniqueModelId(config, "GLM 5")).toBe("glm-5-2");
    expect(uniqueImageModelId(config, "Image 1")).toBe("image-1-2");
    expect(uniqueImageModelId(config, "New")).toBe("new");
  });

  it("uniqueAgentId 避让既有 id", () => {
    expect(uniqueAgentId(["default"], "default")).toBe("default-2");
    expect(uniqueAgentId([], "Code Reviewer")).toBe("code-reviewer");
  });
});

describe("parseArgs / formatArgs", () => {
  it("按空白切分，支持引号包裹与转义空格", () => {
    expect(parseArgs("-y chrome-devtools-mcp@latest")).toEqual([
      "-y",
      "chrome-devtools-mcp@latest",
    ]);
    expect(parseArgs(`--path "/tmp/my dir"`)).toEqual(["--path", "/tmp/my dir"]);
    expect(parseArgs("--path /tmp/my\\ dir")).toEqual(["--path", "/tmp/my dir"]);
    expect(parseArgs("  ")).toEqual([]);
  });

  it("formatArgs 与 parseArgs 互逆（含空白的参数加引号）", () => {
    const argv = ["-y", "server", "--root", "/tmp/my dir"];
    expect(formatArgs(argv)).toBe(`-y server --root "/tmp/my dir"`);
    expect(parseArgs(formatArgs(argv))).toEqual(argv);
    expect(formatArgs(undefined)).toBe("");
  });
});

describe("parseKvInput / kvEntries / kvSummary", () => {
  it("以首个 = 分割，KEY 去空白，VALUE 原样（含首尾空格）", () => {
    expect(parseKvInput("TOKEN=a=b")).toEqual({ key: "TOKEN", value: "a=b" });
    expect(parseKvInput("TOKEN = a=b")).toEqual({ key: "TOKEN", value: " a=b" });
    expect(parseKvInput("NOEQUALS")).toBeNull();
    expect(parseKvInput("  = 1")).toBeNull();
  });

  it("kvEntries 保持插入顺序，kvSummary 展示项数与键名", () => {
    expect(kvEntries({ PATH: "/bin", HOME: "/root" })).toEqual([
      { key: "PATH", value: "/bin" },
      { key: "HOME", value: "/root" },
    ]);
    expect(kvEntries(undefined)).toEqual([]);
    expect(kvSummary({ PATH: "/bin", HOME: "/root" })).toBe("2 项（PATH, HOME）");
    expect(kvSummary({})).toBe("（空）");
  });
});

describe("权限策略的文本往返", () => {
  it("parsePermission / formatPermission 往返", () => {
    expect(parsePermission("allow: a, b")).toEqual({ allow: ["a", "b"] });
    expect(parsePermission("DENY : *")).toEqual({ deny: ["*"] });
    expect(parsePermission("")).toBeNull();
    expect(formatPermission({ allow: ["a", "b"] })).toBe("allow: a, b");
    expect(formatPermission({ deny: ["*"] })).toBe("deny: *");
    expect(formatPermission(undefined)).toBe("");
  });

  it("非法输入返回可直接上屏的错误文本", () => {
    expect(typeof parsePermission("whatever")).toBe("string");
    expect(typeof parsePermission("allow:")).toBe("string");
  });

  it("formatAgentPermission 读某一维", () => {
    expect(formatAgentPermission(permissionsOf(), "tools")).toBe("allow: *");
    expect(formatAgentPermission(permissionsOf(), "skills")).toBe("");
    expect(formatAgentPermission(null, "tools")).toBe("");
  });

  it("summarizePermissions 概览已配置的维度", () => {
    expect(summarizePermissions(permissionsOf())).toBe("1 维（tools）");
    expect(summarizePermissions(null)).toBe("全部不允许（未设置）");
  });

  it("patchPermission 可写可删，且不改动入参", () => {
    const before = permissionsOf();
    const added = patchPermission(before, "mcps", { deny: ["*"] });
    expect(added.mcps).toEqual({ deny: ["*"] });
    expect(before.mcps).toBeUndefined();

    const removed = patchPermission(added, "tools", null);
    expect(removed.tools).toBeUndefined();
    expect(added.tools).toEqual({ allow: ["*"] });
  });
});

describe("助手提示词与函数定义", () => {
  it("agentPromptText 只认首条 system 的纯文本，读不到就当空", () => {
    expect(agentPromptText([Message.System("你是助手"), Message.User("开始")])).toBe("你是助手");
    expect(agentPromptText(null)).toBe("");
    const sectioned = new Message({
      role: AgentNS.Role.System,
      content: [{ type: "text", text: "分段" }],
    });
    expect(agentPromptText([sectioned])).toBe("");
    expect(agentPromptText([Message.User("没有 system")])).toBe("");
  });

  it("withAgentPrompt 换掉首条 system 的内容，其余消息与其 id 原样带上", () => {
    const system = Message.System("旧提示词");
    const user = Message.User("开始吧");
    const next = withAgentPrompt([system, user], "新提示词");

    expect(next).toHaveLength(2);
    expect(next[0]!.id).toBe(system.id);
    expect(next[0]!.role).toBe("system");
    expect(next[0]!.content).toBe("新提示词");
    expect(next[1]).toBe(user);
  });

  it("withAgentPrompt 在缺 system 时前插一条，且空串是合法写入", () => {
    const next = withAgentPrompt(null, "");
    expect(next).toHaveLength(1);
    expect(next[0]!.role).toBe("system");
    expect(next[0]!.content).toBe("");
  });
});
