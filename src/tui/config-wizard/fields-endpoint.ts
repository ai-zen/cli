import type { EndpointDefinition } from "../../config.js";
import { maskSecret } from "../../config-editor.js";
import { t } from "../../i18n/index.js";
import type { DetailField } from "./detail.js";
import type { FieldContext } from "./fields-kit.js";
import type { EndpointChange } from "./types.js";

export function buildEndpointFields(
  ctx: FieldContext,
  endpoint: EndpointDefinition,
): DetailField[] {
  const name = endpoint.name || endpoint.id;
  const save = (change: EndpointChange, label: string) =>
    ctx.writers.updateEndpoint(endpoint.id, change, t("wiz.endpointUpdated", { name, label }));
  return [
    ctx.nameField(endpoint.id, endpoint.name, (next, label) => save({ name: next }, label)),
    ctx.textField({
      key: "base_url",
      label: "Base URL",
      value: endpoint.base_url ?? "",
      initial: endpoint.base_url ?? "",
      commit: (raw) =>
        /^https?:\/\//i.test(raw) ? save({ base_url: raw }, "Base URL") : t("err.baseUrlScheme"),
    }),
    {
      key: "api_key",
      label: "API Key",
      kind: "secret",
      value: endpoint.api_key ? maskSecret(endpoint.api_key) : t("wiz.endpoint.noKey"),
      initial: "",
      commit: (raw) => (raw ? save({ api_key: raw }, "API Key") : null),
    },
    ctx.descriptionField(endpoint.description, (raw) =>
      save({ description: raw }, t("field.description")),
    ),
  ];
}
