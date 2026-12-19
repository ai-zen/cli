/**
 * 客户端读的那一份配置：**两半拼起来** —— 清单那一半是 `config.get` 交回来的文档（端点、模型、图片模型），
 * 偏好那一半是 `settings.get` 折出来的（`src/settings.ts`）。
 *
 * 为什么分两半：模型 / 端点 / 图片模型是实体（有 id、有 CRUD、有出厂目录），偏好是「改了就生效」的
 * 那几格 —— 两半各有各的来路（`TRD.md` §18.6）。第二期之前那三样清单还留在配置域里，所以这一侧暂时
 * 两条过程都得问。
 *
 * 为什么偏好那半边也自己声明：`settings.get` 的出参是「登记 + 每一格现在的值」（`SettingRow`），
 * 而这一侧要的是那十一格各自的类型；直接拿 `unknown` 去用，每一处读法都得自己判一次。那份声明在
 * `config.ts` 里与清单那一半放在一起，折法只有一处（`src/settings.ts` 的 `preferencesOf`）。
 *
 * 旧版从 SDK 取 `AppConfig` / `ModelDefinition` / `EndpointDefinition` / `ImageModelDefinition` 这四个名字，
 * 今天的 SDK 只出 `ConfigModel` / `ConfigEndpoint` / `ConfigImageModel` —— 那三个是宿主**读完盘、归一
 * 之后**的那一份：`primary`、`description`、`custom` 这些格子文件里有、`ConfigModel` 里没有，而编辑器
 * 要读写它们。所以这里的形状照**文件**写，逐格对 `FactoryConfigDocument`（它的三个条目各对自己那一份）。
 *
 * 可选性也照文件：手写的 config.json 可以缺 `name`、缺 `vision`、缺 `reasoningLevels`。宿主那一侧
 * 读它的时候按 `?? id` 补（`Config.ts` 的 `readModel` / `readEndpoint` / `readImageModel`），这一层
 * 不抄那一份补法 —— 读的一方自己判 `undefined`（旧客户端一直这么读：`model.name || model.id`）。
 * 抄一份的代价是同一个规则两处实现，改一处而另一处不动时不报错，只让界面上少一格。
 *
 * 与 SDK 撞名的两处，别对着名字导出：
 * - SDK 的 `AgentDefinition` 是宿主折出来给运行期用的那几格（`id` / `modelId` / `permissions`与
 *   模块认领的扩展格），线上不出门；客户端拿到的是 `config.agents.list` 交回的那一份**文档**
 *   （`definition/procedures.ts` 的 `definitionDocument`），下面这一份才是它。
 * - SDK 的 `McpEntry` 是「服务器 + 它写在哪一层 + 那个文件的路径」（`plugins/mcp/records.ts`）；
 *   线上 `config.mcp.list` 交回的是 `{ scope, server }`（`serversResult`），下面这一份是后者。
 *
 * 这里会出什么错：把归一之后那一份当线上那一份（`name` 一定有值、`vision` 一定是布尔），于是用户
 * 手写的一条模型在界面上显示成 `undefined`。
 *
 * 从不做什么：不写文件、不判两份配置谁新。写只有一个入口，在宿主那一侧的 `Settings.write` 与
 * `Config.patch()`。
 */
import type { AgentNS, ChatParams } from "@ai-zen/agents-core";
import type { McpLayer, McpServer } from "@ai-zen/agents-sdk";

/**
 * 助手定义里那两条线（`tokenThresholds` 那一格）：交接线（软）与防护线（硬），单位是 token 的绝对值。
 *
 * 自己声明而不从 SDK 取：那一格在宿主那一侧已经不是核心格（它是 `handoff` / `guard` 两颗模块认领的
 * 扩展格，`TRD.md` §4.2），SDK 里不再有一个叫这个名字的导出；这一份是**文件**的形状，而文件里那一格
 * 仍在原地。两条线各自缺失是可能的（装哪一颗才要求哪一个数），所以两格都可选。
 */
export interface ThresholdLines {
  handoff?: number;
  guard?: number;
}

