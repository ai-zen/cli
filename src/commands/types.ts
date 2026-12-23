import type { HostHandles } from "../server-client/index.js";
import type { McpEditableScope } from "../config.js";
import type { SessionState } from "../session.js";

export interface SelectItem<T> {
  label: string;
  value: T;
  hint?: string;
  icon?: string;
  description?: string;
}

export interface PickOptions {
  initialValue?: string;
}

export type WizardEntryStep =
  | { kind: "menu" }
  | { kind: "mcp"; scope: McpEditableScope }
  | { kind: "edit"; field: "apiKey"; endpointId: string };

export type CommandClient = HostHandles["client"];

export interface CommandLiveSession {
  readonly sessionId: string;
  readonly name: string;
  readonly state: SessionState | null;
  readonly alive: boolean | null;
  readonly phaseText: string | null;
  readonly inboxPending: number;
}
