import { ReactNode } from "react";
import { SelectItem } from "../components.js";
import { maskSecret, modelsUsingEndpoint } from "../../config-editor.js";
import { NEW_ENDPOINT } from "./types.js";
import { WizardContext } from "./engine.js";
import { ListStep } from "../list.js";
import { DetailStep } from "./detail.js";
import { t } from "../../i18n/index.js";

export function renderEndpointsStep(ctx: WizardContext): ReactNode {
  const { config, notice, activeStep, go, deleteEndpoint, endpointFields, cols, rows } = ctx;

  if (activeStep.kind === "endpoints") {
    const items: SelectItem<string>[] = [
      {
        label: t("wiz.endpoints.newItem"),
        value: NEW_ENDPOINT,
        hint: t("wiz.endpoints.newItemHint"),
      },
      ...config.endpoints.map((endpoint) => ({
        label: endpoint.name || endpoint.id,
        value: endpoint.id,
        hint: `${endpoint.api_key ? maskSecret(endpoint.api_key) : t("wiz.endpoint.noKey")} · ${endpoint.base_url}`,
      })),
    ];
    return (
      <ListStep
        columns={cols}
        rows={rows}
        title={t("wiz.menu.endpoints")}
        subtitle={t("wiz.endpoints.subtitle", { n: config.endpoints.length })}
        items={items}
        onPick={(value) =>
          value === NEW_ENDPOINT
            ? go({ kind: "new-endpoint", field: "name", draft: ctx.draft })
            : go({ kind: "endpoint", endpoint_id: value })
        }
        onCancel={() => go({ kind: "menu" })}
      />
    );
  }

  if (activeStep.kind === "endpoint") {
    const endpoint = config.endpoints.find((item) => item.id === activeStep.endpoint_id)!;
    const name = endpoint.name || endpoint.id;
    const hangingModels = modelsUsingEndpoint(config, endpoint.id);
    const hangingImageModels = (config.image_models ?? []).filter(
      (model) => model.endpoint_id === endpoint.id,
    );
    const modelCount = hangingModels.length;
    const deleteCost = [
      ...(modelCount > 0
        ? [
            t("wiz.endpoints.deleteCostModels", {
              n: modelCount,
              names: hangingModels.map((model) => model.id).join(t("common.listSep")),
            }),
          ]
        : []),
      ...(hangingImageModels.length > 0
        ? [
            t("wiz.endpoints.deleteCostImageModels", {
              n: hangingImageModels.length,
              names: hangingImageModels.map((model) => model.id).join(t("common.listSep")),
            }),
          ]
        : []),
      ...(modelCount === 0 && hangingImageModels.length === 0
        ? [t("wiz.endpoints.deleteCostNone")]
        : []),
    ];
    return (
      <DetailStep
        columns={cols}
        rows={rows}
        title={t("wiz.endpoints.detailTitle", { name })}
        details={[
          t("wiz.endpoints.detailLine", {
            id: endpoint.id,
            refs: modelCount > 0 ? t("wiz.endpoints.refSuffix", { n: modelCount }) : "",
          }),
          t("wiz.endpoints.moveHint"),
        ]}
        fields={endpointFields(endpoint)}
        notice={notice}
        actions={[
          {
            label: t("wiz.endpoints.delete"),
            danger: true,
            cost: deleteCost,
            run: async () => {
              const failure = await deleteEndpoint(
                endpoint.id,
                t("wiz.endpoints.deleted", { name }),
              );
              if (!failure) go({ kind: "endpoints" });
              return failure;
            },
          },
        ]}
        onBack={() => go({ kind: "endpoints" })}
      />
    );
  }

  return null;
}
