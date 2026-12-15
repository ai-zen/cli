import { ReactNode } from "react";
import { SelectItem } from "../components.js";
import {
  apiKeyGuide,
  endpointHasKey,
  modelsUsingEndpoint,
  primaryModelOf,
} from "../../config-editor.js";
import { WizardContext } from "./engine.js";
import { ListStep } from "./list.js";
import { PromptScreen } from "./prompt.js";
import { NEW_ENDPOINT } from "./types.js";
import { t } from "../../i18n/index.js";

export function renderOnboardingStep(ctx: WizardContext): ReactNode {
  const { config, activeStep, go, runWrite, setError, saveOnboardingKey, cols, rows, props } = ctx;

  const leave = () => (props.closeOnSave ? props.onClose(ctx.snapshot()) : go({ kind: "menu" }));

  if (activeStep.kind === "onboarding") {
    const endpoints = config.endpoints.filter(
      (endpoint) => modelsUsingEndpoint(config, endpoint.id).length > 0,
    );
    const items: SelectItem<string>[] = endpoints.map((endpoint) => {
      const name = endpoint.name || endpoint.id;
      const primary = primaryModelOf(config, endpoint.id);
      return {
        label: endpointHasKey(config, endpoint.id) ? `${name}${t("common.current")}` : name,
        value: endpoint.id,
        hint: t("wiz.onboard.endpointHint", {
          model: primary ? primary.name || primary.id : t("wiz.onboard.noPrimaryShort"),
          n: modelsUsingEndpoint(config, endpoint.id).length,
          key: endpointHasKey(config, endpoint.id)
            ? t("wiz.onboard.keyReady")
            : t("wiz.endpoint.noKey"),
        }),
      };
    });
    return (
      <ListStep
        columns={cols}
        rows={rows}
        title={t("wiz.onboard.title")}
        subtitle={t("wiz.onboard.desc")}
        // 一台带模型的端点都没有（配置里 `models` 是空的）：这一屏就只剩 Esc，而配置中心那扇门
        // （按 k）在会话屏上才有 —— 那是一条出不去也进不来的路。给一个入口：建端点 → 建它那一条
        // 模型 → 回到这一屏选它
        items={
          items.length > 0
            ? items
            : [
                {
                  label: t("wiz.endpoints.newItem"),
                  value: NEW_ENDPOINT,
                  hint: t("wiz.endpoints.newItemHint"),
                },
              ]
        }
        onPick={(endpointId) => {
          if (endpointId === NEW_ENDPOINT) {
            go({
              kind: "new-endpoint",
              field: "name",
              draft: { name: "", baseUrl: "", apiKey: "" },
            });
            return;
          }
          if (endpointHasKey(config, endpointId)) {
            void runWrite(() => saveOnboardingKey(endpointId, undefined));
            return;
          }
          go({ kind: "onboarding-key", endpointId });
        }}
        onCancel={leave}
      />
    );
  }

  if (activeStep.kind === "onboarding-key") {
    const endpoint = config.endpoints.find((item) => item.id === activeStep.endpointId);
    if (!endpoint) {
      go({ kind: "onboarding" });
      return null;
    }
    const name = endpoint.name || endpoint.id;
    const guide = apiKeyGuide(endpoint.baseUrl);
    const primary = primaryModelOf(config, endpoint.id);
    return (
      <PromptScreen
        key={`onboard:apiKey:${endpoint.id}`}
        columns={cols}
        rows={rows}
        title={t("wiz.onboard.keyTitle", { name })}
        details={[
          t("wiz.apiKey.endpointLine", { name, url: endpoint.baseUrl }),
          primary
            ? t("wiz.onboard.primaryLine", { model: primary.name || primary.id })
            : t("wiz.onboard.noPrimary"),
          guide.url
            ? t("wiz.apiKey.guideUrl", { vendor: guide.vendor, url: guide.url })
            : t("wiz.apiKey.guideNoUrl", { vendor: guide.vendor }),
          t("wiz.onboard.escapeNote"),
        ].filter((line): line is string => Boolean(line))}
        mask
        error={ctx.error}
        hints={[
          ["Enter", t("wiz.apiKey.saveAndEnter")],
          ["Tab", t("ui.plainOrMasked")],
          ["Esc", t("ui.discard")],
        ]}
        onSubmit={(value) => {
          const apiKey = value.trim();
          if (!apiKey) {
            setError(t("err.apiKeyRequired"));
            return;
          }
          void runWrite(() => saveOnboardingKey(endpoint.id, apiKey));
        }}
        onCancel={leave}
      />
    );
  }

  return null;
}
