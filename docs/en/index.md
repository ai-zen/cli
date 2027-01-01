# AI-Zen CLI Documentation

`@ai-zen/cli` is the terminal client for AI-Zen: it connects to a local or remote host, lets you talk to the Agent in your terminal, manage sessions and configuration, and makes the whole host available to scripts and pipes. The client does not call models and stores no session data: sessions, history, model configuration, skills, tools and plugins all live on the host side.

These pages are written for users and follow the order — getting started, daily use, sessions and collaboration, extensions, configuration, scripts and troubleshooting. You can start from any entry in the table below.

## By task

| What you want to do | Read |
|---|---|
| Install, start for the first time and finish the first conversation | [Quick start](getting-started.md) |
| Connect to a host on another machine | [Quick start: connecting to a remote host](getting-started.md) |
| Learn keyboard shortcuts and interface behaviour | [Interface](interface.md) |
| Look up every command with its arguments, scopes and attributes | [Commands](commands.md) |
| Run several sessions in parallel, hand work to child sessions, compact a long context | [Sessions and collaboration](sessions.md) |
| Give the Agent on-demand instructions (skills, handoff templates) | [Extensions: Skills](extensions/skills.md) |
| Add script tools, or see which built-in tools the Agent has | [Extensions: Tools](extensions/tools.md) |
| Connect external MCP servers | [Extensions: MCP servers](extensions/mcp.md) |
| Change host behaviour with plugins: settings, capability sources, pipelines | [Extensions: User plugins](extensions/plugins.md) |
| Have the Agent run tasks or send reminders on a schedule | [Extensions: Scheduled tasks](extensions/schedules.md) |
| Add endpoints and models, adjust thinking effort, change assistant definitions and thresholds | [Configuration](configuration/index.md) |
| Call from scripts and pipes, or let the shell hand mistyped commands to AI | [Pipeline and hooks](pipeline.md) |
| Fix connection problems, refused commands and extensions that do not take effect | [Troubleshooting](troubleshooting.md) |

## Documentation structure

| Group | Pages |
|---|---|
| Getting started | [Quick start](getting-started.md) · [Interface](interface.md) · [Commands](commands.md) |
| Sessions | [Sessions and collaboration](sessions.md) |
| Extensions | [Overview](extensions/index.md) · [Skills](extensions/skills.md) · [Tools](extensions/tools.md) · [MCP servers](extensions/mcp.md) · [User plugins](extensions/plugins.md) · [Scheduled tasks](extensions/schedules.md) |
| Configuration | [Overview](configuration/index.md) · [Models and thinking effort](configuration/models.md) · [Assistant definitions and thresholds](configuration/agents.md) · [Settings and memory](configuration/settings.md) |
| Scripts | [Pipeline and hooks](pipeline.md) |
| Troubleshooting | [Troubleshooting](troubleshooting.md) |

Host deployment, tokens and relays belong to the `@ai-zen/agents-host` documentation; operations that use host capabilities from the terminal client are all described here.
