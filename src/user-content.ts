/**
 * 「用户打的那句话 + 贴进来的图」→ 一次投递要交出去的那一份正文，以及素材行留在本机的那几格事实。
 *
 * 图在线上只是**引用**：一份字节存在宿主的素材域里，消息里那一段只有 `assetId`（字节怎么变成厂商要
 * 的形状由宿主按实发的那条模型决定）。旧版这一段写的是 `image_url` 加一个内联的 `__asset_id` 键
 * （那是「出网那一刻的形状 + 本机标记」），线上今天只认 `{ type: "image", assetId }`
 * （`@ai-zen/agents-core` 的 `AgentNS.AssetImageSection`）—— 段名与那个键同时不认，改一格不够。
 *
 * 上传是注入进来的（真实现是 `ChatSession.upload`）：一份没上去不拖累其余，没上去的那几句已经由
 * 上传那一层按 `<文件名>：<宿主那一句>` 拼好，这里原样透传 —— 这一层不拼第二份句子。
 *
 * 从不做什么：不读盘、不落盘、不改宿主的素材域；宽度与高度解不出来时记空的，不编一个尺寸。
 */
import type { AgentNS } from "@ai-zen/agents-core";
import type { AssetRow } from "@ai-zen/agents-sdk";

import type { ClipboardImage } from "./clipboard.js";
import type { UploadFile, UploadOutcome } from "./session.js";
import type { MessageInput } from "./types/session.js";

export function contentOfInput(input: MessageInput): AgentNS.MessageContent {
  const assetIds = input.assetIds ?? [];
  if (assetIds.length === 0) return input.content;

  const sections: AgentNS.MessageContentSection[] = [];
  for (const section of typeof input.content === "string" ? [] : input.content) {
    sections.push(section);
  }
  if (typeof input.content === "string" && input.content.length > 0) {
    sections.unshift({ type: "text", text: input.content });
  }
  for (const assetId of assetIds) {
    sections.push({ type: "image", assetId });
  }
  return sections;
}

export interface BuildMessageInputOptions {
  text: string;
  images?: readonly ClipboardImage[];
  upload: (files: readonly UploadFile[]) => Promise<UploadOutcome>;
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

  const files: UploadFile[] = images.map((image, index) => ({
    name: `pasted-${index + 1}.${extOf(image.mime)}`,
    mime: image.mime,
    bytes: Buffer.from(image.base64, "base64"),
  }));

  const { assets, warnings } = await options.upload(files);
  rememberAssetFacts(assets);
  if (assets.length === 0) {
    return { input: options.text, warnings: [...warnings] };
  }
  return {
    input: contentOfInput({ content: options.text, assetIds: assets.map((asset) => asset.id) }),
    warnings: [...warnings],
  };
}

export interface LocalAssetFacts {
  width?: number;
  height?: number;
  name?: string;
}

const localAssetFacts = new Map<string, LocalAssetFacts>();

export function rememberAssetFacts(assets: readonly AssetRow[]): void {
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
