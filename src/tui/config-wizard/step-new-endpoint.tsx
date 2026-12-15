import { ReactNode } from "react";
import { apiKeyGuide, uniqueEndpointId } from "../../config-editor.js";
import { WizardContext } from "./engine.js";
import { PromptScreen } from "./prompt.js";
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
          setStep({ kind: "new-endpoint", field: "baseUrl", draft: next });
        }}
        onCancel={() => go({ kind: "endpoints" })}
      />
    );
  }

  if (field === "baseUrl") {
    return (
      <PromptScreen
        key="new:baseUrl"
        columns={cols}
        rows={rows}
        title={t("wiz.newEndpoint.baseUrlTitle")}
        details={[t("wiz.newEndpoint.baseUrlDesc")]}
        initialValue={draft.baseUrl}
        error={error}
        hints={[
          ["Enter", t("ui.next")],
          ["Esc", t("ui.back")],
        ]}
        onSubmit={(value) => {
          const baseUrl = value.trim();
          if (!/^https?:\/\//i.test(baseUrl)) {
            setError(t("err.baseUrlScheme"));
            return;
          }
          const next = { ...draft, baseUrl };
          setDraft(next);
          setError(null);
          setStep({ kind: "new-endpoint", field: "apiKey", draft: next });
        }}
        onCancel={() => {
          setError(null);
          setStep({ kind: "new-endpoint", field: "name", draft });
        }}
      />
    );
  }

  const guide = apiKeyGuide(draft.baseUrl);
  return (
    <PromptScreen
      key="new:apiKey"
      columns={cols}
      rows={rows}
      title={t("wiz.newEndpoint.apiKeyTitle")}
      details={[
        t("wiz.apiKey.endpointLine", { name: draft.name, url: draft.baseUrl }),
        t("wiz.newEndpoint.apiKeyOptional"),
        guide.url ? t("wiz.apiKey.guideUrl", { vendor: guide.vendor, url: guide.url }) : undefined,
      ].filter((line): line is string => Boolean(line))}
      mask
      error={error}
      hints={[
        ["Enter", t("wiz.newEndpoint.save")],
        ["Tab", t("ui.plainOrMasked")],
        ["Esc", t("ui.back")],
      ]}
      onSubmit={(value) => {
        const apiKey = value.trim();
        const id = uniqueEndpointId(config, draft.name);
        // 上手那一条链（`onboarding`）不能停在这一笔上：这一家还没有模型，回到清单仍是空的。
        // 接着问那一条模型，问完再回清单；这两笔之间不关屏（`engine.ts` 的 `runWrite`）
        const after: WizardStep =
          props.onboarding === true ? { kind: "new-model", endpointId: id } : { kind: "endpoints" };
        void runWrite(
          () =>
            addEndpoint(
              {
                id,
                name: draft.name,
                baseUrl: draft.baseUrl,
                apiKey,
              },
              t("wiz.newEndpoint.created", {
                name: draft.name,
                id,
                suffix: apiKey ? "" : t("wiz.newEndpoint.keyPending"),
              }),
            ),
          after,
        );
      }}
      onCancel={() => {
        setError(null);
        setStep({ kind: "new-endpoint", field: "baseUrl", draft });
      }}
    />
  );
}
