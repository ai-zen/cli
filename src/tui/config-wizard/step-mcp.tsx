import { ReactNode } from "react";
import { SelectItem } from "../components.js";
import { SWITCH_SCOPE, NEW_MCP_SERVER } from "./types.js";
import { mcpEntriesOf } from "../../mcp-command.js";
import { WizardContext } from "./engine.js";
import { ListStep } from "../list.js";
import { DetailStep } from "./detail.js";
import { KvEditorScreen } from "./kv-editor.js";
import { PromptScreen } from "../prompt.js";
import { mcpEntryHint, mcpOauthSecretHint, otherScope, scopeLabel } from "./mcp-helpers.js";
import { t } from "../../i18n/index.js";

export function renderMcpStep(ctx: WizardContext): ReactNode {
  const {
    servers,
    error,
    notice,
    activeStep,
    go,
    saveMcp,
    deleteMcp,
    setError,
    mcpServerFields,
    cols,
    rows,
  } = ctx;

  if (activeStep.kind === "mcp") {
    const scope = activeStep.scope;
    const other = otherScope(scope);
    const entries = mcpEntriesOf(servers, scope);
    const otherEntries = mcpEntriesOf(servers, other);
    const items: SelectItem<string>[] = [
      {
        label: t("wiz.mcp.switchScope", { scope: scopeLabel(other) }),
        value: SWITCH_SCOPE,
        hint: t("wiz.mcp.serverCount", { n: otherEntries.length }),
      },
      { label: t("wiz.mcp.newItem"), value: NEW_MCP_SERVER, hint: t("wiz.mcp.newItemHint") },
      ...entries.map((server) => ({
        label: server.id,
        value: server.id,
        hint: mcpEntryHint(server),
      })),
    ];
    return (
      <ListStep
        columns={cols}
        rows={rows}
        title={t("wiz.mcp.listTitle", { scope: scopeLabel(scope) })}
        subtitle={t("wiz.mcp.listSubtitle", { n: entries.length, scope: scopeLabel(scope) })}
        items={items}
        onPick={(value) => {
          if (value === SWITCH_SCOPE) go({ kind: "mcp", scope: other });
          else if (value === NEW_MCP_SERVER) go({ kind: "mcp-new", scope });
          else go({ kind: "mcp-server", scope, serverName: value });
        }}
        onCancel={() => go({ kind: "menu" })}
      />
    );
  }

  if (activeStep.kind === "mcp-server") {
    const { scope, serverName } = activeStep;
    const server = mcpEntriesOf(servers, scope).find((candidate) => candidate.id === serverName);
    if (!server) return null;
    const scopeName = scopeLabel(scope);
    const facts = [
      t("wiz.scopePath", { scope: scopeName }),
      ...(server.oauth ? [mcpOauthSecretHint(server)] : []),
    ];

    const siblingIds = mcpEntriesOf(servers, scope)
      .filter((candidate) => candidate.id !== serverName)
      .map((candidate) => candidate.id);

    return (
      <DetailStep
        columns={cols}
        rows={rows}
        title={t("wiz.mcp.detailTitle", { id: serverName })}
        details={[...facts, t("wiz.mcp.detailLine")]}
        fields={mcpServerFields(scope, server, siblingIds)}
        notice={notice}
        actions={[
          {
            label: t("wiz.mcp.delete"),
            danger: true,
            cost: [t("wiz.mcp.deleteCost", { id: serverName, scope: scopeName })],
            run: async () => {
              const failure = await deleteMcp(
                scope,
                serverName,
                t("wiz.mcp.deleted", { id: serverName, scope: scopeName }),
              );
              if (!failure) go({ kind: "mcp", scope });
              return failure;
            },
          },
        ]}
        onBack={() => go({ kind: "mcp", scope })}
      />
    );
  }

  if (activeStep.kind === "mcp-kv") {
    const { scope, serverName, field } = activeStep;
    const server = mcpEntriesOf(servers, scope).find((candidate) => candidate.id === serverName);
    if (!server) return null;
    const label = field === "env" ? t("field.env") : t("field.headers");
    const current = server[field] ?? {};
    return (
      <KvEditorScreen
        columns={cols}
        rows={rows}
        title={t("wiz.mcp.kvTitle", { id: serverName, label })}
        subtitle={t("wiz.mcp.kvSubtitle", {
          scope: scopeLabel(scope),
          n: Object.keys(current).length,
        })}
        map={current}
        notice={notice}
        onCommit={(next) =>
          saveMcp(
            scope,
            { ...server, [field]: Object.keys(next).length > 0 ? next : undefined },
            t("wiz.mcpFieldUpdated", { id: serverName, label, scope: scopeLabel(scope) }),
          )
        }
        onBack={() => go({ kind: "mcp-server", scope, serverName })}
      />
    );
  }

  if (activeStep.kind === "mcp-new") {
    const scope = activeStep.scope;
    const existing = mcpEntriesOf(servers, scope);
    return (
      <PromptScreen
        key={`new:mcp:${scope}`}
        columns={cols}
        rows={rows}
        title={t("wiz.mcp.newTitle", { scope: scopeLabel(scope) })}
        details={[t("wiz.mcp.newDescKey"), t("wiz.mcp.newDescDefault")]}
        error={error}
        hints={[
          ["Enter", t("wiz.createAndEdit")],
          ["Esc", t("ui.back")],
        ]}
        onSubmit={(value) => {
          const id = value.trim();
          if (!id) {
            setError(t("err.nameRequired"));
            return;
          }
          if (existing.some((server) => server.id === id)) {
            setError(t("err.mcpNameTaken", { name: id }));
            return;
          }
          void (async () => {
            const failure = await saveMcp(
              scope,
              { id, transport: "stdio" },
              t("wiz.mcp.created", { id, scope: scopeLabel(scope) }),
            );
            if (failure) {
              setError(failure);
              return;
            }
            go({ kind: "mcp-server", scope, serverName: id });
          })();
        }}
        onCancel={() => go({ kind: "mcp", scope })}
      />
    );
  }

  return null;
}
