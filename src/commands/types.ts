import type { HostHandles } from "../server-client/index.js";
import type { McpEditableScope } from "../config.js";
import type { SessionState } from "../session.js";

export interface SelectItem<T> {
  label: string;
  value: T;
  hint?: string;
  icon?: string;
  description?: string;
  /** 行首 1 列状态指示器的颜色；不给则列表不占这一列。 */
  tone?: string;
}

export interface PickOptions {
  initialValue?: string;
}

export type WizardEntryStep =
  | { kind: "menu" }
  | { kind: "mcp"; scope: McpEditableScope }
  | { kind: "edit"; field: "api_key"; endpoint_id: string };

export type CommandClient = HostHandles["client"];

export interface CommandLiveSession {
  readonly session_id: string;
  readonly name: string;
  readonly state: SessionState | null;
  readonly alive: boolean | null;
  readonly errored: boolean;
  readonly phaseText: string | null;
  readonly inboxPending: number;
}
