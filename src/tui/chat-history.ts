import { AgentNS } from "@ai-zen/agents-core";
import { stripCwdNote } from "./text.js";

export interface HistoryEntry {
  text: string;
  asset_ids: readonly string[];
}

function toDraft(message: AgentNS.Message): HistoryEntry {
  const content = message.content;
  if (content == null) return { text: "", asset_ids: [] };
  if (typeof content === "string") return { text: stripCwdNote(content), asset_ids: [] };

  const texts: string[] = [];
  const asset_ids: string[] = [];
  for (const part of content) {
    if (part.type === "text") {
      texts.push(part.text);
      continue;
    }
    if (part.type === "asset" && part.asset_id.length > 0) asset_ids.push(part.asset_id);
  }
  return { text: stripCwdNote(texts.join("")), asset_ids };
}

export function isOwnUserMessage(message: AgentNS.Message): boolean {
  return (
    message.role === AgentNS.Role.User &&
    (message.source === undefined || message.source.kind === "user")
  );
}

export function userDrafts(messages: readonly AgentNS.Message[]): HistoryEntry[] {
  return messages.filter(isOwnUserMessage).map(toDraft);
}
