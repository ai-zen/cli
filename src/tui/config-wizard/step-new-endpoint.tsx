import { ReactNode } from "react";
import { apiKeyGuide, uniqueEndpointId } from "../../config-editor.js";
import { WizardContext } from "./engine.js";
import { PromptScreen } from "../prompt.js";
import type { WizardStep } from "./types.js";
import { t } from "../../i18n/index.js";

export function renderNewEndpointStep(ctx: WizardContext): ReactNode {
  const {
    config,
    error,
    draft,
    activeStep,
    go,
    addEndpoint,
    runWrite,
    setDraft,
    setError,
    setStep,
    cols,
    rows,
    props,
  } = ctx;
  if (activeStep.kind !== "new-endpoint") return null;
  const field = activeStep.field;

  if (field === "name") {
    return (
      <PromptScreen
        key="new:name"
        columns={cols}
        rows={rows}
        title={t("wiz.newEndpoint.nameTitle")}
        details={[t("wiz.newEndpoint.nameDesc", { example: "My Gateway" })]}
        initialValue={draft.name}
        error={error}
        hints={[
          ["Enter", t("ui.next")],
          ["Esc", t("ui.back")],
        ]}
        onSubmit={(value) => {
          const name = value.trim();
          if (!name) {
            setError(t("err.nameRequired"));
            return;
          }
          const next = { ...draft, name };
          setDraft(next);
          setError(null);
          setStep({ kind: "new-endpoint", field: "base_url", draft: next });
        }}
        onCancel={() => go({ kind: "endpoints" })}
      />
    );
  }

  if (field === "base_url") {
    return (
      <PromptScreen
        key="new:base_url"
        columns={cols}
        rows={rows}
        title={t("wiz.newEndpoint.baseUrlTitle")}
        details={[t("wiz.newEndpoint.baseUrlDesc")]}
        initialValue={draft.base_url}
        error={error}
        hints={[
          ["Enter", t("ui.next")],
          ["Esc", t("ui.back")],
        ]}
        onSubmit={(value) => {
          const base_url = value.trim();
          if (!/^https?:\/\//i.test(base_url)) {
            setError(t("err.baseUrlScheme"));
            return;
          }
          const next = { ...draft, base_url };
          setDraft(next);
          setError(null);
          setStep({ kind: "new-endpoint", field: "api_key", draft: next });
        }}
        onCancel={() => {
          setError(null);
          setStep({ kind: "new-endpoint", field: "name", draft });
        }}
      />
    );
  }

  const guide = apiKeyGuide(draft.base_url);
  return (
    <PromptScreen
      key="new:api_key"
      columns={cols}
      rows={rows}
      title={t("wiz.newEndpoint.apiKeyTitle")}
      details={[
        t("wiz.api_key.endpointLine", { name: draft.name, url: draft.base_url }),
        t("wiz.newEndpoint.apiKeyOptional"),
        guide.url ? t("wiz.api_key.guideUrl", { vendor: guide.vendor, url: guide.url }) : undefined,
      ].filter((line): line is string => Boolean(line))}
      mask
      error={error}
      hints={[
        ["Enter", t("wiz.newEndpoint.save")],
        ["Tab", t("ui.plainOrMasked")],
        ["Esc", t("ui.back")],
      ]}
      onSubmit={(value) => {
        const api_key = value.trim();
        const id = uniqueEndpointId(config, draft.name);
        const after: WizardStep =
          props.onboarding === true
            ? { kind: "new-model", endpoint_id: id }
            : { kind: "endpoints" };
        void runWrite(
          () =>
            addEndpoint(
              {
                id,
                name: draft.name,
                base_url: draft.base_url,
                api_key,
              },
              t("wiz.newEndpoint.created", {
                name: draft.name,
                id,
                suffix: api_key ? "" : t("wiz.newEndpoint.keyPending"),
              }),
            ),
          after,
        );
      }}
      onCancel={() => {
        setError(null);
        setStep({ kind: "new-endpoint", field: "base_url", draft });
      }}
    />
  );
}
