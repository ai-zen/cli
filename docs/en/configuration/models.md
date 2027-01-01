# Models and thinking effort

This page covers how endpoints, models and API keys are configured, the order in which a session resolves its model, and how thinking levels are chosen.

## Endpoints and models

Endpoints, text models and image models are stored in `<data root>/v2/models.json` (JSONC with comments allowed, mode `0600`), and can also be edited entirely through the Endpoints, Models and Image models groups of the configuration centre, or via `/key`.

Factory entries already provide each provider's endpoint address and models, so only the API key needs filling in. Factory endpoints: OpenAI, Anthropic, Google Gemini, Zhipu, DeepSeek, Moonshot Kimi, Alibaba Cloud DashScope (Qwen), MiniMax, xAI, OpenRouter and OpenCode Go.

```bash
/key          # set the API key of an endpoint directly
```

When a key is filled in and `default_model` is not set yet, the host sets the model marked `primary` on that endpoint as the default model.

Rules:

- Factory endpoints can be edited (base URL and API key included) but not deleted, and text models cannot be added to, modified on or deleted from a factory endpoint. To use another address or another model, create a new endpoint in the configuration centre and attach models to it, where you can add, change and delete freely.
- Factory image models can be modified, but factory ids cannot be deleted; self-created image models can be deleted.
- An endpoint that still holds text or image models cannot be deleted.
- Deleting a model moves references such as the default model and naming model to a remaining model on the same endpoint; when the endpoint has none left, those references are unset.

The catalog file is shaped `{ "endpoints": [...], "text_models": [...], "image_models": [...] }`; each line is a record, a record with the same `id` overrides the factory entry and any other `id` is a custom entry. A model's `family` field selects the wire protocol: `chat-completions`, `openai-responses`, `openai-chat`, `anthropic-messages`, `deepseek-chat`, `zhipu-chat`, `opencode-go-chat`, `opencode-go-responses`. Field meanings for each endpoint and model are shown in the groups of the configuration centre.

## How the model is resolved

The model a session uses is resolved level by level; the first hit stops:

1. `model_id` on the session record (`/model` for this session)
2. `model_id` on the assistant definition (`/model a`)
3. `default_model` in `settings.json` (`/model g`)

When all three miss, an error names the definition that has no bound model. The host never silently picks a factory model, so what the interface shows always matches the model actually requested and billed.

`/model` has three scopes:

| Form | Scope | Effect |
|---|---|---|
| `/model`, `/model <model id>` | This session | This session only |
| `/model a [model id]` | Assistant definition | Sessions created under that definition afterwards |
| `/model g [model id]` | Global | Fallback when neither session nor definition binds a model |
| `/model r [model id]` | Same-model sessions | Every session on the host whose model matches this one (running sessions are left alone) |

A session resolves its model when it is created and records it, so changing the assistant definition or the global default affects only sessions created afterwards.

## Thinking effort

The levels available to `/think` are not fixed: the host reads `reasoning_levels` from the effective model and intersects it with the kernel list (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`). Whichever levels the intersection lists are the ones you can choose:

- `off` can only be chosen when the model record contains it; some models always think, and their records have no `off`.
- What is stored is the chosen level, not each protocol's parameters: the host converts between `reasoning_effort` and `thinking` according to the model's protocol family, and the client never converts.
- Precedence: the session's `reasoning_level` > the assistant definition's `model_params.reasoning_level` > the model's `default_params.reasoning_level`. Choosing "follow model default" clears the level on the session or the assistant definition.
- `/think` edits this session by default; with `a` it edits the assistant definition instead (for example `/think a high`), affecting sessions created afterwards.

## Request parameters

Request parameters come from the model's `default_params`, with the thinking level taken in the order above. The available levels for `/think` and the model list in the `/model` picker both come from the model catalog; after the catalog is re-read, the host refreshes the model choices of running sessions without a restart.
