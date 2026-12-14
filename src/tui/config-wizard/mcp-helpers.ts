import type { McpEditableScope, McpServerDefinition } from "../../config.js";
import { maskSecret } from "../../config-editor.js";
import { t } from "../../i18n/index.js";

export function scopeLabel(scope: McpEditableScope): string {
  return scope === "user" ? t("scope.user") : t("scope.workspace");
}

export function otherScope(scope: McpEditableScope): McpEditableScope {
  return scope === "user" ? "workspace" : "user";
}

export function mcpOauthSecretHint(server: McpServerDefinition): string {
  // `oauth` 在线上那一份里是「原样带着、不解释」的一格（`McpServer.oauth` 是
  // `Readonly<Record<string, unknown>>`）：密钥那一格是字符串时才印掩码，其余形状一律当没配 ——
  // 把一个非字符串的格子印成掩码（`maskSecret` 只认得字符串）反而看不出文件坏了
  const secret = server.oauth?.["clientSecret"];
  return typeof secret === "string" && secret !== ""
    ? t("wiz.mcp.oauthSecret", { masked: maskSecret(secret) })
    : t("wiz.mcp.oauthSecretUnset");
}

export function mcpEntryHint(server: McpServerDefinition): string {
  const parts: string[] = [server.disabled === true ? t("wiz.mcp.disabled") : t("wiz.mcp.enabled")];
  const remote = server.transport === "http" || server.transport === "sse";
  const target = remote
    ? (server.url ?? t("common.noUrl"))
    : (server.command ?? t("common.noCommand"));
  const extra = !remote && server.args?.length ? ` ${server.args.join(" ")}` : "";
  // 传输方式在线上那一份里可缺（推不出来就是没有这一格，这条连不上）：那时写「未设置」，
  // 不默认成 stdio —— 那是在界面上替它声明了一种连法
  parts.push(`${server.transport ?? t("common.unsetPlain")} · ${target}${extra}`);
  if (server.description) parts.push(server.description);
  return parts.join(" · ");
}
