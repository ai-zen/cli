import { AgentNS } from "@ai-zen/agents-core";
import type { ClipboardImage } from "../clipboard.js";
import { stripCwdNote } from "./text.js";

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
    // 历史里的图今天只有一格形状：`{ type: "image", assetId }`（内核的 `AssetImageSection`）。
    // 上面那个 `image_url` 那一支留着是给别的客户端写的正文与这一版之前的历史：那一格的
    // data URL 里带字节，只有它才还原得出「贴进来的图」。本机贴的图一律先上素材域，不走那一支。
    if (part.type === "image") {
      if (part.assetId.length > 0) assetIds.push(part.assetId);
      continue;
    }
    if (part.type !== "image_url") continue;
    const image = parseDataUrl(part.image_url.url);
    if (image) images.push(image);
  }
  return { text: stripCwdNote(texts.join("")), images, assetIds };
}

export function userDrafts(messages: readonly AgentNS.Message[]): HistoryEntry[] {
  return messages.filter((message) => message.role === AgentNS.Role.User).map(toDraft);
}
