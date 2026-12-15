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
import { ListStep } from "./list.js";
import { DetailAction, DetailStep } from "./detail.js";
import { isCatalogEndpoint, isFactoryImageModel } from "./factory.js";
import { familyNames } from "@ai-zen/agents-sdk";
import type { ImageModelDefinition, ModelDefinition } from "../../config.js";
import { PromptScreen } from "./prompt.js";
import { t } from "../../i18n/index.js";

function kindLabel(catalog: boolean): string {
  return catalog ? t("wiz.kind.factory") : t("wiz.kind.custom");
}

function imageKindLabel(model: ImageModelDefinition): string {
  // 归属看行（`custom`）与出厂清单：出厂那几条不许删（宿主那一侧拒的就是它）
  const managed = model.custom !== true && isFactoryImageModel(model.id);
  return managed ? t("wiz.kind.factory") : t("wiz.kind.custom");
}

/**
 * 「回到这条模型所在的端点那一屏」。
 *
 * 线上那一格可以缺（手写的 config.json 可以不给 `endpointId`，宿主那一侧按空处理）：缺了就回端点
 * 那一级 —— 没有「它所在的端点」这一屏可回。
 */
function backToEndpoint(model: ModelDefinition): WizardStep {
  return model.endpointId === undefined
    ? { kind: "models" }
    : { kind: "models-of-endpoint", endpointId: model.endpointId };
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
  const imageModels = config.imageModels ?? [];

  if (activeStep.kind === "models") {
    const noKey = config.models.filter((model) => !endpointKeyState(config, model).ready).length;
    const items: SelectItem<string>[] = config.endpoints.map((endpoint) => {
      const models = config.models.filter((model) => model.endpointId === endpoint.id);
      return {
        label: endpoint.name || endpoint.id,
        value: endpoint.id,
        hint:
          models.length === 0
            ? t("wiz.models.endpointEmpty")
            : t("wiz.models.endpointHint", {
                n: models.length,
                state: endpoint.apiKey ? "" : ` · ${t("wiz.defaults.missingKey")}`,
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
        onPick={(endpointId) => go({ kind: "models-of-endpoint", endpointId })}
        onCancel={() => go({ kind: "menu" })}
      />
    );
  }

  if (activeStep.kind === "models-of-endpoint") {
    const endpoint = config.endpoints.find((item) => item.id === activeStep.endpointId);
    if (!endpoint) {
      go({ kind: "models" });
      return null;
    }
    const name = endpoint.name || endpoint.id;
    const models = config.models.filter((model) => model.endpointId === endpoint.id);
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
          kind: kindLabel(isCatalogEndpoint(model.endpointId)),
          vision: model.vision ? t("wiz.modelKind.visionSuffix") : "",
          state: endpointKeyState(config, model).ready ? "" : ` · ${t("wiz.defaults.missingKey")}`,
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
            ? go({ kind: "new-model", endpointId: endpoint.id })
            : go({ kind: "model", modelId: value })
        }
        onCancel={() => go({ kind: "models" })}
      />
    );
  }

  if (activeStep.kind === "model") {
    const model = config.models.find((item) => item.id === activeStep.modelId)!;
    const name = model.name || model.id;
    const key = endpointKeyState(config, model);
    const remaining = config.models.filter((item) => item.id !== model.id);
    const replacement = remaining.find((item) => item.endpointId === model.endpointId);
    const defaultSlots: { label: string; value: string | undefined }[] = [
      { label: t("wiz.defaults.fallbackModel"), value: config.defaultModel },
      { label: t("wiz.defaults.migrationModel"), value: config.defaultMigrationModel },
      { label: t("wiz.defaults.namingModel"), value: config.namingModel },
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
    const catalogModel = isCatalogEndpoint(model.endpointId);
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
            kind: kindLabel(isCatalogEndpoint(model.endpointId)),
          }),
          ...(catalogModel ? [t("wiz.models.detailCatalogNote")] : []),
          ...(key.ready
            ? []
            : [
                t("wiz.model.endpointNoKey", {
                  endpoint: key.endpointName ?? model.endpointId ?? t("common.unsetPlain"),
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
        label: t("wiz.imageModels.newItem"),
        value: NEW_IMAGE_MODEL,
        hint: t("wiz.models.newItemHint"),
      },
      ...imageModels.map((model) => ({
        label: model.name || model.id,
        value: model.id,
        hint: t("wiz.modelItem.hint", {
          endpoint:
            findEndpoint(config, model.endpointId)?.name ??
            model.endpointId ??
            t("common.unsetPlain"),
          kind: kindLabel(isCatalogEndpoint(model.endpointId)),
          vision: "",
          state: "",
        }),
      })),
    ];
    return (
      <ListStep
        columns={cols}
        rows={rows}
        title={t("wiz.menu.imageModels")}
        subtitle={t("wiz.imageModels.subtitle", { n: imageModels.length })}
        items={items}
        onPick={(value) =>
          value === NEW_IMAGE_MODEL
            ? go({ kind: "new-image-model" })
            : go({ kind: "image-model", modelId: value })
        }
        onCancel={() => go({ kind: "menu" })}
      />
    );
  }

  if (activeStep.kind === "image-model") {
    const model = imageModels.find((item) => item.id === activeStep.modelId)!;
    const name = model.name || model.id;
    const remaining = imageModels.filter((item) => item.id !== model.id);
    const replacement = remaining.find((item) => item.endpointId === model.endpointId);
    const deleteCost =
      config.defaultImageModel !== model.id
        ? [t("wiz.imageModels.deleteCostNone")]
        : [
            replacement
              ? t("wiz.imageModels.deleteCostRedirect", {
                  target: replacement.name || replacement.id,
                })
              : t("wiz.imageModels.deleteCostCleared"),
          ];
    return (
      <DetailStep
        columns={cols}
        rows={rows}
        title={t("wiz.imageModels.detailTitle", { name })}
        details={[
          t("wiz.models.detailLine", { id: model.id, kind: imageKindLabel(model) }),
          t("wiz.detail.moveHint"),
        ]}
        fields={imageModelFields(model)}
        notice={notice}
        actions={[
          ...(imageModels.some((item) => item.id === model.id) && isFactoryImageModel(model.id)
            ? [
                {
                  label: t("wiz.imageModels.restore"),
                  run: async () => {
                    const failure = await resetImageModel(
                      model.id,
                      t("wiz.imageModels.restored", { name }),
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
                  label: t("wiz.imageModels.delete"),
                  danger: true,
                  cost: deleteCost,
                  run: async () => {
                    const failure = await deleteImageModel(
                      model.id,
                      t("wiz.imageModels.deleted", { name }),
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
    const endpoint = config.endpoints.find((item) => item.id === activeStep.endpointId);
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
          go({ kind: "new-model-family", endpointId: endpoint.id, name });
        }}
        onCancel={() => go({ kind: "models-of-endpoint", endpointId: activeStep.endpointId })}
      />
    );
  }

  if (activeStep.kind === "new-model-family") {
    const endpoint = config.endpoints.find((item) => item.id === activeStep.endpointId);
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
                endpointId: activeStep.endpointId,
                family,
                // 上手那一条链里这一条就是那家的第一台：标成首要模型，回到清单选它那一下才落得
                // 下默认项（`primaryModelOf` 看的就是这一位）
                ...(props.onboarding === true ? { primary: true } : {}),
              },
              t("wiz.models.created", { name: activeStep.name, id }),
            );
            if (failure) {
              setError(failure);
              return;
            }
            // 上手那一条链回清单（那一家现在有模型了，清单上才看得见它）；配置中心照旧进详情屏
            go(props.onboarding === true ? { kind: "onboarding" } : { kind: "model", modelId: id });
          })();
        }}
        onCancel={() => go({ kind: "models-of-endpoint", endpointId: activeStep.endpointId })}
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
        title={t("wiz.imageModels.createTitle")}
        details={[
          t("wiz.models.createDesc", { example: "My Image" }),
          endpoint
            ? t("wiz.models.defaultEndpoint", { endpoint: endpoint.name || endpoint.id })
            : t("wiz.models.noEndpoint"),
          t("wiz.imageModels.modelNameHint"),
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
              { id, name, endpointId: endpoint.id, modelName: name },
              t("wiz.imageModels.created", { name, id }),
            );
            if (failure) {
              setError(failure);
              return;
            }
            go({ kind: "image-model", modelId: id });
          })();
        }}
        onCancel={() => go({ kind: "image-models" })}
      />
    );
  }

  return null;
}
