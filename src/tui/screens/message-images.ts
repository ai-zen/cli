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
 * 消息正文里的一段图。
 *
 * 历史里那一格是内核的 `AssetImageSection`（`{ type: "image", assetId }`，字节在宿主的素材域里）；
 * `image_url` 是别的客户端与这一版之前的历史写的（内联 base64 或远程地址），它排不进「打得开
 * 的那几张」（那一栏按素材 id 取字节），但占位那块仍得把它画出来。
 */
export type ImageSection = {
  type: string;
  assetId?: string;
  image_url?: { url?: string };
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

function isInlineImage(section: ImageSection): boolean {
  return (section.image_url?.url ?? "").startsWith("data:");
}

export function imagePlaceholderLines(section: ImageSection, index: number): string[] {
  const facts = imageFactsOf(section);
  const url = section.image_url?.url ?? "";
  const lines: string[] = [];
  if (facts.assetId !== undefined) {
    lines.push(t("msg.imageAssetHeader", { n: index }));
  } else if (isInlineImage(section)) {
    lines.push(t("msg.imageInlineHeader", { n: index }));
  } else {
    lines.push(t("msg.imageUrlHeader", { url }));
  }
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
      if (section.type !== "image" && section.type !== "image_url") continue;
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