/**
 * 一条端点（`config.json` 的 `endpoints` 那一格）。
 *
 * `apiKey` 允许是空串（本机端点常常不要钥匙），`baseUrl` 也可以是空串 —— 那一条用不了，判据在
 * 宿主的模型解析里（`Config.model()` 要求端点有地址），不在这里拒。
 */
export interface EndpointDefinition {
  id: string;
  name?: string;
  /** 端点地址；空串那一条用不了（宿主那一侧的模型解析会拒），但文件里写得出来 */
  baseUrl: string;
  /** 明文存在文件里（权限 600 由用户保证）；本机端点可以是空串 */
  apiKey: string;
  description?: string;
  /**
   * 端点能力（`capabilities.filesApi`）：这家端点认不认 Files API。
   *
   * 缺省 `false` 是缺省值（那一格是「认」的肯定话，没写就是不认），不是兜底 —— 宿主那一侧
   * `readEndpoint` 就按这个口径读（`raw.capabilities.filesApi === true`）。客户端这一边只声明
   * 形状：读写配置时它原样带过，一个字都不改，也不拿它做任何判断（上传在宿主那一侧）。
   */
  capabilities?: { readonly filesApi: boolean };
  /** 用户自己写在端点上的那几格请求头 */
  headers?: Readonly<Record<string, string>>;
  providerSessionHeader?: string;
}

/**
 * 一条文本模型（`config.json` 的 `models` 那一格）。
 *
 * `family` 是方言名（宿主 `models/registry.ts` 那张表的键），`vision` 是「收不收图」的唯一位置 ——
 * 宿主把它折进 `ConfigModel.vision`（`Config.ts` 的 `readModel`：`vision: raw.vision === true`），
 * 客户端读的就是同一个位置，所以这里不再从族名反推一次。
 */
export interface ModelDefinition {
  id: string;
  name?: string;
  endpointId?: string;
  /** 请求体里那个 `model`；缺了宿主按 `id` 发 */
  modelName?: string;
  family?: string;
  /** 收不收图。宿主把它折进 `ConfigModel.vision`（`readModel`：`raw.vision === true`），客户端读的是同一个位置 */
  vision?: boolean;
  /** 这一行能选哪几档思考；不在表里的档位不可用（档位表是内核的封闭集合） */
  reasoningLevels?: readonly string[];
  /** 思考以什么形式回来：明文 / 摘要 / 只有凭证 */
  reasoningVisibility?: string;
  /** 模型方声明的物理窗口与单次输出上限（不是产品那两条用量线） */
  contextWindow?: number;
  maxOutputTokens?: number;
  /** 这一行的默认参数，原样留一份（整块自由 JSON，宿主出网那一刻才收窄） */
  defaultParams?: Readonly<Record<string, unknown>>;
  /** 它是不是所在端点的首要模型：首启只要选服务商时，客户端按这一位挑默认那台 */
  primary?: boolean;
  description?: string;
  custom?: boolean;
  version?: number;
}

/** 一条图片模型（`config.json` 的 `imageModels` 那一格） */
export interface ImageModelDefinition {
  id: string;
  name?: string;
  endpointId?: string;
  modelName?: string;
  description?: string;
  defaultSize?: string;
  defaultQuality?: string;
  custom?: boolean;
  version?: number;
}

/** 一维权限的那一格：`allow` 与 `deny` 二选一（两列同现是坏文件，宿主按那一维全拒读） */
export type PermissionRule = { allow: string[] } | { deny: string[] };

/** 助手定义上的三维权限。缺一维 = 那一维一个都不放行（宿主的 `DENY_ALL`） */
export interface AgentPermissions {
  tools?: PermissionRule;
  skills?: PermissionRule;
  mcps?: PermissionRule;
}

/**
 * 一条助手定义（`<数据根>/agents/<id>.json` 那一份文档，也是 `config.agents.list` 的每一行）。
 *
 * 与 SDK 的 `AgentDefinition` 不是一回事（见文件头）：那一份是宿主折出来给运行期用的四格，这一份
 * 是编辑器读写的那一整份文件 —— `messages` 里的提示词、两个时间戳都在这里。
 */
