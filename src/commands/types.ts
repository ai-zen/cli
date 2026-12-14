/**
 * 命令面与外面那些层（斜杠菜单、覆盖层、会话登记）之间的形状。
 *
 * 为什么单独一份：这几格既不是线上的（宿主那一侧没有同名的一份），也不是镜像上的派生 —— 它们是
 * 命令层对界面的许诺。`SelectItem` 是选择器那一屏要画的一行，`WizardEntryStep` 是配置向导从哪一屏
 * 进，`CommandLiveSession` 是本进程挂着的一段会话（`/sessions` 与 `/kill` 要的那几格），
 * `CommandApi` 是命令面要调的过程表。
 *
 * 从不做什么：不在这里声明线上形状。`CommandApi` 从 SDK 的过程表派生（`HostApiOf`），
 * 每一条过程的名字与格子都只在表上写一次；这里只是把「命令面认哪几张模块表」那一句话说清。
 */
import type { handoffProcedures, upgradesProcedures } from "@ai-zen/agents-sdk";
import type { HostApiOf } from "@ai-zen/agents-sdk/server-client";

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
 * 命令面要调的那张调用口：核心表之外，它还要两张模块表。
 *
 * - `handoff`：交接那三条（`handoff.start` / `.cancel` / `.status`）—— 连接层已经声明了它；
 * - `upgrades`：`host.upgrade` 今天在 `upgrades` 那一颗模块的过程表上，不是核心表的名字。
 *
 * 这个类型是**接线那一侧的一句要求**：交进来的调用口必须按这两张表建出来，否则 `/handoff` 与
 * `/upgrade` 在这张类型上就不存在（运行期则是 `procedure-missing`）。少了 `mcp` 那一张表不是漏写：
 * `mcpProcedures` 今天不在 `@ai-zen/agents-sdk` 的出口上，客户端声明不了它，`/mcp` 那一处的读法
 * 写在 `handlers.ts` 的 `mcpEntriesOf`。
 */
export type CommandApi = HostApiOf<readonly [typeof handoffProcedures, typeof upgradesProcedures]>;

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
