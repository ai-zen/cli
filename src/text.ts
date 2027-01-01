import type { AgentNS } from "@ai-zen/agents-core";
import stringWidth from "string-width";

const clusterWidthCache = new Map<string, number>();
const CLUSTER_CACHE_LIMIT = 4096;

export function displayWidth(text: string): number {
  return stringWidth(text);
}

export function contentText(content: AgentNS.MessageContent | null | undefined): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  const parts: string[] = [];
  for (const section of content) if (section.type === "text") parts.push(section.text);
  return parts.join("\n");
}

export function clusterWidth(cluster: string): number {
  if (cluster === "") return 0;
  const cached = clusterWidthCache.get(cluster);
  if (cached !== undefined) return cached;
  const width = stringWidth(cluster);
  if (clusterWidthCache.size >= CLUSTER_CACHE_LIMIT) clusterWidthCache.clear();
  clusterWidthCache.set(cluster, width);
  return width;
}

const segmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("zh", { granularity: "grapheme" })
    : null;

const NEEDS_SEGMENTER = /[\u{10000}-\u{10FFFF}\u000D\u200C\u200D\u1100-\u11FF\p{M}]/u;

export function graphemes(text: string): string[] {
  if (text === "") return [];
  if (!segmenter || !NEEDS_SEGMENTER.test(text)) return Array.from(text);
  const out: string[] = [];
  for (const part of segmenter.segment(text)) out.push(part.segment);
  return out;
}

export function truncate(text: string, max: number): string {
  const single = text.replace(/\s+/g, " ").trim();
  const chars = graphemes(single);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : single;
}

export function stripCwdNote(text: string): string {
  return text
    .replace(/\n+\[system-injected: [^\]\n]*\]\nCurrent working directory: [^\n]*$/, "")
    .replace(/\n+(?:\[工作目录变更\]\n)?当前工作目录: [^\n]*$/, "");
}
