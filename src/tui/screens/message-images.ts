import type { AgentNS } from "@ai-zen/agents-core";
import { t } from "../../i18n/index.js";
import { localAssetFactsOf } from "../../user-content.js";

export interface ImageFacts {
  assetId?: string;
  width?: number;
  height?: number;
  name?: string;
}

/**
 * 消息正文里的一段图：内核的 `AssetImageSection`（`{ type: "image", assetId }`）。
 *
 * 字节在宿主的素材域里，段上除了那个 id 什么都不带。`image_url` 那一格已经删了 ——
 * 它是出网那一刻的形状，历史与线上都不带它（`SESSION-SURFACE.md` §五）。
 */
export type ImageSection = {
  type: string;
  assetId?: string;
  width?: number;
  height?: number;
  name?: string;
};

export function imageFactsOf(section: ImageSection): ImageFacts {
  const facts: ImageFacts = {};
  const assetId = section.type === "image" ? section.assetId : undefined;
  if (typeof assetId === "string" && assetId.length > 0) facts.assetId = assetId;
  const width = section.width;
  const height = section.height;
  if (typeof width === "number" && typeof height === "number") {
    facts.width = width;
    facts.height = height;
  }
  const name = section.name;
  if (typeof name === "string" && name.length > 0) facts.name = name;

  const local = facts.assetId === undefined ? undefined : localAssetFactsOf(facts.assetId);
  if (local !== undefined) {
    if (facts.width === undefined && local.width !== undefined && local.height !== undefined) {
      facts.width = local.width;
      facts.height = local.height;
    }
    if (facts.name === undefined && local.name !== undefined) facts.name = local.name;
  }
  return facts;
}

export function imagePlaceholderLines(section: ImageSection, index: number): string[] {
  const facts = imageFactsOf(section);
  // 只有一种段能走到这里（`messages-view` 先按 `type === "image"` 挑过），所以占位只说
  // 素材那一句：字节在宿主那边。
  const lines: string[] = [t("msg.imageAssetHeader", { n: index })];
  lines.push(
    facts.width !== undefined && facts.height !== undefined
      ? t("msg.imageSize", { width: facts.width, height: facts.height })
      : t("msg.imageSizeUnknown"),
  );
  if (facts.name !== undefined) lines.push(t("msg.imageName", { name: facts.name }));
  return lines;
}

export interface OpenableImage {
  messageIndex: number;
  imageIndex: number;
  assetId: string;
  facts: ImageFacts;
}

export function openableImages(messages: readonly AgentNS.Message[]): OpenableImage[] {
  const out: OpenableImage[] = [];
  messages.forEach((message, messageIndex) => {
    const content = message.content;
    if (content == null || typeof content === "string") return;
    let imageIndex = 0;
    for (const section of content) {
      if (section.type !== "image") continue;
      const facts = imageFactsOf(section as ImageSection);
      if (facts.assetId !== undefined) {
        out.push({ messageIndex, imageIndex, assetId: facts.assetId, facts });
      }
      imageIndex += 1;
    }
  });
  return out;
}

export function openableImageLabel(image: OpenableImage): string {
  return t("notice.imagePickItem", {
    message: image.messageIndex + 1,
    image: image.imageIndex + 1,
  });
}

export function openableImageHint(image: OpenableImage): string {
  const size =
    image.facts.width !== undefined && image.facts.height !== undefined
      ? `${image.facts.width} × ${image.facts.height}`
      : t("msg.imageSizeUnknownValue");
  return image.facts.name === undefined ? size : `${size} · ${image.facts.name}`;
}
