# Settings and memory

This page covers the two layers of preference settings, the common settings, and cross-session memory.

## Settings files

Settings come in two layers, both JSONC (comments allowed):

| Layer | File | Notes |
|---|---|---|
| Project level | `<workspace>/.ai-zen/settings.json` | Applies to that workspace only and wins over the user layer |
| User level | `<data root>/v2/settings.json` | Applies to every workspace on the host |

Reading resolves **project > user > factory default**. Settings are edited through the Settings group of the configuration centre (written to the user layer), or by editing the project file directly; the project file is re-read whenever that workspace's settings are read, while the user file is read at host start, so a direct edit to the user file needs a host restart to take effect. Keys the host does not recognise are reported and ignored; a layer whose file cannot be read is treated as unset.

## Common settings

| Key | Values | Default | Meaning |
|---|---|---|---|
| `language` | `en`, `zh` | `en` | Language of host output (notices, errors, prompts) |
| `auto_title` | boolean | `true` | Name a new session from its first answer |
| `max_tool_output` | number | `32768` | Characters of one tool call result given to the model |
| `default_agent` | assistant definition id | `default` | Definition used when none is given (what `/agent` edits) |
| `default_model` | model id or empty | empty | Model used when neither the session nor its definition binds one |
| `default_image_model` | image model id | `cogview-4` | Image model used when none is given |
| `naming_model` | model id or empty | empty | Model for automatic naming and `/title`; empty means the session's own model |
| `view_mode` | `detailed`, `brief` | `detailed` | Detail level of terminal replies (toggled by `/brief`) |
| `bell_on_idle` | boolean | `true` | Ring the terminal bell when a round ends or an answer is needed, if no key has been pressed for ten seconds |
| `child_reclaim_minutes` | number, 0 or more | `10` | Idle minutes after which a leaf child session's Agent is stopped (record and history kept); `0` never reclaims |
| `attend_silences_reply` | boolean | `true` | Whether viewing a child session silences its automatic replies to the parent session |
| `autoRefreshTools` | `inner-loop-start`, `outer-loop-start`, `off` | `inner-loop-start` | When new skills, tools or MCP servers become visible to the model |
| `keep_awake` | boolean | `true` | Keep the machine from idle sleep while scheduled tasks are enabled (the display can still turn off) |
| `aborted_strategy` | `keep`, `drop` | `keep` | Whether an interrupted round is kept in the next request or dropped whole |
| `default_migration_model` | model id | `deepseek-flash` | Model used for migration |

`default_agent`, `default_model`, `default_image_model`, `naming_model` and `default_migration_model` are references: the id written must exist in the model catalog or the assistant definitions, otherwise the write is refused.

## Memory

The memory file is `<data root>/v2/memory/memory.md`, written in Markdown; when it exceeds 4096 characters, only the first 4096 characters are used, with a note saying so.

- Memory is read only when a **root session is created** and at a **root handoff**, and injected into the context as one hidden message; child sessions created by another session do not read memory.
- After editing memory, a new session or `/handoff` on a root session picks up the new content; sessions already open keep the old memory.
- You can let the Agent edit the memory file in a conversation, or edit it yourself.
