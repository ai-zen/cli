/**
 * 界面读的那几格本地形状：会话层折出来、组件直接画的东西。
 *
 * 为什么在这里而不在 SDK：这几格是**客户端对界面的诺**（模型显示成什么、通知的语气收成哪三档、
 * 输入框里那一份草稿长什么样），线上没有同名的一份。凡线上有的，这里一律借过来（`NoticeView` 就是
 * 镜像那一列的别名），不抄第二份 —— 抄漏一格不报错，只让界面安静地少一个字段。
 *
 * 已经有人声明的那几格不在这里：`InboxItem` / `WorkspaceFiles` / `FileEntry` 在 `session.ts`，
 * 子代理那一栏（`SubAgentColumn`）与排队区、表单在 `server-client/mirror.ts`，会话状态三档是内核的
 * `AgentNS.AgentState`。
 */
import type { AgentNS } from "@ai-zen/agents-core";

import type { SessionMirrorSnapshot } from "../server-client/index.js";

/**
 * 思考档此刻的现状：可选的是哪几档、选中的是哪一档、这一档是从哪儿来的。
 *
 * `source` 四档不是四种状态而是四个来路：`following_default` 是没设过（跟随模型默认），`manual` 是
 * 用户点名设了一档，`custom` 是手改过参数、凑不成任何一档，`not_adjustable` 是这条模型没有档位。
 * `custom` 与 `following_default` 不能合成一档：前者是用户改过，后者是用户没设过，说成一样会让
 * 用户以为自己那份没生效。
 */
export interface ThinkingState {
  levels: readonly string[];
  selected: string | null;
  source: "following_default" | "manual" | "custom" | "not_adjustable";
  params: Record<string, unknown>;
}

/**
 * 状态栏身份块里的模型那一格。
 *
 * `vision` 是「这个模型收不收图」（`/model` 那类地方据此决定要不要让用户贴图）；`source` 说的是这个
 * 模型是谁定的：定义上绑的那一条，还是这一段会话自己覆盖的。
 */
export interface ModelState {
  modelId: string | null;
  name: string;
  vision: boolean;
  source: "agent" | "session";
}

/**
 * 一条通知（`notice.list` 那一行与 `_notice` 那一片逐格同形，形状只有线上那一处声明）。
 *
 * `sessionId` 两档「没有」都收（`string | null | undefined`）：旧版写 `null`，今天写「这一格不出现」
 * （`@ai-zen/agents-sdk` 的 `notice/records.ts`）。按 `!== null` 判全局的那一版会把今天这一档读成
 * 「属于某一段」，于是全局通知上屏之后又被逐条删掉 —— 读的一方一律按 `!= null` 判。
 */
export type NoticeView = SessionMirrorSnapshot["notices"][number];

export type NoticeLevel = NoticeView["level"];

/** 通知栏的三档语气：四档的 `success` 归 `info`（一片红字里分不出哪条真出事） */
export type NoticeTone = "info" | "warn" | "error";

/** 一份要投出去的正文：文字或者段数组，外加已经在素材域里的那几份（撤回回填、粘贴草稿） */
export interface MessageInput {
  content: AgentNS.MessageContent;
  assetIds?: string[];
}
