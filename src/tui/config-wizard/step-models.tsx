import { ReactNode } from "react";
import { SelectItem } from "../components.js";
import {
  endpointKeyState,
  findEndpoint,
  uniqueImageModelId,
  uniqueModelId,
} from "../../config-editor.js";
import { NEW_MODEL, NEW_IMAGE_MODEL } from "./types.js";
import type { WizardStep } from "./types.js";
import { WizardContext } from "./engine.js";
import { ListStep } from "../list.js";
import { DetailAction, DetailStep } from "./detail.js";
import { isCatalogEndpoint, isFactoryImageModel } from "./factory.js";
import { familyNames } from "@ai-zen/agents-sdk";
import type { ImageModelDefinition, ModelDefinition } from "../../config.js";
import { PromptScreen } from "../prompt.js";
import { t } from "../../i18n/index.js";

function kindLabel(catalog: boolean): string {
  return catalog ? t("wiz.kind.factory") : t("wiz.kind.custom");
}

function imageKindLabel(model: ImageModelDefinition): string {
  const managed = model.custom !== true && isFactoryImageModel(model.id);
  return managed ? t("wiz.kind.factory") : t("wiz.kind.custom");
}

function backToEndpoint(model: ModelDefinition): WizardStep {
  return model.endpoint_id === undefined
    ? { kind: "models" }
    : { kind: "models-of-endpoint", endpoint_id: model.endpoint_id };
}

