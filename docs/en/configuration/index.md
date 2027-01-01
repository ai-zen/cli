# Configuration

AI-Zen configuration falls into several kinds: interface preferences, scalar settings, the model catalog, assistant definitions, and extension files such as skills, tools and plugins. This page says where each kind lives, how the configuration centre edits them, and how interface language, theme and the external editor work.

## Where configuration lives

`<data root>` is the data directory of AI-Zen: `~/.ai-zen` by default, changeable with the `AI_ZEN_DIR` environment variable. Configuration is stored according to who reads it:

| Location | Content | Notes |
|---|---|---|
| `<data root>/v2/settings.json`; project layer `<workspace>/.ai-zen/settings.json` | Preferences: language, default model, refresh timing and so on | The project layer wins; only values you changed are written (see [Settings](settings.md)) |
| `<data root>/v2/models.json` | Endpoints, text models, image models | JSONC, mode `0600` (see [Models](models.md)) |
| `<data root>/v2/agents/<id>.json` | Assistant definitions | The file name is the id (see [Assistant definitions](agents.md)) |
| `<data root>/v2/memory/memory.md` | Cross-session memory | See [Settings and memory](settings.md) |
| `<data root>/v2/skills/`, `<data root>/v2/tools/`, `<data root>/v2/plugins/` | Skills, user tools, user plugins | See [Extensions](../extensions/index.md) |
| `<data root>/v2/cli/preferences.json` | Interface language and theme | Written by the CLI only |

Settings files are JSONC: an unknown key is reported once without being modified; a broken file runs on defaults and reports why.

## The configuration centre

Run `/config` to open the configuration centre, choose a group, make changes, and choose "完成" (done) to return to the session:

| Group | Editable items |
|---|---|
| Endpoints | Name, base URL, API key, description |
| Models | Endpoint, the model name sent to the endpoint, thinking levels, vision, description |
| Image models | Endpoint, model name, default size, default quality |
| MCP servers | Transport, command and arguments, environment variables, headers, enabled state (same as `/mcp`) |
| Assistant definitions | Name, description, bound model, thinking level, handoff threshold, guard threshold, system prompt, permissions (tools / skills / MCP) |
| Settings | Preferences: language, automatic naming, tool output limit, default assistant, default model, display mode, idle bell, refresh timing and more |
| Plugins | Enable / disable built-in and user plugins; built-in plugins cannot be disabled |

Each row of the Settings list shows the name and current value; press `Enter` to open the setting's own screen, which shows the description and the choices — toggles, enums, numbers and text are all edited there. The plugin list is column-aligned, showing plugin id, origin, enabled state and running state; press `Enter` on a user plugin to toggle it.

On first start, when the host has no usable model or key, the client enters first-run setup directly (the same wizard in its shortest form): choose a provider, enter the API key, and the endpoint's primary model becomes the default model.

The host validates before saving: a name cannot be empty, the model name under an endpoint cannot be empty, the base URL must start with `http://` or `https://`, the API key cannot be empty, and an MCP server name cannot duplicate an existing server.

## Interface language

`/lang` switches the interface language and writes it to `<data root>/v2/cli/preferences.json`. The host language is a separate setting in the `language` field of `settings.json`, affecting text the host generates (notices, forms, error messages). The client syncs its language to the host on connect, so the two usually match.

## Interface theme

`/theme` switches the interface theme (`auto` / `dark` / `light`) and writes the `theme` field of `<data root>/v2/cli/preferences.json`. `auto` detects the terminal background at startup (OSC 11 with a short timeout, falling back to `COLORFGBG`) and uses dark when it cannot tell, when there is no TTY, or in non-interactive runs; a manual choice wins over detection, and the detection result is never written.

## External editor

`/editor` and the long-text fields of the configuration centre open an external editor: `$EDITOR` first, then `$VISUAL`; when neither is set, Windows uses `notepad` and other platforms use `vi`.
