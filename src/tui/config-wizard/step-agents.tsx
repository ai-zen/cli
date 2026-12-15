import type { AppConfig } from "../../config.js";
import { ReactNode } from "react";
import { Message } from "@ai-zen/agents-core";
import { SelectItem } from "../components.js";
import { agentKindLabel, subAgentList, topLevelAgents } from "../../agents-store.js";
import {
  agentPromptText,
  endpointKeyState,
  findEndpoint,
  findModel,
  modelsUsingEndpoint,
  parseFunctionParameters,
  uniqueAgentId,
  withAgentFunction,
  withAgentPrompt,
} from "../../config-editor.js";
import { agentThinkingOf, isAdjustable, thinkingView } from "../../reasoning-effort.js";
import { NEW_AGENT } from "./types.js";
import { WizardContext } from "./engine.js";
import { ListStep } from "./list.js";
import { DetailStep } from "./detail.js";
import { PromptScreen } from "./prompt.js";
import { PromptEditorScreen } from "./prompt-editor.js";
import { t } from "../../i18n/index.js";

function thresholdsFor(
  config: AppConfig,
  modelId: string | null | undefined,
): { handoff: number; guard: number } {
  const window = config.models.find((model) => model.id === modelId)?.contextWindow;
  if (window === undefined) return { handoff: 128_000, guard: 256_000 };
  return { handoff: Math.floor(window * 0.4), guard: Math.floor(window * 0.8) };
}