export interface AgentDefinition {
  id: string;
  name?: string;
  description?: string;
  /** 预设消息（至少一条 system 才写得进去：宿主那一侧的判据） */
  messages?: AgentNS.Message[];
  /** 绑定模型 id；缺了这一条定义落到全局默认那一级 */
  modelId?: string;
  /** 交接线（软）与防护线（硬），单位 token；缺哪一格就是那一颗模块没装、或者人手写的文件没写 */
  tokenThresholds?: ThresholdLines;
  /** 这一条定义自己的模型参数覆盖，盖在模型的 `defaultParams` 上 */
  modelParams?: ChatParams;
  permissions?: AgentPermissions;
  createdAt?: string;
  updatedAt?: string;
  version?: number;
  custom?: boolean;
}

/** `config.json` 里那三份清单：`config.get` 与 `config.endpoints|models|imageModels.*` 交回的 `config` 格 */
export interface ConfigDocument {
  endpoints: readonly EndpointDefinition[];
  models: readonly ModelDefinition[];
  imageModels: readonly ImageModelDefinition[];
}

/**
 * 终端会话的两种显示画法：详细（今天的画法）与简洁（一行回显 / 收口后一行摘要）。
 * 落盘的是这一格（宿主设置 `viewMode`），档位只在这一层与 `Chat` 里流转。
 */
export type ViewMode = "detailed" | "brief";

/**
 * 偏好那一半：`settings.get` 交回的那张登记表折出来的十一格（折法在 `src/settings.ts` 的 `preferencesOf`；
 * `viewMode` 是 2026-12-19 追加的那一格）。
 *
 * **一格都不是可选的**：新形状下宿主读到的永远是覆盖后的值（没配过就是登记里那一个默认），客户端
 * 这一侧因此不再写「这一格可能没有，读不到就兜一个默认」—— 那种读法每个调用点各一份，且其中一份
 * 缺了缺省时用户看到的与实际跑的不是同一个数（`prd/14-settings.md` 的「每一格只有一个默认值」）。
 *
 * 五格默认项（`defaultAgent` / `defaultModel` / `defaultImageModel` / `defaultMigrationModel` /
 * `namingModel`）的「没指」是 `null` —— 那是一个正常状态（要指的那台得先有密钥、有模型），
 * 不是「缺格待补」。
 */
export interface Preferences {
  /** 宿主那一份语言（`en` / `zh`）：客户端连上来时同步给它，方向只有客户端 → 宿主 */
  language: string;
  /** 新会话第一次答完之后要不要让模型顺手起个名字 */
  autoTitle: boolean;
  /** 一次工具调用交回给模型的正文上限（字符数） */
  maxToolOutput: number;
  /** 被打断那一刻模型已经吐出来的思考与正文留不留（`keep` / `drop`） */
  abortedMessageStrategy: string;
  /** 被打断的那一组工具调用怎么归（`fill` / `drop`） */
  abortedToolRoundStrategy: string;
  /** 新建会话不指名助手时跑哪一条定义 */
  defaultAgent: string | null;
  /** 全局兜底模型（会话覆盖 > 定义 > 这里）；`null` = 没指 */
  defaultModel: string | null;
  /** 点名画图时用哪一条图片模型 */
  defaultImageModel: string | null;
  /** 迁移那一趟用哪一台 */
  defaultMigrationModel: string | null;
  /** 起名那一趟点名的模型；`null` = 按模型解析那一级 */
  namingModel: string | null;
  /** 终端 TUI 的显示档位（`detailed` / `brief`）：落宿主设置，跨重启保持 */
  viewMode: ViewMode;
}

/** 客户端手上那一份配置：清单（`config.get`）与偏好（`settings.get`）两半拼起来（`src/settings.ts`） */
export type AppConfig = ConfigDocument & Preferences;

