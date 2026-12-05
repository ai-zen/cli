import { AgentNS } from "@ai-zen/agents-core";
import type { HostEvent } from "./index.js";
import type { InboxItem, SessionActivity, SubAgentFact } from "../session/types.js";

export function sessionIdOf(event: HostEvent): string | null {
  if (event.type === "session.changed") return event.session.id;
  if (event.type === "notice") return event.notice.sessionId;
  if (event.type === "notice.cleared") return event.sessionId ?? null;
  return event.sessionId;
}

export interface SessionOpenView {
  session: MirrorSessionRow;
  live: {
    state: SessionActivity;
    inputPaused: boolean;
    outputPaused: boolean;
    handingOff: boolean;
  } | null;
  messages: readonly unknown[];
  inbox: readonly unknown[];
}

export function toCoreMessages(messages: readonly unknown[]): AgentNS.Message[] {
  return messages as AgentNS.Message[];
}

function toInboxEntries(entries: readonly unknown[]): AgentNS.InboxEntry[] {
  return entries as AgentNS.InboxEntry[];
}

export interface MirrorSessionRow {
  id: string;
  workspaceId: string;
  name: string;
  nameSource: "default" | "auto" | "user" | "handoff";
  pinned: boolean;
  agentId: string;
  modelId: string | null;
  thinkingLevel: string | null;
  autoHandoff: boolean;
  lineage: string | null;
  handoffThreshold: number | null;
  guardThreshold: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface SubAgentColumn {
  toolCallId: string;
  messages: AgentNS.Message[];
}

export interface MirrorSnapshot {
  sessionId: string;
  session: MirrorSessionRow;
  messages: AgentNS.Message[];
  subAgents: SubAgentColumn[];
  status: SessionActivity | null;
  inputPaused: boolean | null;
  outputPaused: boolean | null;
  alive: boolean | null;
  handingOff: boolean;
  inbox: InboxItem[];
}

export class SessionMirror {
  readonly sessionId: string;
  session: MirrorSessionRow;

  private messagesValue: AgentNS.Message[] = [];
  private readonly columns = new Map<string, AgentNS.Message[]>();
  private statusValue: SessionActivity | null = null;
  private inputPausedValue: boolean | null = null;
  private outputPausedValue: boolean | null = null;
  private aliveValue: boolean | null = null;
  private handingOffValue = false;
  private inboxValue: InboxItem[] = [];
  private readonly buffered: HostEvent[] = [];
  private opened = false;

  constructor(session: MirrorSessionRow) {
    this.sessionId = session.id;
    this.session = session;
  }

  get messages(): readonly AgentNS.Message[] {
    return this.messagesValue;
  }

  get roster(): SubAgentFact[] {
    return rosterOf(this.messagesValue, this.columns);
  }

  subAgent(toolCallId: string): readonly AgentNS.Message[] {
    return this.columns.get(toolCallId) ?? [];
  }

  applyOpen(view: SessionOpenView): void {
    this.session = view.session;
    this.messagesValue = toCoreMessages(view.messages);
    this.inboxValue = toInboxEntries(view.inbox).flatMap(inboxItemOf);
    this.statusValue = view.live?.state ?? null;
    this.inputPausedValue = view.live?.inputPaused ?? null;
    this.outputPausedValue = view.live?.outputPaused ?? null;
    this.aliveValue = view.live !== null;
    this.handingOffValue = view.live?.handingOff ?? false;
    this.opened = true;
    for (const event of this.buffered.splice(0)) this.apply(event);
  }

  apply(event: HostEvent): void {
    if (sessionIdOf(event) !== this.sessionId) return;
    if (!this.opened) {
      this.buffered.push(event);
      return;
    }

    switch (event.type) {
      case "message.added":
      case "message.changed":
        this.putMessage(event.message);
        return;
      case "message.removed":
        this.messagesValue = this.messagesValue.filter((message) => message.id !== event.messageId);
        return;
      case "subagent.message":
        this.putSubAgentMessage(event.toolCallId, event.message);
        return;
      case "agent.status":
        this.statusValue = event.status;
        return;
      case "agent.paused":
        if (event.side === "input") this.inputPausedValue = event.paused;
        else this.outputPausedValue = event.paused;
        return;
      case "agent.alive":
        this.aliveValue = event.alive;
        return;
      case "agent.inbox":
        this.inboxValue = event.inbox.flatMap(inboxItemOf);
        return;
      case "session.changed":
        this.session = event.session;
        return;
      case "session.handoff":
        this.handingOffValue = event.handingOff;
        return;
      default:
        return;
    }
  }

  snapshot(): MirrorSnapshot {
    return {
      sessionId: this.sessionId,
      session: this.session,
      messages: this.messagesValue,
      subAgents: [...this.columns].map(([toolCallId, messages]) => ({
        toolCallId,
        messages,
      })),
      status: this.statusValue,
      inputPaused: this.inputPausedValue,
      outputPaused: this.outputPausedValue,
      alive: this.aliveValue,
      handingOff: this.handingOffValue,
      inbox: this.inboxValue,
    };
  }

  private putMessage(message: AgentNS.Message): void {
    const index = this.messagesValue.findIndex((item) => item.id === message.id);
    if (index < 0) {
      this.messagesValue = [...this.messagesValue, message];
      return;
    }
    const next = [...this.messagesValue];
    next[index] = message;
    this.messagesValue = next;
  }

  private putSubAgentMessage(toolCallId: string, message: AgentNS.Message): void {
    const column = this.columns.get(toolCallId) ?? [];
    const index = column.findIndex((item) => item.id === message.id);
    const next = [...column];
    if (index < 0) next.push(message);
    else next[index] = message;
    this.columns.set(toolCallId, next);
  }
}

function rosterOf(
  messages: readonly AgentNS.Message[],
  columns: ReadonlyMap<string, AgentNS.Message[]>,
): SubAgentFact[] {
  const names = new Map<string, string>();
  const returned = new Set<string>();
  for (const message of messages) {
    for (const call of message.tool_calls ?? []) {
      if (call.id !== undefined && call.function?.name !== undefined) {
        names.set(call.id, call.function.name);
      }
    }
    if (message.role !== AgentNS.Role.Tool) continue;
    const toolCallId = message.tool_call_id;
    if (toolCallId === undefined || toolCallId === "") continue;
    if (message.status === undefined) continue;
    if (message.status === AgentNS.MessageStatus.Pending) continue;
    if (message.status === AgentNS.MessageStatus.Writing) continue;
    returned.add(toolCallId);
  }

  return [...columns].map(([toolCallId]) => ({
    toolCallId,
    name: names.get(toolCallId) ?? toolCallId,
    state: returned.has(toolCallId) ? "ended" : "working",
  }));
}

function inboxItemOf(entry: AgentNS.InboxEntry): InboxItem[] {
  if (entry.content === undefined) return [];
  const id = entry.messageId ?? entry.createdAt;
  return [
    {
      messageId: id,
      source: entry.source ?? { kind: "system", label: "" },
      createdAt: entry.createdAt,
      priority: entry.priority,
      preview: previewOf(entry.content),
    },
  ];
}

function previewOf(content: AgentNS.MessageContent): string {
  const text =
    typeof content === "string"
      ? content
      : content
          .map((section) => {
            if (section.type === "text") return section.text;
            return section.type === "image_url" ? "[图片]" : "[文件]";
          })
          .join(" ");
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length > 120 ? `${collapsed.slice(0, 120)}…` : collapsed;
}
