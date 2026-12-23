# AI-Zen CLI Documentation

`@ai-zen/cli` is the terminal client for an AI-Zen host. The pages below follow the order of the main tasks — connecting to a host, the interface, commands, configuration, pipelines and troubleshooting — so you can go directly to the page you need.

| Page | Contents |
|---|---|
| [Quick start](getting-started.md) | Installation, the connect screen, the run modes, the first conversation, exiting and exit codes |
| [Interface](interface.md) | Layout of the interface areas, all keyboard shortcuts, behaviour while the Agent is running, overlays |
| [Commands](commands.md) | Command groups and descriptions; the three scopes; command attributes |
| [Configuration](configuration.md) | Configuration storage locations, the three-level model resolution, thinking effort, the handoff and guard thresholds, MCP servers, interface language |
| [Pipeline and hooks](pipeline.md) | Output contract and exit codes of one-shot calls; the shell command-not-found hook |
| [Troubleshooting](troubleshooting.md) | Cannot connect to a host, refused commands, capabilities not taking effect, unresponsive keys, logs and upgrades |

The client does not call models and does not store session data: sessions, history and model configuration are all kept on the host side. For those topics, please refer to the documentation for `@ai-zen/agents-host`.
