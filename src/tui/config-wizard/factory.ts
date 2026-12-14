/**
 * 出厂清单里那三条判据：哪几个端点是目录端点、哪几条图片模型是出厂带的、这一版有哪几个族名。
 *
 * ## 为什么要有这一份
 *
 * 旧版这三样都从 `@ai-zen/agents-sdk` 直接取（`isCatalogEndpoint` / `DEFAULT_APP_CONFIG` /
 * `familyNames`）。今天的 SDK 一个都不出：`isCatalogEndpoint` 变成了内部函数
 * （`config/models.ts`，多一个「出厂清单」入参）、`DEFAULT_APP_CONFIG` 换成了 `factoryDocuments()`
 * （出的是同一份内容，只是要调用一次、也不叫那个名字）、`familyNames` 留在
 * `models/registry.ts` 里没上出口。所以向导这一侧自己算一遍 —— 算的依据仍然是 SDK 的出厂清单
 * （`factoryDocuments().config`），不是在这里另抄一份表。
 *
 * 为什么是「清单」而不是「用户配置里的那几格」：这两条判据问的都是「这一条归谁」——
 * 目录端点上的文本模型由代码给（每次启动换回出厂那一份），出厂带的那几条图片模型不许删。
 * 归属写在出厂清单里，写不到用户那一份文档上（文本模型的行上没有 `custom` 这一格）。
 *
 * ## 会出什么错
 *
 * 换一套出厂清单的发行版（桌面端自己那一套）交进来的那一份与 SDK 这一份不同时，这里算出来的
 * 「目录端点」就与宿主实际托管的那几个不一样。两个方向都不静默：算多了是那几格在界面上只读
 * （用户点不动），算少了是用户去改一条会被宿主拒（`model-on-catalog-endpoint`），句子照旧上屏。
 * 这一格没有更好的来路 —— 线上没有一处过程交出「哪几个端点是目录」。
 *
 * ## 为什么族名那一格只是「这一版出厂用过的族」
 *
 * `models/registry.ts` 那张表是 SDK 私有的（`familyNames()` 没上出口），这里拿不到完整的那 8 个
 * 名字，只能用出厂清单里出现过的那几个（`factoryDocuments().config.models` 的 `family`）。于是提示
 * 句里列的是**一个子集**：表里另几个（`chat-completions` / `anthropic-messages` 这些出厂没用到
 * 的）没被列出来。用户照样打得进去 —— 那一格收的是一串自由文本，认不认由宿主在解析模型时判
 * （`resolveModel.at` 会把这一版认得的那几个列出来）。要让它与旧版一字不差，SDK 出口补一行
 * `export { familyNames } from "./models/registry.js"`，这一格改成调它。
 */
import { factoryDocuments } from "@ai-zen/agents-sdk";

/**
 * 出厂那一份 `config.json`（模块级只取一次）。
 *
 * `factoryDocuments()` 每次交回一份深拷贝，这里只读不写，所以一份就够 —— 每处需要时再取一次
 * 只是把几百行常量复制若干遍。
 */
const FACTORY = factoryDocuments().config;

/** 这个端点是不是出厂清单里的那一个（旧版 `isCatalogEndpoint(endpointId)` 同一判据） */
export function isCatalogEndpoint(endpointId: string | undefined): boolean {
  if (endpointId === undefined) return false;
  return FACTORY.endpoints.some((endpoint) => endpoint.id === endpointId);
}

/** 这一条图片模型是不是出厂带的那条（`config.imageModels.reset` 认的那一份） */
export function isFactoryImageModel(modelId: string): boolean {
  return FACTORY.imageModels.some((model) => model.id === modelId);
}

/** 这一版出厂用过的族名（提示句里列的那一串；是一个子集，见文件头） */
export function factoryFamilyNames(): string[] {
  const names: string[] = [];
  for (const model of FACTORY.models) {
    if (!names.includes(model.family)) names.push(model.family);
  }
  return names;
}
