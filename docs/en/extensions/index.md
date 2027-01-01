# Extensions

Every AI-Zen extension is files on disk: skills, user tools, MCP servers, user plugins and scheduled tasks each have their own location and format, and changes need no reinstall. This page lists the extension points, when a change takes effect, how precedence works and how permissions limit what the Agent can see.

## Extension points

| Extension point | Purpose | Location | Details |
|---|---|---|---|
| Skills | On-demand instructions, conventions and templates | `<project>/.ai-zen/skills/<id>/SKILL.md` and other directories | [Skills](skills.md) |
| User tools | Add one tool with one script file | `<project>/.agents/tools/*.mjs`, `<data root>/v2/tools/*.mjs` | [Tools](tools.md) |
| MCP servers | Connect external tools and resources | `<project>/.ai-zen/mcp.json`, `<data root>/v2/mcp.json` and other layers | [MCP servers](mcp.md) |
| User plugins | Change host behaviour: settings, capability sources, pipeline hooks, procedures | `<data root>/v2/plugins/<id>/plugin.json` | [User plugins](plugins.md) |
| Scheduled tasks | Have the Agent send a message or start a session at a given time | Created by the Agent through the schedule tools | [Scheduled tasks](schedules.md) |
| Assistant definitions | System prompt, model, permissions and thresholds | `<data root>/v2/agents/<id>.json` | [Configuration: Assistant definitions and thresholds](../configuration/agents.md) |
| Model catalog | Endpoints, text models and image models | `<data root>/v2/models.json` | [Configuration: Models and thinking effort](../configuration/models.md) |
| Settings | Preferences such as language, default model and refresh timing | `<data root>/v2/settings.json`, `<project>/.ai-zen/settings.json` | [Configuration: Settings and memory](../configuration/settings.md) |
| Memory | Cross-session memory | `<data root>/v2/memory/memory.md` | [Configuration: Settings and memory](../configuration/settings.md) |

## When a change takes effect

- **Skills, user tools, MCP servers**: by default they are re-scanned before every request (the `autoRefreshTools` setting is `inner-loop-start`), so a new or edited file is visible on the next request; `outer-loop-start` makes it visible when the next batch starts; `off` disables automatic scanning and needs `/reload`.
- **Model catalog and assistant definitions**: re-read during the same refresh. Editing an assistant definition on disk affects sessions created or reopened afterwards; saving it in the configuration centre additionally restarts the sessions running under that definition.
- **Settings**: the project-level file is re-read every time the workspace's settings are read; the user-level file is read when the host starts, so editing it directly needs a host restart — usually it is simpler to change it in the configuration centre.
- **Memory**: read only when a root session is created and at a root handoff; a new session or a handoff picks up your edits, while the current session keeps the old content.
- **User plugins**: loaded when the host starts or when you enable them in the Plugins group of the configuration centre. After editing plugin files, disable and enable the plugin again in that group; factory plugins cannot be disabled.
- **Scheduled tasks**: creating, editing, enabling or disabling and deleting take effect immediately.

`/reload` re-reads the model catalog and assistant definitions and makes every source re-scan the current workspace; its reply says what was refreshed, and lists any workspace not refreshed and files that could not be read.

## Precedence

The same kind of configuration can exist at the project level (inside the workspace directory, applying to that project only) and at the user level (under the data root, applying to every project on the host). A same-named item resolves to the nearer layer: project over user, inner directory over outer.

| Project level | User level |
|---|---|
| `<project>/.ai-zen/skills/<id>/SKILL.md`, `<project>/.agents/skills/<id>/SKILL.md` | `<data root>/v2/skills/<id>/SKILL.md`, `~/.agents/skills/<id>/SKILL.md` |
| `<project>/.agents/tools/` | `<data root>/v2/tools/` |
| `<project>/.mcp.json`, `<project>/.ai-zen/mcp.json`, `<project>/.agents/mcp.json` | `<data root>/v2/mcp.json`, `~/.agents/mcp.json` |
| `<project>/.ai-zen/settings.json` | `<data root>/v2/settings.json` |

`<data root>` defaults to `~/.ai-zen` and can be changed with the `AI_ZEN_DIR` environment variable.

## Permissions

Each assistant definition configures permissions for tools (`tools`), skills (`skills`) and MCP servers (`mcps`). Each dimension takes exactly one kind of rule:

- `allow` is a whitelist in which `*` means everything; `deny` is a blacklist in which `*` means nothing.
- A dimension that is not written denies everything.
- A capability excluded by permissions never enters the model's capability list: the model does not see it, rather than calling it and being refused.

Permissions are edited in the Assistant definitions group of the configuration centre (see [Configuration: Assistant definitions and thresholds](../configuration/agents.md)). Reasons for exclusions are written to the host log `<data root>/v2/logs/app.log`.

## Limits of one-shot calls

A one-shot call without the interface (`ai "…"`) has no session, so it does not offer the session collaboration, background-task, schedule or session search tools; the remaining capabilities follow the permissions of the assistant definition used for that call.
