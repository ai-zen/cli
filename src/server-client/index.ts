/**
 * 连接层与镜像：这一笔只交这两样东西。
 *
 * 一条能连上宿主的连接（`connection.ts`：发现、连上、断了重新发现），一份把 `session.update` 那
 * 十四个变体折成「界面要读的那份状态」的镜像（`mirror.ts`，另一份是整张表那一条流的口）。
 * 它们上面的一切 —— Ink 组件、`/` 命令、stdio 模式 —— 在后面的笔里接在这一层上，
 * 所以这一层不认识界面，也不认识任何一个过程名（名字全部从 SDK 的过程表派生）。
 */
export { openHost } from "./connection.js";
export type { HostHandles, OpenHostOptions } from "./connection.js";
/**
 * 拉起的阶段名从这一格转出：那一格的类型是 SDK 的 `HostLaunchStage`（`ensureHost` 的 `onStage`），
 * 客户端这一侧凡是要按阶段画字的（`host-stage.ts` 的 `STAGE_TEXT`）都从这一份取，不各自从 SDK 引 ——
 * 那样「阶段名」这件事就在两处有了两个名字。
 */
export type { HostLaunchStage } from "@ai-zen/agents-sdk/server-client";
export { SessionListMirror, SessionMirror } from "./mirror.js";
export type {
  MessageStream,
  MirrorState,
  SessionMirrorSnapshot,
  SessionOpenView,
  StreamEnd,
  SubAgentColumn,
} from "./mirror.js";
