import type { AgentNS } from "@ai-zen/agents-core";
import type { HostClient, MirrorSessionRow, Unsubscribe } from "../server-client/index.js";
import type { StatusBlock } from "../status-blocks.js";
import type { ClipboardImage } from "../clipboard.js";
import type { RateSample } from "../session-rate.js";

export interface WorkspaceSnapshot {
  id: string;
  name: string;
  folder: { cwd: string; exists: boolean | null };
}

export type SessionSnapshot = MirrorSessionRow;
export type { MirrorSessionRow };

export interface ModelState {
  modelId: string | null;
  name: string;
  vision: boolean;
  source: "agent" | "session";
}

export interface AgentState {
  agentId: string;
  name: string | null;
  available: boolean | null;
}

export interface FolderFact {
  cwd: string;
  exists: boolean | null;
}

export interface ThinkingState {
  levels: string[];
  selected: string | null;
  source: "following_default" | "manual" | "custom" | "not_adjustable";
  params: Record<string, unknown>;
}

export type SessionActivity = "working" | "queued" | "idle";

export interface InboxItem {
  messageId: string;
  source: AgentNS.MessageSource;
  createdAt: string;
  priority: AgentNS.InboxEntry["priority"];
  preview: string;
}

export interface SubAgentFact {
  toolCallId: string;
  name: string;
  state: AgentNS.AgentState | "ended";
}

export type AttachmentLimits = { maxAssetBytes: number; maxAssetsPerMessage: number } | null;

export interface FileEntry {
  path: string;
  name: string;
  kind: "file" | "directory";
}

export interface WorkspaceFiles {
  state: "ready" | "scanning" | "unavailable";
  entries: FileEntry[];
}

export interface MessageInput {
  content: AgentNS.MessageContent;
  assetIds?: string[];
}

export type NoticeLevel = "info" | "success" | "warning" | "error";

export type NoticeTone = "info" | "warn" | "error";

export type NoticeOrigin = "log" | "app";

export interface NoticeView {
  id: string;
  level: NoticeLevel;
  code: string;
  message: string;
  durationMs: number | null;
  sessionId: string | null;
  createdAt: number;
}

export type HandoffMode = "self" | "summary";
export type HandoffThen = "document_only" | "new_session";

export type HandoffKind = "document" | "swap";

export interface ScopeReloadReport {
  total: number;
  refreshed: number;
  failed: readonly { cwd: string; reason: string }[];
}

export interface HostConnection {
  readonly api: HostClient["api"];
  subscribe(onEvent: (event: HostEvent) => void, onError?: (error: unknown) => void): Unsubscribe;
  reconnect(): Promise<void>;
  close(): Promise<void>;
  readonly language: string | undefined;
  open(sessionId: string): Promise<SessionMirrorLike>;
  resync(sessionId: string): Promise<SessionMirrorLike>;
  closeMirror(sessionId: string): void;
}

export interface SessionMirrorLike {
  readonly sessionId: string;
  readonly session: SessionSnapshot;
  readonly messages: readonly AgentNS.Message[];
  readonly roster: SubAgentFact[];
  readonly snapshot: () => MirrorSnapshotLike;
  subAgent(toolCallId: string): readonly AgentNS.Message[];
  apply(event: HostEvent): void;
}

export interface MirrorSnapshotLike {
  sessionId: string;
  session: SessionSnapshot;
  messages: AgentNS.Message[];
  subAgents: { toolCallId: string; messages: AgentNS.Message[] }[];
  status: SessionActivity | null;
  inputPaused: boolean | null;
  outputPaused: boolean | null;
  alive: boolean | null;
  handingOff: boolean;
  inbox: InboxItem[];
}

export type HostEvent = import("../server-client/index.js").HostEvent;

