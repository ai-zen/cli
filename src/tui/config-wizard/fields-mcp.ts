import type { McpEditableScope, McpServerDefinition } from "../../config.js";
import { formatArgs, kvSummary, parseArgs } from "../../config-editor.js";
import { t } from "../../i18n/index.js";
import type { DetailField } from "./detail.js";
import type { FieldContext } from "./fields-kit.js";
import { scopeLabel } from "./mcp-helpers.js";

export function buildMcpServerFields(
  ctx: FieldContext,
  scope: McpEditableScope,
  server: McpServerDefinition,
  siblingIds: readonly string[],
): DetailField[] {
  const scopeName = scopeLabel(scope);
  const save = (change: Partial<McpServerDefinition>, label: string) =>
    ctx.writers.saveMcp(
      scope,
      { ...server, ...change },
      t("wiz.mcpFieldUpdated", { id: server.id, label, scope: scopeName }),
    );
  const fields: DetailField[] = [
    {
      key: "id",
      label: t("field.name"),
      kind: "text",
      value: server.id,
      initial: server.id,
      commit: (raw) => {
        const nextId = raw.trim();
        if (!nextId) return t("err.nameRequired");
        if (nextId === server.id) return null;
        if (siblingIds.includes(nextId)) return t("err.mcpNameTaken", { name: nextId });
        return (async () => {
          const failure = await ctx.writers.saveMcp(
            scope,
            { ...server, id: nextId },
            t("wiz.mcpRenamed", { id: server.id, name: nextId, scope: scopeName }),
            server.id,
          );
          if (!failure) ctx.go({ kind: "mcp-server", scope, serverName: nextId });
          return failure;
        })();
      },
    },
    {
      key: "transport",
      label: t("field.transport"),
      kind: "enum",
      value: server.transport ?? t("common.unsetPlain"),
      options: [
        { label: t("common.transportStdio"), value: "stdio" },
        { label: t("common.transportHttp"), value: "http" },
        { label: t("common.transportSse"), value: "sse" },
      ],
      commit: (raw) =>
        raw === server.transport
          ? null
          : save({ transport: raw as McpServerDefinition["transport"] }, t("common.transportMode")),
    },
    {
      key: "enabled",
      label: t("field.enabled"),
      kind: "bool",
      value: server.disabled === true ? t("common.disabledInParens") : t("common.yes"),
      toggle: () =>
        save({ disabled: server.disabled === true ? undefined : true }, t("common.enabledState")),
    },
    ctx.descriptionField(server.description, (raw) =>
      save({ description: raw.trim() || undefined }, t("field.description")),
    ),
  ];
  if (server.transport === "stdio") {
    const readonlyArgs = server.args === undefined ? undefined : [...server.args];
    fields.push(
      ctx.textField({
        key: "command",
        label: t("field.command"),
        value: server.command ?? t("common.empty"),
        initial: server.command ?? "",
        commit: (raw) => save({ command: raw.trim() || undefined }, t("field.command")),
      }),
      ctx.textField({
        key: "args",
        label: t("field.args"),
        value: formatArgs(readonlyArgs) || t("common.empty"),
        initial: formatArgs(readonlyArgs),
        commit: (raw) => {
          const args = parseArgs(raw.trim());
          return save({ args: args.length ? args : undefined }, t("field.args"));
        },
      }),
      {
        key: "env",
        label: t("field.env"),
        kind: "open",
        value: kvSummary(server.env),
        open: () => ctx.go({ kind: "mcp-kv", scope, serverName: server.id, field: "env" }),
      },
    );
  } else {
    fields.push(
      ctx.textField({
        key: "url",
        label: "URL",
        value: server.url ?? t("common.empty"),
        initial: server.url ?? "",
        commit: (raw) => save({ url: raw.trim() || undefined }, "URL"),
      }),
      {
        key: "headers",
        label: t("field.headers"),
        kind: "open",
        value: kvSummary(server.headers),
        open: () => ctx.go({ kind: "mcp-kv", scope, serverName: server.id, field: "headers" }),
      },
    );
  }
  return fields;
}
