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
export { SessionListMirror, SessionMirror } from "./mirror.js";
export type {
  MessageStream,
  MirrorState,
  SessionMirrorSnapshot,
  SessionOpenView,
  StreamEnd,
  SubAgentColumn,
} from "./mirror.js";
