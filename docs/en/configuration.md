# Configuration

## Where the configuration lives

`<data root>` refers to the AI-Zen data directory: `~/.ai-zen` by default, changeable with the environment variable `AI_ZEN_DIR`. Configuration is stored in the following locations, grouped by who reads it:

| Storage location | Content | Written by |
|---|---|---|
| `<data root>/v2/settings.json` (the workspace layer is at `<workspace>/.ai-zen/settings.json`) | Preferences: language, tool output limit, automatic naming, global `default_model`, etc. Every field has registration information (key, type, default value, allowed range) | The client writes through the host's `settings.get` / `settings.set`, merged per field with the workspace layer taking precedence; only values the user has modified are written |
| `<data root>/v2/models.json` (JSONC) | Endpoints, text models and image models (the `models.*` group: `list` / `create` / `update` / `delete`; text and image models also have `reset`) | The client writes through `models.*` on the host |
| `<data root>/v2/agents/*.json` | Agent definitions | The client writes through the host interface |
| `<data root>/v2/cli/preferences.json` | Interface language and theme | Written by the CLI only |

The interface language and theme are not written to `settings.json`: that file is shared by all clients, so the CLI's own preferences are not stored there. The settings file is in JSONC format: an unknown key is reported once but left unmodified; if the file is damaged, the program runs with defaults and shows a notice.

## Configuration centre

Run `/config` to open the configuration centre: pick a group, edit what it shows, and pick "Done" to return to the chat:

| Group | Editable items |
|---|---|
| Endpoints | Name, Base URL, API key, description |
| Models | Endpoint, model name sent to the endpoint, available reasoning levels, vision, description |
| Image models | Endpoint, model name, default size, default quality |
| MCP servers | Transport, command and arguments, environment variables, request headers, enabled state |
| Agents | Name, description, bound model, thinking effort, handoff threshold, guard threshold, system prompt, permissions (`tools` / `skills` / `mcps`) |
| Settings | Preferences: language, automatic naming, tool output limit, defaults (agent, model, image model, migration model, naming model), display mode, idle bell, etc. |
| Plugins | Enable / disable built-in and user plugins (built-in plugins cannot be disabled; changes take effect after the host restarts) |

Each row of the Settings list shows only the short name and the current value; press `Enter` to open that setting's secondary screen, where its description and the choices are shown (switches, enumerations, numbers and text are all changed on the secondary screen). The plugin list is laid out in aligned columns showing the plugin ID, origin, enabled state and this run's state; press `Enter` on a user plugin to enable or disable it, and changes take effect after the host restarts.

When the host has no usable model or key at first start, the client goes straight into the first-run setup (the same wizard in its shortest form): choose a provider and enter its API key; after saving, the primary model of that endpoint becomes the default model.

Long text fields (the system prompt) open in an external editor when `Enter` is pressed. Validation runs before saving: a name cannot be empty, the model name under an endpoint cannot be empty, the Base URL must start with `http://` or `https://`, the API key cannot be empty, and an MCP server name cannot be the same as an existing server.

## External editor

`/editor` and the long text fields of the configuration centre open an external editor. The editor command is taken from `$EDITOR`, then `$VISUAL`; when neither is set, `notepad` is used on Windows and `vi` on other platforms.

## Model resolution

The model used by a session is resolved in the following three levels, stopping at the first match:

1. The session record's `model_id` ("this session" in `/model`)
2. The agent definition's `model_id` ("agent definition" in `/model`)
3. `default_model` in `settings.json` ("global" in `/model`, a settings-domain field)

When none of the three levels resolves a model, an error is reported and the message identifies which definition has no bound model. The system does not silently fall back to a factory model, so what the interface displays cannot differ from the model actually used for requests and billing.

Request parameters come from the model's `default_params`; the thinking level is taken from the session's `reasoning_level`, then the agent definition's `model_params.reasoning_level`, then the model's `default_params.reasoning_level` (a host-side rule, described in "Context and models" of the host documentation).

## Thinking effort

The levels available to `/think` are not fixed; they are read from the `reasoning_levels` field of the currently effective model (a model record in `<data root>/v2/models.json`) and intersected with the kernel list (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`). Whichever levels the intersection lists are the levels you can choose:

- Thinking can be turned off only when the record contains `off`; some models always think, and their records have no such level
- What is written to the configuration is the chosen level rather than each protocol's parameters: conversion between `reasoning_effort` and `thinking` is handled by the host according to the model's protocol family, and the client performs no conversion
- The level for this session is written to the session record's `reasoning_level`; choosing "follow model default" clears that field (the agent definition's `model_params.reasoning_level` and then the model's `default_params.reasoning_level` apply after that). The level for an agent definition is written to `model_params.reasoning_level`, leaving the other parameters unchanged

## Handoff thresholds

The thresholds can be configured on the agent definition's `token_thresholds`, and can also be overridden by the session record (`/config` modifies the agent definition; session-level overrides are written by `session.updateThresholds` on the host side):

| Threshold | Meaning |
|---|---|
| Handoff threshold (`handoff`) | Soft threshold. Once exceeded, the Agent performs a handoff when it becomes idle |
| Guard threshold (`guard`) | Hard threshold. Compared before every request; a request that reaches or exceeds it is refused |

The factory values are a handoff threshold of `400000` and a guard threshold of `800000` tokens (the `token_thresholds` of the factory agent definition). Both are absolute counts and are not scaled by the context window.

## API key

`/key` sets the key for a specific endpoint directly. The key is stored on the endpoint record in `<data root>/v2/models.json` (managed on the host side by `models.endpoints.*`, file mode `0600`) and is not written to interface preferences; it is also distinct from the access token used to connect to a host, which is stored in the host's credential table and managed by the host command `agents-host token create / list / revoke`.

## MCP servers

`/mcp` adds, removes, edits, enables and disables MCP servers. The file written depends on the layer the server originally belongs to:

| Layer | File | Editable here |
|---|---|---|
| Workspace host directory | `<workspace>/.ai-zen/mcp.json` | Yes |
| User level | `<data root>/v2/mcp.json` | Yes |
| Workspace root, shared workspace directory, shared home directory | the respective `mcp.json` | Read-only: files owned by other sources |

Renaming, changing the transport and disabling are all performed at this layer. Disabling only writes the `disabled` field of that definition rather than deleting it — deleting it would allow a same-named definition at a farther layer to take effect again.

No restart is required after modification: run `/reload`, or wait for the host to apply the change at the next refresh according to `autoRefreshTools`.

## Interface language

`/lang` switches the interface language and writes `<data root>/v2/cli/preferences.json`. The host language is a separate setting stored in the `language` field of `settings.json`; it affects text generated by the host (notices, forms, error messages). After connecting, the client synchronizes its own language to the host, so the two are normally the same.

## Interface theme

`/theme` switches the interface theme (`auto` / `dark` / `light`) and writes it to the `theme` field of `<data root>/v2/cli/preferences.json`. At startup `auto` picks light or dark from the terminal background colour (OSC 11 with a short timeout, then `COLORFGBG`); when neither answers, or when there is no TTY or the session is not interactive, it uses dark. A manual choice overrides auto-detection, and the detected result is not persisted. Client preferences are never written to `settings.json`.

## Default agent

`/agent` sets the default agent definition used by new sessions. This command does not change the definition used by the current session, nor does it change the model: the model bound in a definition belongs to the second resolution level and is different from a session-level model override.
