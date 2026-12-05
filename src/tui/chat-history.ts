import { AgentNS } from "@ai-zen/agents-core";
import type { ClipboardImage } from "../clipboard.js";
import { stripCwdNote } from "./text.js";

const ASSET_ID_KEY = "__asset_id";

export interface HistoryEntry {
  text: string;
  images: readonly ClipboardImage[];
  assetIds: readonly string[];
}

function parseDataUrl(url: string): ClipboardImage | null {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  if (!match) return null;
  return { mime: match[1]!, base64: match[2]! };
}

function toDraft(message: AgentNS.Message): HistoryEntry {
  const content = message.content;
  if (content == null) return { text: "", images: [], assetIds: [] };
  if (typeof content === "string") return { text: stripCwdNote(content), images: [], assetIds: [] };

  const texts: string[] = [];
  const images: ClipboardImage[] = [];
  const assetIds: string[] = [];
  for (const part of content) {
    if (part.type === "text") {
      texts.push(part.text);
      continue;
    }
    if (part.type !== "image_url") continue;
    const assetId = (part as { [ASSET_ID_KEY]?: unknown })[ASSET_ID_KEY];
    if (typeof assetId === "string" && assetId.length > 0) {
      assetIds.push(assetId);
      continue;
    }
    const image = parseDataUrl(part.image_url.url);
    if (image) images.push(image);
  }
  return { text: stripCwdNote(texts.join("")), images, assetIds };
}

export function userDrafts(messages: readonly AgentNS.Message[]): HistoryEntry[] {
  return messages.filter((message) => message.role === AgentNS.Role.User).map(toDraft);
}
