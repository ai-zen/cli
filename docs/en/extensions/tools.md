# Tools

Tools are the operations the Agent can call. Besides the built-in tools you can drop script files into the project directory or the data root to add user tools. This page lists the built-in tools and the other tools the host offers per session, then describes user tools.

## Built-in tools

Built-in tools have no name prefix; whether one is available depends on the assistant definition's `permissions.tools`, and tools that involve images or background tasks also require the host to have the corresponding capability:

| Tool | Effect |
|---|---|
| `cwd` | Return the session's working directory |
| `read` | Read a file or a line-column range of it; without a range a file over 300 KiB is refused with its size |
| `inspect_file` | Return only the file structure: line count, character count, line endings and so on, via streaming with no size limit |
| `write` | Write a file, creating missing parent directories |
| `edit` | Replace exactly one match; replace all matches when `is_replace_all` is true |
| `batch_edit` | Apply several replacements in one call; unmatched replacements report why while the others still apply |
| `exec` | Run a command in the session's working directory; `timeout` is required, in milliseconds and at most 10000 |
| `spawn` | Start a command and return its process id at once, without exit code or output |
| `view_image` | Send a local image to the model as an asset; remote addresses and `file://` links are not supported, download first |
| `generate_image` | Generate an image from a description and return it as an asset, without a URL or path |

## Other tools the host offers

The following tools are offered by the host per session and are also subject to `permissions.tools`:

| Category | Tools | Notes |
|---|---|---|
| Background tasks | `async_exec`, `async_cancel` | Commands beyond the `exec` limit; the result is pushed back to the session when it ends |
| Skills | `load_skill` | Read the body of a skill (see [Extensions: Skills](skills.md)) |
| MCP | `load_mcp`, `call_mcp_tool`, `read_mcp_resource`, `get_mcp_task_result`, `cancel_mcp_task` | Connect to and use MCP servers (see [Extensions: MCP servers](mcp.md)) |
| Session collaboration | `create_session`, `post_message`, `read_session_status`, `wake_session`, `update_session` | Create child sessions, send messages, check status (see [Sessions and collaboration](../sessions.md)) |
| Scheduled tasks | `schedule_create`, `schedule_list`, `schedule_update`, `schedule_delete` | Send a message or start a session on a schedule (see [Extensions: Scheduled tasks](schedules.md)) |
| Session search | `find_session_content`, `read_session_content` | Search and read back messages of older sessions (see [Sessions and collaboration](../sessions.md)) |

One-shot calls do not offer the background-task, session collaboration, schedule or session search tools.

## User tools

Put a `.js` or `.mjs` file into `<project>/.agents/tools/` or `<data root>/v2/tools/`; each file provides one tool. On the same file name the nearer directory wins; the host reads `.js` and `.mjs` files in file-name order and ignores other extensions.

```js
// <project>/.agents/tools/greet.mjs
export default {
  function: {
    name: "greet",
    description: "Return a greeting",
    parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
  exec: async (args) => `Hello, ${args.name}!`,
};
```

The host recognises the following export shapes in order (default export first, then the module itself):

| Shape | Content |
|---|---|
| Tool object | Non-empty string `name`, string `description`, object `parameters` and function `call` |
| `{ function, exec }` | `function` with a non-empty `name` and object `parameters`; `exec` is the tool callback |
| `{ function, callback }` | The same, with `callback` as the tool callback |

Loading rules:

- A file whose source contains no `export` is not executed and is skipped.
- The import has a 5 second timeout; `console.log`, `console.info` and `console.debug` go to stderr; `process.exit` and `process.abort` are blocked and count as a failed load.
- When a file fails to load, has an unrecognised export shape or reuses a tool name already taken by an earlier file, the host logs a line and skips that file; the other files still load.
- User tools require no domain; once they enter the model's capability list they are subject to `permissions.tools` like any other tool.

## Refreshing

After adding or editing a tool file, the host re-scans before every request (the default `autoRefreshTools` is `inner-loop-start`), or run `/reload` to apply it at once. See [Extensions](index.md).
