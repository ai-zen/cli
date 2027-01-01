import type { ImageModelDefinition, ModelDefinition } from "../../config.js";
import { levelsOf } from "../../reasoning-effort.js";
import { t } from "../../i18n/index.js";
import type { DetailField } from "./detail.js";
import { isCatalogEndpoint } from "./factory.js";
import type { FieldContext } from "./fields-kit.js";
import type { ImageModelChange, ModelChange } from "./types.js";

export function buildModelFields(ctx: FieldContext, model: ModelDefinition): DetailField[] {
  const name = model.name || model.id;
  const save = (change: ModelChange, label: string) =>
    ctx.writers.updateModel(model.id, change, t("wiz.modelUpdated", { name, label }));
  const levels = levelsOf(model);
  const presetValue = levels.length
    ? t("wiz.presetLevels", {
        name: model.family ?? t("common.unsetPlain"),
        levels: levels.join(" / "),
      })
    : t("common.notAdjustable");
  const fields: DetailField[] = [
    ctx.nameField(model.id, model.name, (next, label) => save({ name: next }, label)),
    ctx.endpointIdField(model.endpoint_id, (next, label) => save({ endpoint_id: next }, label)),
    ctx.textField({
      key: "model_name",
      label: t("field.model_name"),
      value: model.model_name ?? t("common.sameAsId"),
      initial: model.model_name ?? "",
      commit: (raw) => (raw ? save({ model_name: raw }, t("field.model_name")) : null),
    }),
    ctx.textField({
      key: "reasoning_levels",
      label: t("field.reasoningPreset"),
      value: presetValue,
      initial: "",
      commit: () => null,
    }),
    {
      key: "vision",
      label: t("field.vision"),
      kind: "bool",
      value: model.vision ? t("common.yes") : t("common.no"),
      toggle: () => save({ vision: model.vision !== true }, t("field.vision")),
    },
    ctx.descriptionField(model.description, (raw) =>
      save({ description: raw }, t("field.description")),
    ),
  ];
  return isCatalogEndpoint(model.endpoint_id) ? ctx.readOnlyFields(fields) : fields;
}

export function buildImageModelFields(
  ctx: FieldContext,
  model: ImageModelDefinition,
): DetailField[] {
  const name = model.name || model.id;
  const save = (change: ImageModelChange, label: string) =>
    ctx.writers.updateImageModel(model.id, change, t("wiz.imageModelUpdated", { name, label }));
  return [
    ctx.nameField(model.id, model.name, (next, label) => save({ name: next }, label)),
    ctx.endpointIdField(model.endpoint_id, (next, label) => save({ endpoint_id: next }, label)),
    ctx.textField({
      key: "model_name",
      label: t("field.model_name"),
      value: model.model_name ?? t("common.empty"),
      initial: model.model_name ?? "",
      commit: (raw) =>
        raw.trim()
          ? save({ model_name: raw.trim() }, t("field.model_name"))
          : t("err.modelNameRequired"),
    }),
    ctx.textField({
      key: "default_size",
      label: t("field.size"),
      value: model.default_size ?? t("common.defaultInParens"),
      initial: model.default_size ?? "",
      commit: (raw) => save({ default_size: raw }, t("field.size")),
    }),
    ctx.textField({
      key: "default_quality",
      label: t("field.quality"),
      value: model.default_quality ?? t("common.defaultInParens"),
      initial: model.default_quality ?? "",
      commit: (raw) => save({ default_quality: raw }, t("field.quality")),
    }),
    ctx.descriptionField(model.description, (raw) =>
      save({ description: raw }, t("field.description")),
    ),
  ];
}
