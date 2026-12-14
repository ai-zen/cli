import { ReactNode } from "react";
import { SelectItem } from "../components.js";
import {
  endpointKeyState,
  findEndpoint,
  findModel,
  modelsUsingEndpoint,
} from "../../config-editor.js";
import { topLevelAgents } from "../../agents-store.js";
import type { AppConfig } from "../../config.js";
import type { AbortedMessageStrategy, AbortedToolRoundStrategy } from "@ai-zen/agents-core";
import { DefaultTarget } from "./types.js";
import { WizardContext } from "./engine.js";
import { ListStep } from "./list.js";
import { t } from "../../i18n/index.js";

function strategyLabel(value: string): string {
  if (value === "keep") return t("wiz.strategy.keep");
  if (value === "drop") return t("wiz.strategy.drop");
  if (value === "fill") return t("wiz.strategy.fill");
  return value;
}

const FALLBACK_MESSAGE_STRATEGY = "keep";
const FALLBACK_TOOL_ROUND_STRATEGY = "fill";

const AUTO_TITLE_ON = "on";
const AUTO_TITLE_OFF = "off";

function picksModel(target: DefaultTarget): boolean {
  return (
    target === "defaultModel" || target === "defaultMigrationModel" || target === "namingModel"
  );
}

function isFixed(target: DefaultTarget): boolean {
  return (
    target === "abortedMessageStrategy" ||
    target === "abortedToolRoundStrategy" ||
    target === "autoTitle"
  );
}

function autoTitleLabel(value: string): string {
  return value === AUTO_TITLE_ON ? t("wiz.defaults.autoTitleOn") : t("wiz.defaults.autoTitleOff");
}

function autoTitleWord(config: AppConfig): string {
  return autoTitleLabel(config.autoTitle === false ? AUTO_TITLE_OFF : AUTO_TITLE_ON);
}

function labelOf(target: DefaultTarget): string {
  if (target === "defaultAgent") return t("wiz.defaults.agent");
  if (target === "defaultModel") return t("wiz.defaults.fallbackModel");
  if (target === "defaultMigrationModel") return t("wiz.defaults.migrationModel");
  if (target === "defaultImageModel") return t("wiz.defaults.imageModel");
  if (target === "namingModel") return t("wiz.defaults.namingModel");
  if (target === "abortedMessageStrategy") return t("wiz.defaults.strategyMessage");
  if (target === "abortedToolRoundStrategy") return t("wiz.defaults.strategyToolRound");
  return t("wiz.defaults.autoTitle");
}

function valueLabel(target: DefaultTarget, value: string): string {
  if (!value) return t("common.unsetPlain");
  if (target === "defaultAgent") return value;
  if (target === "abortedMessageStrategy" || target === "abortedToolRoundStrategy") {
    return strategyLabel(value);
  }
  if (target === "autoTitle") return autoTitleLabel(value);
  return value;
}

