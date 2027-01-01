# MCP 服务器

MCP（Model Context Protocol）服务器为 Agent 提供外部工具与资源。宿主读取若干处 `mcp.json`，把各层中的服务器合并成可用清单；服务器提供的工具不逐个进入模型的能力清单，而是由 Agent 在需要时先连接、再按名称调用。

## 用 `/mcp` 管理

`/mcp` 打开 MCP 服务器管理：列出某一作用域（`user` 或 `workspace`）中已配置的服务器，可新建、编辑、改名、启停与删除。

| 作用域 | 写入文件 |
|---|---|
| `workspace`（工作区） | `<工作区>/.ai-zen/mcp.json` |
| `user`（用户级） | `<数据根>/v2/mcp.json` |

其余层的同名定义只读，在该界面中会列出但不可修改。可修改的字段包括名称、传输方式（`stdio` / `http` / `sse`）、命令与参数或地址、环境变量、请求头与启用状态。

停用只是在该定义上写入 `disabled: true`，而不是删除该定义：删除条目后，较远层的同名服务器会重新生效。

## 配置文件与查找顺序

`mcp.json` 的格式为 `{ "mcp_servers": { "<名称>": { … } } }`：

```json
{
  "mcp_servers": {
    "demo": { "command": "node", "args": ["./server.mjs"], "env": { "TOKEN": "…" } },
    "remote": { "type": "http", "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer …" } }
  }
}
```

服务器按下列顺序查找，同名服务器取较近的一层：

| 层 | 文件 | 可在 `/mcp` 中修改 |
|---|---|---|
| 工作区 | `<项目>/.mcp.json` | 否 |
| 工作区（AI-Zen） | `<项目>/.ai-zen/mcp.json` | 是 |
| 工作区（agents） | `<项目>/.agents/mcp.json` | 否 |
| 用户级（AI-Zen） | `<数据根>/v2/mcp.json` | 是 |
| 用户级（agents） | `~/.agents/mcp.json` | 否 |

未写 `type` 时，有 `command` 视为 `stdio`，有 `url` 视为 `http`。宿主默认装配的 `mcp.json` 已包含 `socket-pty` 与 `chrome-devtools` 两个服务器。

## Agent 如何使用

- 先调用 `load_mcp` 连接指定服务器，取得它的工具、资源与技能清单；`include_manifest: false` 只建立连接，`reconnect: true` 断开现有连接后重新建立。
- 之后用 `call_mcp_tool`（服务器名、工具名、参数对象的 JSON 字符串）调用工具，或用 `read_mcp_resource` 读取资源；服务器名与工具名也可连写为别名 `mcp__<服务器>__<工具>`。
- 发起长时任务的调用会返回任务 id；结果自动推回本会话，也可用 `get_mcp_task_result` 取回、`cancel_mcp_task` 取消。
- 服务器请求用户填写参数时，终端界面会以表单浮层显示；一次性调用不处理表单，表单会保持待处理状态。

## 权限与生效

- 助手定义的 `permissions.mcps` 决定哪些服务器可用；`permissions.tools` 决定 MCP 相关工具是否可用。
- 修改 `mcp.json` 或用 `/mcp` 保存后无需重启：宿主在每次请求前自动重新扫描（默认设置 `autoRefreshTools` 为 `inner-loop-start`），或执行 `/reload` 立即生效。详见[扩展](index.md)。
