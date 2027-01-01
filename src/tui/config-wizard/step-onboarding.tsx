import { ReactNode } from "react";
import { SelectItem } from "../components.js";
import {
  apiKeyGuide,
  endpointHasKey,
  modelsUsingEndpoint,
  primaryModelOf,
} from "../../config-editor.js";
import { WizardContext } from "./engine.js";
import { ListStep } from "../list.js";
import { PromptScreen } from "../prompt.js";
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
        onPick={(endpoint_id) => {
          if (endpoint_id === NEW_ENDPOINT) {
            go({
              kind: "new-endpoint",
              field: "name",
              draft: { name: "", base_url: "", api_key: "" },
            });
            return;
          }
          if (endpointHasKey(config, endpoint_id)) {
            void runWrite(() => saveOnboardingKey(endpoint_id, undefined));
            return;
          }
          go({ kind: "onboarding-key", endpoint_id });
        }}
        onCancel={leave}
      />
    );
  }

  if (activeStep.kind === "onboarding-key") {
    const endpoint = config.endpoints.find((item) => item.id === activeStep.endpoint_id);
    if (!endpoint) {
      go({ kind: "onboarding" });
      return null;
    }
    const name = endpoint.name || endpoint.id;
    const guide = apiKeyGuide(endpoint.base_url);
    const primary = primaryModelOf(config, endpoint.id);
    return (
      <PromptScreen
        key={`onboard:api_key:${endpoint.id}`}
        columns={cols}
        rows={rows}
        title={t("wiz.onboard.keyTitle", { name })}
        details={[
          t("wiz.api_key.endpointLine", { name, url: endpoint.base_url ?? "" }),
          primary
            ? t("wiz.onboard.primaryLine", { model: primary.name || primary.id })
            : t("wiz.onboard.noPrimary"),
          guide.url
            ? t("wiz.api_key.guideUrl", { vendor: guide.vendor, url: guide.url })
            : t("wiz.api_key.guideNoUrl", { vendor: guide.vendor }),
          t("wiz.onboard.escapeNote"),
        ].filter((line): line is string => Boolean(line))}
        mask
        error={ctx.error}
        hints={[
          ["Enter", t("wiz.api_key.saveAndEnter")],
          ["Tab", t("ui.plainOrMasked")],
          ["Esc", t("ui.discard")],
        ]}
        onSubmit={(value) => {
          const api_key = value.trim();
          if (!api_key) {
            setError(t("err.apiKeyRequired"));
            return;
          }
          void runWrite(() => saveOnboardingKey(endpoint.id, api_key));
        }}
        onCancel={leave}
      />
    );
  }

  return null;
}
