/**
 * 命令面与外面那些层（斜杠菜单、覆盖层、会话登记）之间的形状。
 *
 * 为什么单独一份：这几格既不是线上的（宿主那一侧没有同名的一份），也不是镜像上的派生 —— 它们是
 * 命令层对界面的许诺。`SelectItem` 是选择器那一屏要画的一行，`WizardEntryStep` 是配置向导从哪一屏
 * 进，`CommandLiveSession` 是本进程挂着的一段会话（`/sessions` 与 `/kill` 要的那几格），
 * `CommandApi` 是命令面手上的调用口。
 *
 * 从不做什么：不在这里声明线上形状，也不自己列一张「命令认哪几张模块表」的清单 ——
 * `CommandApi` 就是连接那一层的 `HostHandles["api"]`（那四张表已经静态写全）。自列一份就是两处
 * 清单，表上多一张的时候这里少一张，症状是「这一条命令在接线那一侧编不过」而看不出为什么。
 */
import type { HostHandles } from "../server-client/index.js";
import type { McpEditableScope } from "../config.js";
import type { SessionState } from "../session.js";

export interface SelectItem<T> {
  label: string;
  value: T;
  hint?: string;
  icon?: string;
}

export type WizardEntryStep =
  | { kind: "menu" }
  | { kind: "mcp"; scope: McpEditableScope }
  | { kind: "edit"; field: "apiKey"; endpointId: string };

/**
 * 命令面手上的调用口：与连接那一层同一份（核心表 + 那一层声明的模块表）。
 *
 * 为什么不在这里自己列「命令认哪几张表」：那张清单只有 `connection.ts` 一处（`HOST_ROUTES`）。在这里
 * 再写一份，它添一张而这里漏添时，症状是「接线那一侧传进来的调用口编不过」—— 那一句报错指的不是
 * 真原因。
 */
export type CommandApi = HostHandles["api"];

/**
 * 本进程挂着的一段会话，命令层读的那几格。
 *
 * 为什么命令层不直接读 `ChatSession`：这一段会话正在跑的是另一个对象（会话登记里的那一条），
 * 而 `/sessions` 与 `/kill` 要看的是**全部**挂着的那几段 —— 只有一段是当前那一段。所以这几格是
 * 结构性的一份：谁挂着会话谁交得出它，命令层不认它是什么类。
 *
 * `state` 与 `ChatSession.state` 是同一格（`working` / `pending` / `idle`，`null` 是没有活物）。
 */
export interface CommandLiveSession {
  readonly sessionId: string;
  readonly name: string;
  readonly state: SessionState | null;
  readonly alive: boolean | null;
  /** 正在跑的那一步说给人听的那一句；没有就是 `null` */
  readonly phaseText: string | null;
  readonly inboxPending: number;
}
