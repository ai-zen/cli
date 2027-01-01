import type { useApp } from "ink";
import type { AgentNS } from "@ai-zen/agents-core";
import type { HostHandles } from "../../../server-client/index.js";
import type { CommandClient } from "../../../commands/types.js";
import type { SessionRegistry } from "../../../sessions-registry.js";
import type { ClipboardImage, readClipboardImage, readClipboardText } from "../../../clipboard.js";
import type { OpenFileResult } from "../../../system-editor.js";
import type { CommandExitValue } from "../../../commands/handlers.js";
import type { MessageViewMode } from "../messages-view.js";
import type { useChatOverlays } from "../use-overlays.js";
import type { useWizardHost } from "../use-wizard-host.js";

export interface ChatDeps {
  connection: HostHandles;
  commandApi: CommandClient;
  sessions: SessionRegistry;
  logger: (line: string) => void;
  readClipboardImage: typeof readClipboardImage;
  readClipboardText: typeof readClipboardText;
  openPath: (file: string) => Promise<OpenFileResult>;
  writeTempImage: (base64: string, mime: string) => Promise<string>;
  ringBell: () => void;
}

type ChatDepsInput = Pick<ChatDeps, "connection" | "commandApi" | "sessions" | "logger"> &
  Partial<Omit<ChatDeps, "connection" | "commandApi" | "sessions" | "logger">>;

export interface ChatExitValue extends CommandExitValue {
  readonly messages?: readonly AgentNS.Message[];
  readonly view_mode?: MessageViewMode;
  readonly reconnectHost?: string;
}

export interface ChatScreenProps {
  agent_id?: string;
  deps: ChatDepsInput;
  workspace_id?: string;
  messages?: readonly AgentNS.Message[];
  session_id?: string;
  resume?: boolean;
  initialInput?: string;
  initialAssetIds?: readonly string[];
  initialPrompt?: string;
  initialNotice?: string;
  bootError?: string;
  initialViewMode?: MessageViewMode;
}

type ChatOverlays = ReturnType<typeof useChatOverlays>;
type WizardHostState = ReturnType<typeof useWizardHost>;
type AppControls = ReturnType<typeof useApp>;
type PendingUser = { text: string; base: number; images?: readonly ClipboardImage[] };
type PendingAssistant = { base: readonly string[]; armed: boolean };

export type { ChatOverlays, WizardHostState, AppControls, PendingUser, PendingAssistant };
