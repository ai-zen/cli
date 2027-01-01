# MCP servers

MCP (Model Context Protocol) servers give the Agent external tools and resources. The host reads the `mcp.json` files of several layers and merges their servers into the available list; a server's tools do not enter the model's tool list one by one — the Agent connects to the server when needed and then calls its tools by name.

## Managing with `/mcp`

`/mcp` opens MCP server management: it lists the servers configured in one scope (`user` or `workspace`) and lets you create, edit, rename, enable or disable and delete them.

| Scope | File written |
|---|---|
| `workspace` | `<workspace>/.ai-zen/mcp.json` |
| `user` | `<data root>/v2/mcp.json` |

Same-named definitions in other layers are read-only: they are listed but cannot be changed there. Editable fields include the name, transport (`stdio` / `http` / `sse`), command and arguments or address, environment variables, headers and enabled state.

Disabling writes `disabled: true` into the definition instead of deleting it: deleting the entry would make a same-named server from a farther layer take effect again.

## Configuration files and lookup order

An `mcp.json` file is shaped `{ "mcp_servers": { "<name>": { … } } }`:

```json
{
  "mcp_servers": {
    "demo": { "command": "node", "args": ["./server.mjs"], "env": { "TOKEN": "…" } },
    "remote": { "type": "http", "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer …" } }
  }
}
```

Servers are looked up in the following layers, and a same-named server resolves to the nearer layer:

| Layer | File | Editable in `/mcp` |
|---|---|---|
| Workspace | `<project>/.mcp.json` | no |
| Workspace (AI-Zen) | `<project>/.ai-zen/mcp.json` | yes |
| Workspace (agents) | `<project>/.agents/mcp.json` | no |
| User (AI-Zen) | `<data root>/v2/mcp.json` | yes |
| User (agents) | `~/.agents/mcp.json` | no |

Without `type`, a server with `command` is `stdio` and one with `url` is `http`. The `mcp.json` assembled by default ships two servers, `socket-pty` and `chrome-devtools`.

## How the Agent uses them

- First call `load_mcp` to connect to a server and get its tools, resources and skills; `include_manifest: false` only connects, and `reconnect: true` drops the existing connection and opens a new one.
- Then call a tool with `call_mcp_tool` (server name, tool name and the arguments as a JSON object string), or read a resource with `read_mcp_resource`; the server and tool names may also be joined into the alias `mcp__<server>__<tool>`.
- A call that starts a long-running task returns a task id; the result is pushed back to the session automatically and can also be fetched with `get_mcp_task_result`, or cancelled with `cancel_mcp_task`.
- When a server asks the user for input, the terminal shows a form overlay; a one-shot call does not answer forms, which stay pending.

## Permissions and refreshing

- The `permissions.mcps` list on the assistant definition decides which servers are usable; `permissions.tools` decides whether the MCP-related tools are available.
- After editing `mcp.json` or saving with `/mcp`, nothing needs a restart: the host re-scans before every request (the default `autoRefreshTools` is `inner-loop-start`), or run `/reload` to apply it at once. See [Extensions](index.md).