export function renderAgentsStep(ctx: WizardContext): ReactNode {
  const {
    config,
    agents,
    error,
    notice,
    activeStep,
    go,
    createAgent,
    deleteAgent,
    updateAgent,
    setAgentModel,
    setError,
    agentFields,
    agentPermFields,
    sessionsByAgent,
    cols,
    rows,
    props,
  } = ctx;

  const definitionConfirm = {
    title: t("wiz.agentWrite.confirmTitle"),
    cost: [t("wiz.agentWrite.cost")],
  };

  if (activeStep.kind === "agents") {
    const items: SelectItem<string>[] = [
      { label: t("wiz.agents.new"), value: NEW_AGENT, hint: t("wiz.agents.newHint") },
      ...agents.agents.map((agent) => {
        const model = findModel(config, agent.modelId ?? config.defaultModel);
        return {
          label: agent.name || agent.id,
          value: agent.id,
          hint: t("wiz.agents.itemHint", {
            kind: agentKindLabel(agent),
            id: agent.id,
            factory: agent.custom === true ? "" : t("wiz.agent.factorySuffix"),
            default: agents.defaultAgentId === agent.id ? t("wiz.agents.defaultSuffix") : "",
            state: model ? "" : t("wiz.agents.noModelSuffix"),
          }),
        };
      }),
    ];
    return (
      <ListStep
        columns={cols}
        rows={rows}
        title={t("wiz.agents.title")}
        subtitle={t("wiz.menu.agentsSummary", {
          agent: topLevelAgents(agents).length,
          sub: subAgentList(agents).length,
        })}
        warning={error ?? undefined}
        items={items}
        onPick={(value) =>
          value === NEW_AGENT ? go({ kind: "agent-new" }) : go({ kind: "agent", agentId: value })
        }
        onCancel={() => go({ kind: "menu" })}
      />
    );
  }

  if (activeStep.kind === "agent") {
    const agent = agents.agents.find((item) => item.id === activeStep.agentId)!;
    const kindName = agentKindLabel(agent);
    const thinking = agentThinkingOf(agent, config);
    const model = findModel(config, agent.modelId ?? config.defaultModel);
    const key = model ? endpointKeyState(config, model) : null;
    const sessionCount = sessionsByAgent?.[agent.id] ?? null;
    const deleteCost = [
      sessionCount === null
        ? t("wiz.agent.deleteCost")
        : sessionCount === 0
          ? t("wiz.agent.deleteCostZero")
          : t("wiz.agent.deleteCostCount", { n: sessionCount }),
      ...(agents.defaultAgentId === agent.id ? [t("wiz.agent.deleteCostDefault")] : []),
    ];
    return (
      <DetailStep
        columns={cols}
        rows={rows}
        title={t("wiz.agent.detailTitle", { kind: kindName, name: agent.name || agent.id })}
        details={[
          t("wiz.agent.detailLine", {
            id: agent.id,
            kind: agent.custom === true ? t("wiz.kind.custom") : t("wiz.kind.factory"),
            default: agents.defaultAgentId === agent.id ? t("wiz.agents.defaultSuffix") : "",
          }),
          ...(model
            ? key?.ready
              ? []
              : [
                  t("wiz.model.endpointNoKey", {
                    endpoint: key?.endpointName ?? model.endpointId ?? t("common.unsetPlain"),
                  }),
                ]
            : [t("wiz.agents.modelMissing")]),
          ...(isAdjustable(thinking)
            ? [
                t("wiz.agent.thinkingLine", {
                  levels: thinking.levels.join(" / "),
                }),
              ]
            : [t("wiz.agent.thinkingFixed", { state: thinkingView(thinking).text })]),
          t("wiz.agent.moveHint"),
        ]}
        fields={agentFields(agent)}
        notice={notice}
        actions={[
          {
            label: t("wiz.agent.deleteAction", { kind: kindName }),
            danger: true,
            cost: deleteCost,
            run: async () => {
              const failure = await deleteAgent(
                agent.id,
                t("wiz.agentDeleted", { kind: kindName, id: agent.id }),
              );
              if (!failure) go({ kind: "agents" });
              return failure;
            },
          },
        ]}
        onBack={() => go({ kind: "agents" })}
      />
    );
  }

  if (activeStep.kind === "agent-perms") {
    const agent = agents.agents.find((item) => item.id === activeStep.agentId)!;
    return (
      <DetailStep
        columns={cols}
        rows={rows}
        title={t("wiz.agent.subscreenTitle", {
          kind: agentKindLabel(agent),
          id: agent.id,
          label: t("field.permissions"),
        })}
        details={[t("wiz.agent.permHint"), t("wiz.agent.permMoveHint")]}
        fields={agentPermFields(agent)}
        notice={notice}
        onBack={() => go({ kind: "agent", agentId: agent.id })}
      />
    );
  }

  if (activeStep.kind === "agent-model") {
    const agent = agents.agents.find((item) => item.id === activeStep.agentId)!;
    const kindName = agentKindLabel(agent);
    const back = () => go({ kind: "agent", agentId: agent.id });
    const commit = (modelId: string): Promise<string | null> =>
      modelId === agent.modelId
        ? Promise.resolve(null)
        : setAgentModel(
            agent.id,
            modelId,
            t("wiz.agentFieldUpdated", {
              kind: kindName,
              id: agent.id,
              label: t("field.model"),
              suffix: "",
            }),
          );

    if (activeStep.endpointId === undefined) {
      const endpoints = config.endpoints.filter(
        (endpoint) => modelsUsingEndpoint(config, endpoint.id).length > 0,
      );
      const currentEndpoint = config.models.find(
        (model) => model.id === (agent.modelId ?? config.defaultModel),
      )?.endpointId;
      return (
        <ListStep
          columns={cols}
          rows={rows}
          title={t("field.model")}
          subtitle={t("wiz.model.endpointSubtitle")}
          warning={error ?? undefined}
          items={endpoints.map((endpoint) => ({
            label:
              endpoint.id === currentEndpoint
                ? `${endpoint.name || endpoint.id}${t("common.current")}`
                : endpoint.name || endpoint.id,
            value: endpoint.id,
            hint: t("wiz.model.endpointHint", {
              n: modelsUsingEndpoint(config, endpoint.id).length,
            }),
          }))}
          onPick={(endpointId) => go({ kind: "agent-model", agentId: agent.id, endpointId })}
          onCancel={back}
        />
      );
    }

    const endpointId = activeStep.endpointId;
    return (
      <ListStep
        columns={cols}
        rows={rows}
        title={t("field.model")}
        subtitle={t("wiz.model.endpointSubtitleOf", {
          endpoint: findEndpoint(config, endpointId)?.name ?? endpointId,
          n: modelsUsingEndpoint(config, endpointId).length,
        })}
        warning={error ?? undefined}
        items={modelsUsingEndpoint(config, endpointId).map((model) => ({
          label:
            model.id === agent.modelId
              ? `${model.name || model.id}${t("common.current")}`
              : model.name || model.id,
          value: model.id,
          hint: model.id,
        }))}
        onPick={(modelId) => {
          void (async () => {
            const failure = await commit(modelId);
            if (failure) setError(failure);
            else back();
          })();
        }}
        onCancel={() => go({ kind: "agent-model", agentId: agent.id })}
      />
    );
  }

  if (activeStep.kind === "agent-text") {
    const { agentId, field } = activeStep;
    const agent = agents.agents.find((item) => item.id === agentId)!;
    const kindName = agentKindLabel(agent);
    const back = () => go({ kind: "agent", agentId: agent.id });
    const message = (label: string) =>
      t("wiz.agentFieldUpdated", { kind: kindName, id: agent.id, label, suffix: "" });
    const fn = agent.function;

    if (field === "prompt") {
      return (
        <PromptEditorScreen
          openEditor={props.openEditor}
          columns={cols}
          rows={rows}
          title={t("wiz.agent.subscreenTitle", {
            kind: kindName,
            id: agent.id,
            label: t("field.prompt"),
          })}
          subtitle={t("wiz.agent.editorSubtitle")}
          text={agentPromptText(agent.messages)}
          notice={notice}
          confirm={definitionConfirm}
          onSave={(value) =>
            updateAgent(
              agent.id,
              { messages: withAgentPrompt(agent.messages, value) },
              message(t("field.prompt")),
            )
          }
          onBack={back}
        />
      );
    }

    if (!fn) return null;

    if (field === "function-description") {
      return (
        <PromptEditorScreen
          openEditor={props.openEditor}
          columns={cols}
          rows={rows}
          title={t("wiz.agent.subscreenTitle", {
            kind: kindName,
            id: agent.id,
            label: t("field.functionDescription"),
          })}
          subtitle={t("wiz.agent.editorSubtitle")}
          text={fn.description}
          notice={notice}
          confirm={definitionConfirm}
          onSave={(value) =>
            updateAgent(
              agent.id,
              { function: withAgentFunction(fn, { description: value }) },
              message(t("field.functionDescription")),
            )
          }
          onBack={back}
        />
      );
    }

    return (
      <PromptEditorScreen
        openEditor={props.openEditor}
        columns={cols}
        rows={rows}
        title={t("wiz.agent.subscreenTitle", {
          kind: kindName,
          id: agent.id,
          label: t("field.paramsSchema"),
        })}
        subtitle={t("wiz.agent.fnParamsSubtitle")}
        text={JSON.stringify(fn.parameters ?? {}, null, 2)}
        ext="json"
        notice={notice}
        confirm={definitionConfirm}
        onSave={(value) => {
          const parsed = parseFunctionParameters(value);
          if (typeof parsed === "string") return Promise.resolve(parsed);
          return updateAgent(
            agent.id,
            { function: withAgentFunction(fn, { parameters: parsed }) },
            message(t("field.paramsSchema")),
          );
        }}
        onBack={back}
      />
    );
  }

  if (activeStep.kind === "agent-new") {
    return (
      <PromptScreen
        key="new:agent"
        columns={cols}
        rows={rows}
        title={t("wiz.agent.newTitle", { kind: "Agent" })}
        details={[
          t("wiz.agent.newDesc", { example: "Coder" }),
          t("wiz.agent.newDescAgent"),
          t("wiz.agent.newPromptNote"),
        ]}
        error={error}
        hints={[
          ["Enter", t("wiz.createAndEdit")],
          ["Esc", t("ui.back")],
        ]}
        onSubmit={(value) => {
          const name = value.trim();
          if (!name) {
            setError(t("err.nameRequired"));
            return;
          }
          const id = uniqueAgentId(
            agents.agents.map((agent) => agent.id),
            name,
            "agent",
          );
          void (async () => {
            const failure = await createAgent(
              {
                id,
                name,
                messages: [Message.System("")],
                tokenThresholds: thresholdsFor(config, config.defaultModel),
              },
              t("wiz.agent.created", { kind: "Agent", name, id }),
            );
            if (failure) {
              setError(failure);
              return;
            }
            go({ kind: "agent", agentId: id });
          })();
        }}
        onCancel={() => go({ kind: "agents" })}
      />
    );
  }

  return null;
}
