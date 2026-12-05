import type { McpEditableScope } from "../config.js";

export interface SelectItem<T> {
  label: string;
  value: T;
  hint?: string;
  icon?: string;
}

export type WizardEntryStep =
  | { kind: "menu" }
  | { kind: "mcp"; scope: McpEditableScope }
  | { kind: "edit"; field: "apiKey"; endpointId: string };
