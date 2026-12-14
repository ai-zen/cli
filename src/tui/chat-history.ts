import { AgentNS } from "@ai-zen/agents-core";
import { stripCwdNote } from "./text.js";

export interface HistoryEntry {
  text: string;
  assetIds: readonly string[];
}

function toDraft(message: AgentNS.Message): HistoryEntry {
  const content = message.content;
  if (content == null) return { text: "", assetIds: [] };
  if (typeof content === "string") return { text: stripCwdNote(content), assetIds: [] };

  const texts: string[] = [];
  const assetIds: string[] = [];
  for (const part of content) {
    if (part.type === "text") {
      texts.push(part.text);
      continue;
    }
    // 正文里的图只有一格形状：内核的 `AssetImageSection`（`{ type: "image", assetId }`）。字节在
    // 宿主的素材域里，段上除了那个 id 什么都不带 —— 草稿里能还原的也就只有它。
    if (part.type === "image" && part.assetId.length > 0) assetIds.push(part.assetId);
  }
  return { text: stripCwdNote(texts.join("")), assetIds };
}

export function userDrafts(messages: readonly AgentNS.Message[]): HistoryEntry[] {
  return messages.filter((message) => message.role === AgentNS.Role.User).map(toDraft);
}