export function renderModelsStep(ctx: WizardContext): ReactNode {
  const {
    config,
    error,
    notice,
    activeStep,
    go,
    createModel,
    deleteModel,
    resetModel,
    createImageModel,
    deleteImageModel,
    resetImageModel,
    setError,
    modelFields,
    imageModelFields,
    cols,
    rows,
    props,
  } = ctx;
  const image_models = config.image_models ?? [];

  if (activeStep.kind === "models") {
    const noKey = config.models.filter((model) => !endpointKeyState(config, model).ready).length;
    const items: SelectItem<string>[] = config.endpoints.map((endpoint) => {
      const models = config.models.filter((model) => model.endpoint_id === endpoint.id);
      return {
        label: endpoint.name || endpoint.id,
        value: endpoint.id,
        hint:
          models.length === 0
            ? t("wiz.models.endpointEmpty")
            : t("wiz.models.endpointHint", {
                n: models.length,
                state: endpoint.api_key ? "" : ` · ${t("wiz.models.keyMissing")}`,
              }),
      };
    });
    return (
      <ListStep
        columns={cols}
        rows={rows}
        title={t("wiz.menu.models")}
        subtitle={
          noKey > 0
            ? t("wiz.menu.modelsSummary", { n: config.models.length, noKey })
            : t("wiz.models.subtitle", { n: config.models.length })
        }
        items={items}
        onPick={(endpoint_id) => go({ kind: "models-of-endpoint", endpoint_id })}
        onCancel={() => go({ kind: "menu" })}
      />
    );
  }

  if (activeStep.kind === "models-of-endpoint") {
    const endpoint = config.endpoints.find((item) => item.id === activeStep.endpoint_id);
    if (!endpoint) {
      go({ kind: "models" });
      return null;
    }
    const name = endpoint.name || endpoint.id;
    const models = config.models.filter((model) => model.endpoint_id === endpoint.id);
    const catalog = isCatalogEndpoint(endpoint.id);
    const items: SelectItem<string>[] = [
      ...(catalog
        ? []
        : [
            { label: t("wiz.models.newItem"), value: NEW_MODEL, hint: t("wiz.models.newItemHint") },
          ]),
      ...models.map((model) => ({
        label: model.name || model.id,
        value: model.id,
        hint: t("wiz.modelItem.hint", {
          endpoint: name,
          kind: kindLabel(isCatalogEndpoint(model.endpoint_id)),
          vision: model.vision ? t("wiz.modelKind.visionSuffix") : "",
          state: endpointKeyState(config, model).ready ? "" : ` · ${t("wiz.models.keyMissing")}`,
        }),
      })),
    ];
    return (
      <ListStep
        columns={cols}
        rows={rows}
        title={t("wiz.models.ofEndpoint", { endpoint: name })}
        subtitle={
          catalog
            ? t("wiz.models.ofEndpointCatalog", { n: models.length })
            : models.length === 0
              ? t("wiz.models.ofEndpointEmpty")
              : t("wiz.models.ofEndpointSubtitle", { n: models.length })
        }
        items={items}
        onPick={(value) =>
          value === NEW_MODEL
            ? go({ kind: "new-model", endpoint_id: endpoint.id })
            : go({ kind: "model", model_id: value })
        }
        onCancel={() => go({ kind: "models" })}
      />
    );
  }

  if (activeStep.kind === "model") {
    const model = config.models.find((item) => item.id === activeStep.model_id)!;
    const name = model.name || model.id;
    const key = endpointKeyState(config, model);
    const remaining = config.models.filter((item) => item.id !== model.id);
    const replacement = remaining.find((item) => item.endpoint_id === model.endpoint_id);
    const defaultSlots: { label: string; value: string | null }[] = [
      { label: t("wiz.slot.fallbackModel"), value: config.default_model },
      { label: t("wiz.slot.migrationModel"), value: config.default_migration_model },
      { label: t("wiz.slot.naming_model"), value: config.naming_model },
    ];
    const affected = defaultSlots.filter((slot) => slot.value === model.id);
    const deleteCost = [
      ...affected.map((slot) =>
        replacement
          ? t("wiz.models.deleteCostRedirect", {
              slot: slot.label,
              target: replacement.name || replacement.id,
            })
          : t("wiz.models.deleteCostCleared", { slot: slot.label }),
      ),
      ...(affected.length === 0 ? [t("wiz.models.deleteCostNone")] : []),
    ];
    const catalogModel = isCatalogEndpoint(model.endpoint_id);
    const actions: DetailAction[] = [
      ...(catalogModel
        ? []
        : [
            {
              label: t("wiz.models.restore"),
              run: async () => resetModel(model.id, t("wiz.models.restored", { name })),
            },
            {
              label: t("wiz.models.delete"),
              danger: true,
              cost: deleteCost,
              run: async () => {
                const failure = await deleteModel(model.id, t("wiz.models.deleted", { name }));
                if (!failure) go(backToEndpoint(model));
                return failure;
              },
            },
          ]),
    ];
    return (
      <DetailStep
        columns={cols}
        rows={rows}
        title={t("wiz.models.detailTitle", { name })}
        details={[
          t("wiz.models.detailLine", {
            id: model.id,
            kind: kindLabel(isCatalogEndpoint(model.endpoint_id)),
          }),
          ...(catalogModel ? [t("wiz.models.detailCatalogNote")] : []),
          ...(key.ready
            ? []
            : [
                t("wiz.model.endpointNoKey", {
                  endpoint: key.endpointName ?? model.endpoint_id ?? t("common.unsetPlain"),
                }),
              ]),
          t("wiz.detail.moveHint"),
        ]}
        fields={modelFields(model)}
        notice={notice}
        actions={actions}
        onBack={() => go(backToEndpoint(model))}
      />
    );
  }

  if (activeStep.kind === "image-models") {
    const items: SelectItem<string>[] = [
      {
        label: t("wiz.image_models.newItem"),
        value: NEW_IMAGE_MODEL,
        hint: t("wiz.models.newItemHint"),
      },
      ...image_models.map((model) => ({
        label: model.name || model.id,
        value: model.id,
        hint: t("wiz.modelItem.hint", {
          endpoint:
            findEndpoint(config, model.endpoint_id)?.name ??
            model.endpoint_id ??
            t("common.unsetPlain"),
          kind: kindLabel(isCatalogEndpoint(model.endpoint_id)),
          vision: "",
          state: "",
        }),
      })),
    ];
    return (
      <ListStep
        columns={cols}
        rows={rows}
        title={t("wiz.menu.image_models")}
        subtitle={t("wiz.image_models.subtitle", { n: image_models.length })}
        items={items}
        onPick={(value) =>
          value === NEW_IMAGE_MODEL
            ? go({ kind: "new-image-model" })
            : go({ kind: "image-model", model_id: value })
        }
        onCancel={() => go({ kind: "menu" })}
      />
    );
  }

  if (activeStep.kind === "image-model") {
    const model = image_models.find((item) => item.id === activeStep.model_id)!;
    const name = model.name || model.id;
    const remaining = image_models.filter((item) => item.id !== model.id);
    const replacement = remaining.find((item) => item.endpoint_id === model.endpoint_id);
    const deleteCost =
      config.default_image_model !== model.id
        ? [t("wiz.image_models.deleteCostNone")]
        : [
            replacement
              ? t("wiz.image_models.deleteCostRedirect", {
                  target: replacement.name || replacement.id,
                })
              : t("wiz.image_models.deleteCostCleared"),
          ];
    return (
      <DetailStep
        columns={cols}
        rows={rows}
        title={t("wiz.image_models.detailTitle", { name })}
        details={[
          t("wiz.models.detailLine", { id: model.id, kind: imageKindLabel(model) }),
          t("wiz.detail.moveHint"),
        ]}
        fields={imageModelFields(model)}
        notice={notice}
        actions={[
          ...(image_models.some((item) => item.id === model.id) && isFactoryImageModel(model.id)
            ? [
                {
                  label: t("wiz.image_models.restore"),
                  run: async () => {
                    const failure = await resetImageModel(
                      model.id,
                      t("wiz.image_models.restored", { name }),
                    );
                    return failure;
                  },
                },
              ]
            : []),
          ...(imageKindLabel(model) === t("wiz.kind.factory")
            ? []
            : [
                {
                  label: t("wiz.image_models.delete"),
                  danger: true,
                  cost: deleteCost,
                  run: async () => {
                    const failure = await deleteImageModel(
                      model.id,
                      t("wiz.image_models.deleted", { name }),
                    );
                    if (!failure) go({ kind: "image-models" });
                    return failure;
                  },
                },
              ]),
        ]}
        onBack={() => go({ kind: "image-models" })}
      />
    );
  }

  if (activeStep.kind === "new-model") {
    const endpoint = config.endpoints.find((item) => item.id === activeStep.endpoint_id);
    return (
      <PromptScreen
        key="new:model"
        columns={cols}
        rows={rows}
        title={t("wiz.models.createTitle")}
        details={[
          t("wiz.models.createDesc", { example: "My GPT" }),
          endpoint
            ? t("wiz.models.defaultEndpoint", { endpoint: endpoint.name || endpoint.id })
            : t("wiz.models.noEndpoint"),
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
          if (!endpoint) {
            setError(t("err.noEndpoint"));
            return;
          }
          go({ kind: "new-model-family", endpoint_id: endpoint.id, name });
        }}
        onCancel={() => go({ kind: "models-of-endpoint", endpoint_id: activeStep.endpoint_id })}
      />
    );
  }

  if (activeStep.kind === "new-model-family") {
    const endpoint = config.endpoints.find((item) => item.id === activeStep.endpoint_id);
    return (
      <PromptScreen
        key="new:model-family"
        columns={cols}
        rows={rows}
        title={t("wiz.models.familyTitle")}
        details={[
          t("wiz.models.familyDesc", { families: familyNames().join(" / ") }),
          endpoint
            ? t("wiz.models.defaultEndpoint", { endpoint: endpoint.name || endpoint.id })
            : t("wiz.models.noEndpoint"),
        ]}
        error={error}
        hints={[
          ["Enter", t("wiz.createAndEdit")],
          ["Esc", t("ui.back")],
        ]}
        onSubmit={(value) => {
          const family = value.trim();
          if (!family) {
            setError(t("err.nameRequired"));
            return;
          }
          const id = uniqueModelId(config, activeStep.name);
          void (async () => {
            const failure = await createModel(
              {
                id,
                name: activeStep.name,
                endpoint_id: activeStep.endpoint_id,
                family,
                ...(props.onboarding === true ? { primary: true } : {}),
              },
              t("wiz.models.created", { name: activeStep.name, id }),
            );
            if (failure) {
              setError(failure);
              return;
            }
            go(
              props.onboarding === true ? { kind: "onboarding" } : { kind: "model", model_id: id },
            );
          })();
        }}
        onCancel={() => go({ kind: "models-of-endpoint", endpoint_id: activeStep.endpoint_id })}
      />
    );
  }

  if (activeStep.kind === "new-image-model") {
    const endpoint = config.endpoints[0];
    return (
      <PromptScreen
        key="new:image-model"
        columns={cols}
        rows={rows}
        title={t("wiz.image_models.createTitle")}
        details={[
          t("wiz.models.createDesc", { example: "My Image" }),
          endpoint
            ? t("wiz.models.defaultEndpoint", { endpoint: endpoint.name || endpoint.id })
            : t("wiz.models.noEndpoint"),
          t("wiz.image_models.modelNameHint"),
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
          if (!endpoint) {
            setError(t("err.noEndpoint"));
            return;
          }
          const id = uniqueImageModelId(config, name);
          void (async () => {
            const failure = await createImageModel(
              { id, name, endpoint_id: endpoint.id, model_name: name },
              t("wiz.image_models.created", { name, id }),
            );
            if (failure) {
              setError(failure);
              return;
            }
            go({ kind: "image-model", model_id: id });
          })();
        }}
        onCancel={() => go({ kind: "image-models" })}
      />
    );
  }

  return null;
}
