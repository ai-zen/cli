/**
 * 向导要的那三条 MCP 过程：列、写一条、删一条。
 *
 * ## 为什么不写 `api["config.mcp.list"].query(...)`
 *
 * 那三条在 **mcp 那一模块的过程表**上（`agents/packages/sdk/src/plugins/mcp/procedures.ts` 的
 * `mcpProcedures`，由插件在 `routes.register` 那一口登记），而那张表**不在 `@ai-zen/agents-sdk` 的
 * 出口上**（`index.ts` 出的过程表只有 `configProcedures` / `handoffProcedures` / `upgradesProcedures`
 * 那几张）。客户端的调用口是按「核心表 + 它声明的那几张模块表」派生的（`server-client/hostApi.ts`
 * 的 `hostApiOf`），声明不了那一张，`api` 的类型上就没有这三个名字 —— 而它在**运行期**也没有：
 * `hostApiOf` 是照着合并后的表逐格造对象，表上没有的名字取出来是 `undefined`。
 *
 * 所以这三笔按名字问，与 `src/commands/handlers.ts` 的 `mcpEntriesOf` 是同一处缺口、同一个绕法
 * （那一处只用到 `list`，这里多两笔写）。SDK 把 `mcpProcedures` 导出来、`connection.ts` 的
 * `openHost` 把它放进 `connectHostApi(..., [handoffProcedures, mcpProcedures])` 之后，这一份删掉、
 * 三处调用改回 `api["config.mcp.*"]` 即可 —— 那时入参与出参两道校验由调用口代做，这里不再有
 * 存在的理由。
 *
 * ## 为什么这里只判一格
 *
 * 绕开调用口意味着绕开了它对出参的校验（那是它的立身之本）。这一层只读答复里的 `servers` 那一格，
 * 所以只判那一格是数组：读成别的东西时说一句「宿主交回的不是一份服务器清单」，而不是让界面拿着
 * `undefined` 去 `.length` 然后上屏一个空列表。其余几格原样交给上层（上层本来就不读它们）。
 *
 * 缺这一条过程时抛一句人话，不返回空清单：空清单说的是「这个项目下一条 MCP 服务器都没有」，而那
 * 与「这条连接上根本没有这条过程」是两件事，混成一件之后用户在界面上看到的是「我的服务器哪去了」。
 */
import type { McpEditableScope, McpEntry, McpServerDefinition, McpScope } from "../../config.js";
import { MCP_SCOPE_OF } from "../../config.js";
import type { WizardApi } from "./types.js";

/** 一条过程在调用口上的那一格：两个动词都摆着，用哪个由这一条自己的 `kind` 定 */
interface WireCell {
  query(input: unknown): Promise<unknown>;
  mutate(input: unknown): Promise<unknown>;
}

/** 过程名只写在下面这三个常量上（本文件是那个缺口的全部落点，别处不写字面量） */
const LIST = "config.mcp.list";
const UPDATE = "config.mcp.update";
const DELETE = "config.mcp.delete";

function cellOf(api: WizardApi, name: string): WireCell {
  const cell = (api as unknown as Record<string, WireCell | undefined>)[name];
  if (cell === undefined) {
    throw new Error(
      `这条连接上没有「${name}」这一条过程：宿主那一侧没装 mcp 那一颗插件，` +
        `或者客户端的出口还没把那张模块表放出来（详见 tui/config-wizard/mcp-calls.ts）`,
    );
  }
  return cell;
}

/** 答复里那一份服务器清单（写口与读口交回的是同一格） */
function serversOf(name: string, answer: unknown): McpEntry[] {
  const servers = (answer as { servers?: unknown }).servers;
  if (!Array.isArray(servers)) {
    throw new Error(`「${name}」交回的不是一份服务器清单（读到的是 ${typeof servers}）`);
  }
  return servers as McpEntry[];
}

/** 这一层能写的那两条（界面上的「工作区」落到线上的哪一层由 `MCP_SCOPE_OF` 一处定） */
export function wireScopeOf(scope: McpEditableScope): McpScope {
  return MCP_SCOPE_OF[scope];
}

/** 列：这个项目下写在哪几层的 MCP 服务器（停用的也在里面） */
export async function listMcpServers(api: WizardApi, workspaceId: string): Promise<McpEntry[]> {
  return serversOf(LIST, await cellOf(api, LIST).query({ workspaceId }));
}

/** 写一条：同名即改、没有即加（宿主那一侧是同一件事） */
export async function saveMcpServer(
  api: WizardApi,
  workspaceId: string,
  scope: McpEditableScope,
  server: McpServerDefinition,
): Promise<McpEntry[]> {
  return serversOf(
    UPDATE,
    await cellOf(api, UPDATE).mutate({ workspaceId, scope: wireScopeOf(scope), server }),
  );
}

/** 删一条：只动这一层里的这一个名字 */
export async function removeMcpServer(
  api: WizardApi,
  workspaceId: string,
  scope: McpEditableScope,
  name: string,
): Promise<McpEntry[]> {
  return serversOf(
    DELETE,
    await cellOf(api, DELETE).mutate({ workspaceId, scope: wireScopeOf(scope), name }),
  );
}
