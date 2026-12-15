/**
 * 「拉起本机宿主走到哪一步了」→ 屏幕上那一行字。
 *
 * 为什么单独一份映射：阶段名是 SDK 那个联合类型（`ensureHost` 的 `onStage`，外加连接层握完手之后
 * 报的 `connected`），词条是词典里的键 —— 两者各改各的，靠一个 `Record<ProgressStage, string>` 让
 * 「少写一档」在编译期就红。
 *
 * 进度是**不确定**的（PRD 原话）：不去解析下载器吐的字节数，所以这里只有阶段、没有百分比 —— 屏幕上
 * 不会出现一个动着的数字，那是在猜一件我们其实不知道的事。
 */
import type { HostLaunchStage } from "./server-client/index.js";

/** `connected` 不是「还在准备」：那一档一报，进度那一屏就该收了 */
export type ProgressStage = Exclude<HostLaunchStage, "connected">;

export const STAGE_TEXT: Record<ProgressStage, string> = {
  resolving: "download.stage.resolving",
  downloading: "download.stage.downloading",
  installing: "download.stage.installing",
  starting: "download.stage.starting",
};
