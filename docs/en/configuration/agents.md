# Assistant definitions and thresholds

An assistant definition describes an Agent: its system prompt, bound model, permissions and handoff thresholds. A session picks one definition at creation and keeps it until it ends; definitions live in `<data root>/v2/agents/<id>.json` (the file name is the id) and can also be viewed and edited in the Assistant definitions group of the configuration centre.

## Fields

| Field | Meaning |
|---|---|
| `name` | Display name; the id is used when absent |
| `description` | One line about what the definition is good at; it is listed line by line in the assistant parameter description of `create_session`, so keep it short |
| `messages` | Preset messages with at least one `role` of `system`; a new session's history starts with them |
| `model_id` | Bound model, may be empty (falls back to the global default model); must exist in the model catalog |
| `model_params.reasoning_level` | Default thinking level of sessions under this definition |
| `permissions` | The three permission dimensions: tools, skills, MCP (see below) |
| `token_thresholds` | `{ "handoff": …, "guard": … }`, the two token thresholds (see below) |
| `custom` | When `true`, the host stops syncing factory messages back into the definition |

## Permissions

`permissions` has one rule per dimension: `tools`, `skills` and `mcps`. Each dimension takes `allow` or `deny`:

```json
{
  "permissions": {
    "tools": { "allow": ["*", "greet"] },
    "skills": { "deny": ["handoff"] },
    "mcps": { "allow": ["socket-pty"] }
  }
}
```

- `allow` is a whitelist in which `*` means everything; `deny` is a blacklist in which `*` means nothing.
- A dimension that is not written denies everything: a definition with no `permissions` at all denies all dimensions.
- Writing both `allow` and `deny` in one dimension is invalid: writes are refused, and reads treat that dimension as deny-all.
- A capability excluded by permissions never enters the model's capability list: the model does not see it, rather than calling it and being refused.

## Factory definitions

At host start the host ensures the three factory definitions exist and syncs the factory prompts unless `custom` is `true`:

| Definition id | Purpose |
|---|---|
| `default` | Everyday assistant: does simple tasks itself and hands complex, multi-step or parallelisable work to other sessions |
| `router` | Splits and routes work: does only reading files and quick read-only checks itself and hands everything else to other sessions, reusing an existing session only when the task is directly related |
| `worker` | Executes the task it is handed and reports back; its tool permissions deny creating sessions |

`/agent` sets the definition that new sessions use by default (affecting only sessions created afterwards); with no argument it opens a picker. If a factory definition is damaged, edit it in the configuration centre, or delete the file and let the host write it again on the next start.

After an assistant definition changes, the host restarts the sessions running under that definition: the current round is interrupted, queued messages stay, and the new system prompt applies only to sessions created afterwards.

## Handoff and guard thresholds

Both thresholds are absolute token counts compared with the input token usage of the latest answer; the factory values are a handoff threshold of `400000` and a guard threshold of `800000`. Precedence: a per-session override > `token_thresholds` on the assistant definition > the factory values.

| Threshold | Meaning |
|---|---|
| Handoff threshold (`handoff`) | Soft threshold. Above it, the session's automatic handoff switch decides whether to hand off or ask |
| Guard threshold (`guard`) | Hard threshold. Compared before every request; at or above it the request is refused with the usage and the threshold stated |

- Both thresholds are edited in the Assistant definitions group of the configuration centre; when both are given, the handoff threshold must be smaller than the guard threshold.
- Automatic handoff behaviour is controlled by `/auto-handoff [off|on|smart]`; see [Sessions and collaboration](../sessions.md).
- At the guard threshold the host also pushes a warning notice to the session with the same text as the refusal.
