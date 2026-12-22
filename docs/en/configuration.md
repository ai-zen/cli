# Configuration

Configuration is stored in two places, divided by who needs to read it:

| Where it lives | Content | Written by |
|---|---|---|
| `<data root>/v2/settings.json` (the workspace layer is in `<workspace>/.ai-zen/settings.json`) | Preferences: language, tool output limit, auto-title, the global `defaultModel`… every field is registered (key / type / default / value set) | The client, through the host's `settings.get` / `settings.set`; merged per field, workspace layer wins; only values the user changed are written |
| Three entity groups in the database | Endpoints, text models, image models (`models.*`, 14 procedures: `list` / `create` / `update` / `delete`, plus `reset` for text and image models) | The client, through the host's `models.*` |
| `<data root>/v2/agents/*.json` | Agent definitions | The client, through the host's procedures |
| `<data root>/v2/cli/preferences.json` | Interface language | The CLI alone |

The interface language does not go into `settings.json` — that file is shared across clients. The settings file is JSONC: an unknown key is named once but left alone, and a broken file runs on defaults and says so.

## The configuration centre

`/config` opens the configuration center, where five kinds of settings are managed:

| Group | Editable |
|---|---|
| Endpoints | Name, base URL, API key, description |
| Models | Endpoint, model name sent to the endpoint, reasoning preset, handoff threshold, guard threshold, vision support |
| Image models | Endpoint, model name, default size, default quality |
| Agent definitions | Name, description, system prompt, bound model, the three permission dimensions |
| MCP servers | Transport, command and arguments, environment variables, headers, enabled state |

Long text fields (system prompt, parameter schema) open an external editor on `Enter`. Validation happens before saving: the name cannot be empty, the base URL must start with `http://` or `https://`, the API key cannot be empty, and the parameter schema must be a JSON object.

## Three-level model resolution

Which model a session uses is resolved in three levels, first hit wins:

1. The session row's `modelId` ("this session" in `/model`)
2. The agent definition's `modelId` ("agent definition")
3. `defaultModel` in `settings.json` ("global", the settings-domain field)

When all three are empty it fails, and the error names the definition that has no bound model. It does not quietly fall back to a factory model — that would show A in the interface while the request and the bill went to B.

Parameters follow the level the model came from: when the session overrides the model, the `modelParams` on the agent definition are not merged in. Parameters meant for the old model would be rejected by the endpoint.

## Thinking levels

The levels available to `/think` are not hard-coded; they come from `reasoningLevels` on the model row in the store. Whatever levels that row lists are the ones on offer:

- Turning thinking off requires `off` (or `none`) in that list. A model that always thinks simply has no such level
- Choosing "follow model default" clears `modelParams.reasoningLevel` and leaves the other parameters alone
- What goes into the configuration is the chosen level, not each provider's parameters: the host translates `reasoning_effort` versus `thinking` for the model's own family, and the client does not touch it

## Handoff thresholds

Both thresholds can be written on the model definition or overridden per session (the configuration centre edits the former; session overrides are written by the handoff-related entry points):

| Threshold | Meaning |
|---|---|
| Handoff threshold (`handoff`) | Soft line. Crossed, the agent hands off when it is idle |
| Guard threshold (`guard`) | Hard line. Compared before every request; crossing it rejects the request |

The factory values are `400000` for the handoff line and `800000` for the guard line. Both are absolute token counts, not a share of the context window.

## API keys

`/key` sets one endpoint's key in place. The key is kept on the host side on the endpoint's own row (the data behind `models.endpoints.*`); it is not written into the interface preferences. It is not a credential in the sense of connecting to a host either — that one lives on the host side too, see `/upgrade` and the host documentation.

## MCP servers

`/mcp` adds, removes, edits, enables and disables servers. Which file is written depends on the layer the server came from:

| Layer | File | Editable from here |
|---|---|---|
| Workspace host directory | `<workspace>/.ai-zen/mcp.json` | Yes |
| User level | `<data root>/v2/mcp.json` | Yes |
| Workspace root, workspace shared directory, home shared directory | the respective `mcp.json` | Read-only: owned by other sources |

Renaming, changing the transport and disabling all happen here. Disabling writes `disabled` on that entry rather than removing it — removing it would let a farther definition of the same name come back to life, which is not what you asked for.

No restart is needed after editing: use `/reload`, or wait for the host's `autoRefreshTools` refresh.

## Language

`/lang` switches the interface language and writes `<data root>/v2/cli/preferences.json`. The host's language is a separate setting: it lives in `language` in `settings.json` and affects text the host produces (notices, forms, error messages). The client syncs its own language to the host once it connects, so the two normally agree.

## Default agent

`/agent` sets which agent definition new sessions default to. It does not change the definition this session uses, and it does not change the model: the model bound in a definition is the second resolution level, which is a different thing from this session's model override.