export function renderDefaultsStep(ctx: WizardContext): ReactNode {
  const { config, agents, error, activeStep, go, setDefaults, setGlobal, setError, cols, rows } =
    ctx;

  if (activeStep.kind === "defaults") {
    const unset = t("common.unsetPlain");
    const defaultImage = (config.imageModels ?? []).find(
      (model) => model.id === config.defaultImageModel,
    );
    const items: SelectItem<DefaultTarget>[] = [
      {
        label: t("wiz.defaults.agent"),
        value: "defaultAgent",
        hint:
          agents.agents.find((agent) => agent.id === config.defaultAgent)?.name ??
          config.defaultAgent ??
          unset,
      },
      {
        label: t("wiz.defaults.fallbackModel"),
        value: "defaultModel",
        hint: findModel(config, config.defaultModel)?.name ?? config.defaultModel ?? unset,
      },
      {
        label: t("wiz.defaults.migrationModel"),
        value: "defaultMigrationModel",
        hint:
          findModel(config, config.defaultMigrationModel)?.name ??
          config.defaultMigrationModel ??
          unset,
      },
      {
        label: t("wiz.defaults.imageModel"),
        value: "defaultImageModel",
        hint: defaultImage?.name ?? config.defaultImageModel ?? unset,
      },
      {
        label: t("wiz.defaults.namingModel"),
        value: "namingModel",
        hint: findModel(config, config.namingModel)?.name ?? config.namingModel ?? unset,
      },
      {
        label: t("wiz.defaults.strategyMessage"),
        value: "abortedMessageStrategy",
        hint: strategyLabel(config.abortedMessageStrategy ?? FALLBACK_MESSAGE_STRATEGY),
      },
      {
        label: t("wiz.defaults.strategyToolRound"),
        value: "abortedToolRoundStrategy",
        hint: strategyLabel(config.abortedToolRoundStrategy ?? FALLBACK_TOOL_ROUND_STRATEGY),
      },
      {
        label: t("wiz.defaults.autoTitle"),
        value: "autoTitle",
        hint: autoTitleWord(config),
      },
    ];
    return (
      <ListStep
        columns={cols}
        rows={rows}
        title={t("wiz.defaults.title")}
        subtitle={t("wiz.defaults.subtitle")}
        warning={error ?? undefined}
        items={items}
        onPick={(target) => go({ kind: "pick-default", target })}
        onCancel={() => go({ kind: "menu" })}
      />
    );
  }

  if (activeStep.kind === "pick-default") {
    const target = activeStep.target;
    const fixed = isFixed(target);

    if (picksModel(target) && activeStep.endpointId === undefined) {
      const endpointIds = config.endpoints
        .filter((endpoint) => modelsUsingEndpoint(config, endpoint.id).length > 0)
        .map((endpoint) => endpoint.id);
      const current = config[target];
      const currentEndpoint = config.models.find((model) => model.id === current)?.endpointId;
      return (
        <ListStep
          columns={cols}
          rows={rows}
          title={labelOf(target)}
          subtitle={t("wiz.model.endpointSubtitle")}
          warning={error ?? undefined}
          items={endpointIds.map((id) => {
            const name = findEndpoint(config, id)?.name ?? id;
            const count = modelsUsingEndpoint(config, id).length;
            return {
              label: id === currentEndpoint ? `${name}${t("common.current")}` : name,
              value: id,
              hint: t("wiz.model.endpointHint", { n: count }),
            };
          })}
          onPick={(endpointId) => go({ kind: "pick-default", target, endpointId })}
          onCancel={() => go({ kind: "defaults" })}
        />
      );
    }

    const mark = (value: string, current: string, label: string) =>
      `${label}${value === current ? t("common.current") : ""}`;
    const modelItems: SelectItem<string>[] = (
      picksModel(target) && activeStep.endpointId !== undefined
        ? modelsUsingEndpoint(config, activeStep.endpointId)
        : config.models
    ).map((model) => {
      const key = endpointKeyState(config, model);
      return {
        label: model.name || model.id,
        value: model.id,
        hint: t("wiz.defaults.itemHint", {
          endpoint:
            key.endpointName ??
            findEndpoint(config, model.endpointId)?.name ??
            model.endpointId ??
            t("common.unsetPlain"),
          state: key.ready ? t("wiz.defaults.keyReady") : t("wiz.defaults.missingKey"),
        }),
      };
    });

    let items: SelectItem<string>[] = [];
    if (target === "abortedMessageStrategy") {
      const current = config.abortedMessageStrategy ?? FALLBACK_MESSAGE_STRATEGY;
      items = (["keep", "drop"] as const).map((value) => ({
        label: mark(value, current, strategyLabel(value)),
        value,
        hint: value === "keep" ? t("wiz.strategy.keepHint") : t("wiz.strategy.dropHint"),
      }));
    } else if (target === "abortedToolRoundStrategy") {
      const current = config.abortedToolRoundStrategy ?? FALLBACK_TOOL_ROUND_STRATEGY;
      items = (["fill", "drop"] as const).map((value) => ({
        label: mark(value, current, strategyLabel(value)),
        value,
        hint: value === "fill" ? t("wiz.strategy.fillHint") : t("wiz.strategy.toolDropHint"),
      }));
    } else if (target === "autoTitle") {
      const current = config.autoTitle === false ? AUTO_TITLE_OFF : AUTO_TITLE_ON;
      items = ([AUTO_TITLE_ON, AUTO_TITLE_OFF] as const).map((value) => ({
        label: mark(value, current, autoTitleLabel(value)),
        value,
        hint:
          value === AUTO_TITLE_ON
            ? t("wiz.defaults.autoTitleOnHint")
            : t("wiz.defaults.autoTitleOffHint"),
      }));
    } else if (target === "defaultImageModel") {
      items = (config.imageModels ?? []).map((model) => ({
        label: model.name || model.id,
        value: model.id,
        hint: findEndpoint(config, model.endpointId)?.name ?? model.endpointId,
      }));
    } else if (target === "defaultAgent") {
      items = topLevelAgents(agents).map((agent) => ({
        label: agent.name || agent.id,
        value: agent.id,
        hint: t("wiz.defaults.agentHint", { id: agent.id }),
      }));
    } else {
      items = modelItems;
    }
    if (!fixed) items = [...items, { label: t("common.unset"), value: "" }];

    const commit = (value: string): Promise<string | null> => {
      const shown = valueLabel(target, value);
      const message = t("wiz.defaults.updated", { label: labelOf(target), value: shown });
      if (target === "abortedMessageStrategy") {
        return setGlobal({ abortedMessageStrategy: value as AbortedMessageStrategy }, message);
      }
      if (target === "abortedToolRoundStrategy") {
        return setGlobal({ abortedToolRoundStrategy: value as AbortedToolRoundStrategy }, message);
      }
      if (target === "autoTitle") return setGlobal({ autoTitle: value === AUTO_TITLE_ON }, message);
      const chosen = value || null;
      if (target === "defaultAgent") return setDefaults({ defaultAgent: chosen }, message);
      if (target === "defaultModel") return setDefaults({ defaultModel: chosen }, message);
      if (target === "defaultMigrationModel") {
        return setDefaults({ defaultMigrationModel: chosen }, message);
      }
      if (target === "defaultImageModel")
        return setDefaults({ defaultImageModel: chosen }, message);
      return setDefaults({ namingModel: chosen }, message);
    };

    return (
      <ListStep
        columns={cols}
        rows={rows}
        title={labelOf(target)}
        subtitle={
          target === "autoTitle"
            ? t("wiz.defaults.autoTitleSubtitle")
            : fixed
              ? t("wiz.defaults.strategySubtitle")
              : picksModel(target) && activeStep.endpointId !== undefined
                ? t("wiz.model.endpointSubtitleOf", {
                    endpoint:
                      findEndpoint(config, activeStep.endpointId)?.name ?? activeStep.endpointId,
                    n: modelsUsingEndpoint(config, activeStep.endpointId).length,
                  })
                : t("wiz.defaults.pickSubtitle")
        }
        warning={error ?? undefined}
        items={items}
        onPick={(value) => {
          void (async () => {
            const failure = await commit(value);
            if (failure) setError(failure);
            else go({ kind: "defaults" });
          })();
        }}
        onCancel={() =>
          go(
            picksModel(target) && activeStep.endpointId !== undefined
              ? { kind: "pick-default", target }
              : { kind: "defaults" },
          )
        }
      />
    );
  }

  return null;
}
