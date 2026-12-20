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
  parts.push(`${server.transport ?? t("common.unsetPlain")} · ${target}${extra}`);
  if (server.description) parts.push(server.description);
  return parts.join(" · ");
}
