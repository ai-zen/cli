import type { AgentNS } from "@ai-zen/agents-core";
import { t } from "../../i18n/index.js";

interface ImageFacts {
  asset_id?: string;
  width?: number;
  height?: number;
  name?: string;
}

export type ImageSection = {
  type: string;
  asset_id?: string;
  width?: number;
  height?: number;
  label?: string;
};

function imageFactsOf(section: ImageSection): ImageFacts {
  const facts: ImageFacts = {};
  const asset_id = section.type === "asset" ? section.asset_id : undefined;
  if (typeof asset_id === "string" && asset_id.length > 0) facts.asset_id = asset_id;
  const width = section.width;
  const height = section.height;
  if (typeof width === "number" && typeof height === "number") {
    facts.width = width;
    facts.height = height;
  }
  const label = section.label;
  if (typeof label === "string" && label.length > 0) facts.name = label;

  return facts;
}

export function imagePlaceholderLines(section: ImageSection, index: number): string[] {
  const facts = imageFactsOf(section);
  const lines: string[] = [t("msg.imageAssetHeader", { n: index })];
  lines.push(
    facts.width !== undefined && facts.height !== undefined
      ? t("msg.imageSize", { width: facts.width, height: facts.height })
      : t("msg.imageSizeUnknown"),
  );
  if (facts.name !== undefined) lines.push(t("msg.imageName", { name: facts.name }));
  return lines;
}

interface OpenableImage {
  messageIndex: number;
  imageIndex: number;
  asset_id: string;
  facts: ImageFacts;
}

export function openableImages(messages: readonly AgentNS.Message[]): OpenableImage[] {
  const out: OpenableImage[] = [];
  messages.forEach((message, messageIndex) => {
    const content = message.content;
    if (content == null || typeof content === "string") return;
    let imageIndex = 0;
    for (const section of content) {
      if (section.type !== "asset") continue;
      const facts = imageFactsOf(section as ImageSection);
      if (facts.asset_id !== undefined) {
        out.push({ messageIndex, imageIndex, asset_id: facts.asset_id, facts });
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
