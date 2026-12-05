import type { AgentNS } from "@ai-zen/agents-core";
import type {
  AssetRecord,
  AssetSource,
  AssetFailure,
  UploadAssetsResult,
} from "./server-client/index.js";
import type { ClipboardImage } from "./clipboard.js";
import type { MessageInput } from "./session/types.js";

const ASSET_ID_KEY = "__asset_id";

export type ContentSection = AgentNS.MessageContentSection & { [ASSET_ID_KEY]?: string };

export function contentOfInput(input: MessageInput): AgentNS.MessageContent {
  const assetIds = input.assetIds ?? [];
  if (assetIds.length === 0) return input.content;

  const sections: ContentSection[] = [];
  for (const section of typeof input.content === "string" ? [] : input.content) {
    sections.push(section);
  }
  if (typeof input.content === "string" && input.content.length > 0) {
    sections.unshift({ type: "text", text: input.content });
  }
  for (const assetId of assetIds) {
    sections.push({ type: "image_url", image_url: { url: "" }, [ASSET_ID_KEY]: assetId });
  }
  return sections;
}

export interface BuildMessageInputOptions {
  text: string;
  images?: readonly ClipboardImage[];
  upload: (sources: readonly AssetSource[]) => Promise<UploadAssetsResult>;
}

export interface BuildMessageInputResult {
  input: AgentNS.MessageContent;
  warnings: string[];
}

function extOf(mime: string): string {
  const slash = mime.indexOf("/");
  return slash < 0 ? "png" : mime.slice(slash + 1);
}

export async function buildMessageInput(
  options: BuildMessageInputOptions,
): Promise<BuildMessageInputResult> {
  const images = options.images ?? [];
  if (images.length === 0) return { input: options.text, warnings: [] };

  const sources: AssetSource[] = images.map((image, index) => ({
    data: Buffer.from(image.base64, "base64"),
    mime: image.mime,
    name: `pasted-${index + 1}.${extOf(image.mime)}`,
  }));

  const { assets, failures } = await options.upload(sources);
  rememberAssetFacts(assets);
  const warnings = failures.map(describeFailure);
  if (assets.length === 0) {
    return { input: options.text, warnings };
  }
  return {
    input: contentOfInput({ content: options.text, assetIds: assets.map((asset) => asset.id) }),
    warnings,
  };
}

function describeFailure(failure: AssetFailure): string {
  const name = failure.name ?? `#${failure.index + 1}`;
  return `${name}: ${failure.error.message}`;
}

export interface LocalAssetFacts {
  width?: number;
  height?: number;
  name?: string;
}

const localAssetFacts = new Map<string, LocalAssetFacts>();

export function rememberAssetFacts(assets: readonly AssetRecord[]): void {
  for (const asset of assets) {
    localAssetFacts.set(asset.id, {
      width: asset.width,
      height: asset.height,
      name: asset.name ?? undefined,
    });
  }
}

export function localAssetFactsOf(assetId: string): LocalAssetFacts | undefined {
  return localAssetFacts.get(assetId);
}

export function forgetAssetFacts(): void {
  localAssetFacts.clear();
}