export interface ChatSessionLike {
  readonly agentId: string;
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly currentWorkspaceId: string;
  readonly name: string;
  readonly folder: FolderFact;
  readonly attachmentLimits: AttachmentLimits;
  readonly messages: AgentNS.Message[];
  readonly subAgents: readonly SubAgentFact[];

  readonly status: SessionActivity | null;
  readonly inputPaused: boolean | null;
  readonly outputPaused: boolean | null;
  readonly alive: boolean | null;
  readonly handoffSince: string | null;
  readonly openedMessageId: string | null;

  readonly blocks: readonly StatusBlock[];
  readonly model: ModelState;
  readonly modelId: string | null;
  readonly thinking: ThinkingState;
  readonly view: SessionSnapshot;
  readonly inbox: readonly InboxItem[];
  readonly inboxPending: number;
  readonly forms: readonly FormRequestView[];
  readonly rateSample: RateSample;

  send(
    input: string,
    images?: readonly ClipboardImage[],
    assetIds?: readonly string[],
  ): Promise<void>;
  wake(): Promise<void>;
  pauseInboxOutput(): Promise<void>;
  resumeInboxOutput(): Promise<void>;
  waitForReply(): Promise<void>;
  abort(): void;
  selectWorkspace(workspaceId: string): void;
  reload(): Promise<ScopeReloadReport>;
  updateModel(modelId: string | null): Promise<void>;
  rename(name: string): Promise<void>;
  updateThinkingLevel(level: string | null): Promise<void>;
  pin(pinned: boolean): Promise<void>;
  rewind(beforeMessageId: string): Promise<MessageInput>;
  handoff(options?: HandoffOptions): Promise<void>;
  listWorkspaceFiles(query?: string): Promise<WorkspaceFiles>;
  clearInbox(): Promise<number>;
  subAgentMessages(toolCallId: string): AgentNS.Message[];
  dispose(): void;
}

export interface FormRequestView {
  id: string;
  sessionId: string;
  message: string;
  requestedSchema: FormSchemaView;
  buttons?: readonly FormActionView[];
  blocking: boolean;
  createdAt: number;
}

export type FormActionView = "accept" | "decline" | "cancel";

export type FormFieldView =
  | {
      type: "string";
      title?: string;
      description?: string;
      default?: string;
      format?: "email" | "uri" | "date" | "date-time";
      minLength?: number;
      maxLength?: number;
      enum?: readonly string[];
      enumNames?: readonly string[];
    }
  | {
      type: "number" | "integer";
      title?: string;
      description?: string;
      default?: number;
      minimum?: number;
      maximum?: number;
    }
  | { type: "boolean"; title?: string; description?: string; default?: boolean }
  | {
      type: "array";
      title?: string;
      description?: string;
      items: { type: "string"; enum: readonly string[]; enumNames?: readonly string[] };
      default?: readonly string[];
      minItems?: number;
      maxItems?: number;
    };

export interface FormSchemaView {
  type: "object";
  properties: Readonly<Record<string, FormFieldView>>;
  required?: readonly string[];
}

export interface FormAnswerView {
  action: "accept" | "decline" | "cancel";
  content?: Record<string, unknown>;
}

export interface HandoffOptions {
  mode?: HandoffMode;
  kind?: HandoffKind;
  then?: HandoffThen;
}

export type CreateChatSession = (
  options: ChatSessionOptions,
  notifier: ChatSessionNotifier,
) => Promise<ChatSessionLike>;

export interface RemovedSession {
  sessionId: string;
  workspaceId: string;
}

export interface ChatSessionNotifier {
  onChange(immediate: boolean): void;
  onNotice(text: string, tone: NoticeTone, origin?: NoticeOrigin): void;
  onRemoved?(removed: RemovedSession): void;
}

export interface ChatSessionOptions {
  agentId?: string;
  sessionId?: string;
  workspaceId?: string;
  resume?: boolean;
  remember?: boolean;
  onForm?: (request: FormRequestView) => Promise<FormAnswerView | null>;
  connection: HostConnection;
}
