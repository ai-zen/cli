import { ReactNode } from "react";
import { apiKeyGuide, maskSecret } from "../../config-editor.js";
import { WizardContext } from "./engine.js";
import { PromptScreen } from "../prompt.js";
import { t } from "../../i18n/index.js";

export function renderSimpleStep(ctx: WizardContext): ReactNode {
  const {
    config,
    error,
    activeStep,
    snapshot,
    go,
    updateEndpoint,
    runWrite,
    setError,
    cols,
    rows,
    props,
  } = ctx;

  if (activeStep.kind === "edit") {
    const endpoint = config.endpoints.find((item) => item.id === activeStep.endpoint_id)!;
    const name = endpoint.name || endpoint.id;

    if (activeStep.field === "api_key") {
      const guide = apiKeyGuide(endpoint.base_url);
      return (
        <PromptScreen
          key={`api_key:${endpoint.id}`}
          columns={cols}
          rows={rows}
          title={
            props.onboarding
              ? t("wiz.api_key.titleOnboarding", { name })
              : t("wiz.api_key.title", { name })
          }
          details={[
            t("wiz.api_key.endpointLine", { name, url: endpoint.base_url ?? "" }),
            t("wiz.currentLine", {
              value: endpoint.api_key ? maskSecret(endpoint.api_key) : t("wiz.endpoint.noKey"),
            }),
            guide.url
              ? t("wiz.api_key.guideUrl", { vendor: guide.vendor, url: guide.url })
              : t("wiz.api_key.guideNoUrl", { vendor: guide.vendor }),
            props.onboarding ? t("wiz.api_key.onboardingNote") : undefined,
          ].filter((line): line is string => Boolean(line))}
          mask
          error={error}
          hints={[
            ["Enter", props.onboarding ? t("wiz.api_key.saveAndEnter") : t("ui.save")],
            ["Tab", t("ui.plainOrMasked")],
            ["Esc", props.closeOnSave ? t("ui.discard") : t("ui.back")],
          ]}
          onSubmit={(value) => {
            const key = value.trim();
            if (!key) {
              setError(t("err.apiKeyRequired"));
              return;
            }
            void runWrite(
              () =>
                updateEndpoint(
                  endpoint.id,
                  { api_key: key },
                  t("wiz.endpointUpdated", { name, label: "API Key" }),
                ),
              { kind: "menu" },
            );
          }}
          onCancel={() => (props.closeOnSave ? props.onClose(snapshot()) : go({ kind: "menu" }))}
        />
      );
    }

    return (
      <PromptScreen
        key={`base_url:${endpoint.id}`}
        columns={cols}
        rows={rows}
        title={t("wiz.base_url.title", { name })}
        details={[t("wiz.currentLine", { value: endpoint.base_url ?? "" }), t("wiz.base_url.hint")]}
        initialValue={endpoint.base_url}
        error={error}
        hints={[
          ["Enter", t("ui.save")],
          ["Esc", t("ui.back")],
        ]}
        onSubmit={(value) => {
          const base_url = value.trim();
          if (!/^https?:\/\//i.test(base_url)) {
            setError(t("err.baseUrlScheme"));
            return;
          }
          void runWrite(
            () =>
              updateEndpoint(
                endpoint.id,
                { base_url },
                t("wiz.endpointUpdated", { name, label: "Base URL" }),
              ),
            { kind: "menu" },
          );
        }}
        onCancel={() => go({ kind: "menu" })}
      />
    );
  }

  return null;
}
