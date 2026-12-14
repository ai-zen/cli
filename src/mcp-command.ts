import {
  MCP_SCOPE_OF,
  type McpEditableScope,
  type McpEntry,
  type McpServerDefinition,
} from "./config.js";

export function parseMcpScope(raw?: string): McpEditableScope | null {
  const value = raw?.trim().toLowerCase();
  if (!value) return null;
  if (value === "user" || value === "u") return "user";
  if (value === "workspace" || value === "w") return "workspace";
  if (value === "global") return "user";
  if (value === "project") return "workspace";
  return null;
}

export function mcpEntriesOf(
  servers: readonly McpEntry[],
  scope: McpEditableScope,
): McpServerDefinition[] {
  const wireScope = MCP_SCOPE_OF[scope];
  return servers.filter((entry) => entry.scope === wireScope).map((entry) => entry.server);
}

export function pickStartScope(servers: readonly McpEntry[]): McpEditableScope {
  return mcpEntriesOf(servers, "workspace").length > 0 ? "workspace" : "user";
}
