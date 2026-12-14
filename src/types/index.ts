/**
 * 界面那一层的类型出口：会话本地那几格、表单四格、通知的来源。
 *
 * 表单四格借 SDK 的（`form/types.ts` 的 `FormSchema` / `FormField` / `FormAction` / `FormAnswer`，
 * 与旧版客户端本地那四格逐格同形），这里只留旧版那两个名字给组件用 —— 形状只有一处声明，改名只
 * 发生在这个文件里。
 */
export type {
  FormAction as FormActionView,
  FormAnswer as FormAnswerView,
  FormField as FormFieldView,
  FormSchema as FormSchemaView,
} from "@ai-zen/agents-sdk";

export type {
  MessageInput,
  ModelState,
  NoticeLevel,
  NoticeTone,
  NoticeView,
  ThinkingState,
} from "./session.js";

/** 一条通知是谁说的：`app` 是界面自己发的那一条，`log` 是另外那一路（日志转通知那一条已经作废，取值留着） */
export type NoticeOrigin = "log" | "app";
