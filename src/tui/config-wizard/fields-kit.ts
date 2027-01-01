import type { AppConfig } from "../../config.js";
import { findEndpoint } from "../../config-editor.js";
import { t } from "../../i18n/index.js";
import type { DetailField } from "./detail.js";
import type {
  AgentChange,
  EndpointChange,
  ImageModelChange,
  ModelChange,
  WizardStep,
} from "./types.js";
import type { McpEditableScope, McpServerDefinition } from "../../config.js";

export interface FieldWriters {
  updateEndpoint: (id: string, change: EndpointChange, message: string) => Promise<string | null>;
  updateModel: (id: string, change: ModelChange, message: string) => Promise<string | null>;
  updateImageModel: (
    id: string,
    change: ImageModelChange,
    message: string,
  ) => Promise<string | null>;
  updateAgent: (agent_id: string, change: AgentChange, message: string) => Promise<string | null>;
  setAgentModel: (agent_id: string, model_id: string, message: string) => Promise<string | null>;
  setAgentThinking: (
    agent_id: string,
    change: AgentChange,
    message: string,
  ) => Promise<string | null>;
  saveMcp: (
    scope: McpEditableScope,
    server: McpServerDefinition,
    message: string,
    previousName?: string,
  ) => Promise<string | null>;
}

interface FieldBuilderDeps {
  config: AppConfig;
  writers: FieldWriters;
  go: (next: WizardStep) => void;
}

export interface FieldContext extends FieldBuilderDeps {
  nameField: (
    id: string,
    name: string | undefined,
    save: (name: string, label: string) => string | null | Promise<string | null>,
  ) => DetailField;
  endpointIdField: (
    current_endpoint_id: string | undefined,
    save: (endpoint_id: string, label: string) => string | null | Promise<string | null>,
  ) => DetailField;
  textField: (spec: {
    key: string;
    label: string;
    value: string;
    initial: string;
    commit: (raw: string) => string | null | Promise<string | null>;
    confirm?: DetailField["confirm"];
  }) => DetailField;
  descriptionField: (
    description: string | undefined,
    commit: (raw: string) => string | null | Promise<string | null>,
  ) => DetailField;
  readOnlyFields: (fields: DetailField[]) => DetailField[];
}

export function createFieldContext(deps: FieldBuilderDeps): FieldContext {
  const { config } = deps;

  const nameField: FieldContext["nameField"] = (id, name, save) => ({
    key: "name",
    label: t("field.name"),
    kind: "text",
    value: name || id,
    initial: name,
    commit: (raw) => (raw.trim() ? save(raw.trim(), t("field.name")) : t("err.nameRequired")),
  });

  const endpointIdField: FieldContext["endpointIdField"] = (current_endpoint_id, save) => ({
    key: "endpoint_id",
    label: t("field.endpoint"),
    kind: "enum",
    value:
      findEndpoint(config, current_endpoint_id)?.name ??
      current_endpoint_id ??
      t("common.unsetPlain"),
    options: config.endpoints.map((endpoint) => ({
      label: endpoint.name || endpoint.id,
      value: endpoint.id,
    })),
    commit: (raw) => (raw === current_endpoint_id ? null : save(raw, t("field.endpoint"))),
  });

  const textField: FieldContext["textField"] = (spec) => ({
    key: spec.key,
    label: spec.label,
    kind: "text",
    value: spec.value,
    initial: spec.initial,
    commit: spec.commit,
    ...(spec.confirm === undefined ? {} : { confirm: spec.confirm }),
  });

  const descriptionField: FieldContext["descriptionField"] = (description, commit) =>
    textField({
      key: "description",
      label: t("field.description"),
      value: description ?? t("common.empty"),
      initial: description ?? "",
      commit,
    });

  const readOnlyFields: FieldContext["readOnlyFields"] = (fields) =>
    fields.map((field) => ({
      key: field.key,
      label: field.label,
      kind: field.kind,
      value: field.value,
      readOnly: true,
    }));

  return {
    ...deps,
    nameField,
    endpointIdField,
    textField,
    descriptionField,
    readOnlyFields,
  };
}