/**
 * 把 `config.get` 交回的那一格读成 {@link ConfigDocument}（只有三份清单）。
 *
 * 只判两件宿主也判的事：最外层不是一份「键 → 值」的表就当读不到（向上抛，由调用方把这一句带出去），
 * 三个列表里的条目缺一个非空 `id` 就跳过（宿主的 `readModel` / `readEndpoint` / `readImageModel` 也是
 * 这么办的：没 `id` 的一行谁也点不到）。
 *
 * 不读偏好：它们不在这份文档里（新形状下 `config.json` 只剩清单，偏好是 `settings.json` 那一份）。
 * 旧的那一版从这里把偏好也读出来，于是宿主那一侧的过渡层把设置摊回文档才凑得齐；那一条已经拆了 ——
 * 偏好的来路只有一处（`src/settings.ts`）。
 *
 * 为什么不逐格校验条目里那几格：那一条规则在宿主那一侧已经有一份（写盘之前 `Config.patch()` 归一
 * 一次，读盘时再按 `?? id` 补一次）。客户端这份只是一个读口，它对不上时的表现是「这一格显示成空」，
 * 与用户手改坏文件的症状一致，而第二份判据会把「宿主说能跑」的一格在界面上拒成坏文件。
 */
export function parseConfigDocument(value: unknown): ConfigDocument {
  if (!isRecord(value)) {
    throw new Error(`config.get 交回的不是一份配置文档（读到的是 ${shapeOf(value)}）`);
  }
  return {
    endpoints: entriesOf(value["endpoints"]) as EndpointDefinition[],
    models: entriesOf(value["models"]) as ModelDefinition[],
    imageModels: entriesOf(value["imageModels"]) as ImageModelDefinition[],
  };
}

/** 模型声明里客户端读的那一格：能收哪些模态 */
export interface ModelDeclaration {
  readonly input: readonly ("text" | "image")[];
}

/**
 * 配置里那一行模型 → 「它能收什么」。
 *
 * 为什么不各处直接读 `model.vision`：判据只该写在 {@link acceptsImages} 一处 —— `=== true` 抄到三个
 * 调用点上之后，写坏了的那一格（`vision: "yes"`）会在一处算收、另一处算不收，而两边都不报错。
 *
 * 只填 `input` 那一格：文件与线上都不给 file 那几格，客户端也没有读它们的地方。
 */
export function declarationOf(model: ModelDefinition): ModelDeclaration {
  return { input: model.vision === true ? ["text", "image"] : ["text"] };
}

/** 这个模型能不能收图片 */
export function acceptsImages(declaration: ModelDeclaration): boolean {
  return declaration.input.includes("image");
}

/**
 * MCP 的五层，与宿主 `plugins/mcp/records.ts` 的 `McpLayer` 同一份（`workspace` 那一层是项目根的
 * `.mcp.json`，`user` 是数据根的 `mcp.json`）。客户端只写其中两层，见 {@link MCP_SCOPE_OF}。
 */
export type McpScope = McpLayer;

/** 客户端给得出的两个作用域：项目那一层与用户那一层，其余三层只读、界面不给入口 */
export type McpEditableScope = "user" | "workspace";

export const MCP_SCOPE_OF: Record<McpEditableScope, McpScope> = {
  user: "user",
  workspace: "workspaceAiZen",
};

/** 线上那一行的 `server` 格：形状只有 SDK 那一处声明（`plugins/mcp/records.ts` 的 `McpServer`） */
export type McpServerDefinition = McpServer;

/** `config.mcp.list` 的一行：一台服务器 + 它写在哪一层（与 SDK 的 `McpEntry` 不是一份，见文件头） */
export interface McpEntry {
  scope: McpScope;
  server: McpServerDefinition;
}

/** 一份「键 → 值」的表（最外层那份文档，以及条目） */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 三个列表的共同读法：不是数组当空表，缺 `id` 的条目跳过（与宿主 `readModel` 那一处的取舍相同） */
function entriesOf(value: unknown): unknown[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => isRecord(item) && textOf(item["id"]) !== undefined);
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** 抛出去那一句里的「读到的是什么」：一份文档读成别的东西时，用户要看见是哪一种 */
function shapeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "数组";
  return typeof value;
}
