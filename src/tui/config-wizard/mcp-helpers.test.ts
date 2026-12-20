import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { McpServerDefinition } from "../../config.js";
import { DEFAULT_LOCALE, setLocale } from "../../i18n/index.js";
import { mcpEntryHint, mcpOauthSecretHint, scopeLabel, otherScope } from "./mcp-helpers.js";

beforeEach(() => setLocale("zh"));

afterEach(() => setLocale(DEFAULT_LOCALE));

const PLAINTEXT = "placeholder-oauth-secret-for-tests-only-9f3a";

function remoteServer(): McpServerDefinition {
  return {
    id: "remote",
    transport: "http",
    description: "远程",
    url: "https://api.example/mcp",
    headers: { Authorization: "Bearer t" },
    oauth: {
      authorizationUrl: "https://auth.example/a",
      tokenUrl: "https://auth.example/t",
      clientId: "client-1",
      scope: "mcp",
      clientSecret: PLAINTEXT,
    },
  };
}

describe("mcpOauthSecretHint", () => {
  it("配了密钥就印掩码，明文一个字符都不整串上屏", () => {
    const hint = mcpOauthSecretHint(remoteServer());
    expect(hint).toContain("pla…9f3a");
    expect(hint).not.toContain(PLAINTEXT);
  });

  it("没配就说没配", () => {
    const server = remoteServer();
    const { clientSecret: _drop, ...oauth } = server.oauth!;
    expect(mcpOauthSecretHint({ ...server, oauth })).toContain("未配置");
  });
});

describe("mcpEntryHint", () => {
  it("启用状态 · 传输方式与目标 · 描述（三段事实都在这一行里）", () => {
    expect(mcpEntryHint(remoteServer())).toBe("已启用 · http · https://api.example/mcp · 远程");
  });

  it("stdio 的条目带参数、停用的说停用", () => {
    const server: McpServerDefinition = {
      id: "pty",
      transport: "stdio",
      command: "npx",
      args: ["-y", "socket-pty"],
      disabled: true,
    };
    expect(mcpEntryHint(server)).toBe("已停用 · stdio · npx -y socket-pty");
  });
});

describe("作用域的显示名", () => {
  it("两个作用域各有一个名字，切换项指向另一个", () => {
    expect(scopeLabel("user")).toBe("用户");
    expect(scopeLabel("workspace")).toBe("工作区");
    expect(otherScope("user")).toBe("workspace");
    expect(otherScope("workspace")).toBe("user");
  });
});
