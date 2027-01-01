# Commands

Enter `/` to open the candidate menu and `/help` to list all commands in a scrollable panel (grouped into session, run control, configuration and models, and other, each with its usage); `/help <command>` shows the usage, description and attributes of one command. Commands are handled by the client: the host provides only a method table and does not recognize command names such as `/revert` or `/pin`. `/mcp` and `/handoff` appear in the command list only when the host provides the corresponding capability (`mcp` / `handoff`); commands that manage the host, such as `/upgrade` and `/shutdown`, do not depend on the host module list and are always there.

## Common tasks

```text
/model glm-5.3            # switch the model (this session only)
/think high               # raise the thinking effort (this session only)
/low check the edge cases once more   # queue at low priority: taken after the current answer finishes
/revert                   # take back a message you sent, edit and resend
```

```text
/sessions                 # switch to another running main session
/sessions ms              # include sub-sessions
/load s                   # open a stopped sub-session
/rename refactoring plan  # rename the current session
/kill                     # terminate the Agent, keeping the session and its history
```

## Sessions

| Command | Effect |
|---|---|
| `/new` | Create a new session |
| `/load` | Open a session that is not running (main sessions by default; `s` sub-sessions, `ms` both; `a` spans workspaces) |
| `/sessions` (`/ps`) | List running sessions and switch between them (main sessions by default; `s` sub-sessions, `ms` both; `a` spans workspaces) |
| `/pin` | Pin or unpin the current session |
| `/rename <name>` | Rename the current session |
| `/title` | Have the model give the session a new name |
| `/revert` | Take back a message you sent so it can be edited and sent again |
| `/kill` | Terminate the current session's Agent while keeping its history |
| `/delete-history` | Delete history sessions without activity for more than the given number of days, together with their records, messages and assets |
| `/gc` | Reclaim idle leaf child sessions now (only stops agents in memory; records and history stay) |
| `/delete` | Delete the current session, including its messages and assets |

`/new`, `/load` and `/sessions` do not interrupt a running session: switching views does not interrupt the original session, which continues to run in the background. For the full description of working across sessions, see [Sessions and collaboration](sessions.md).

`/sessions` lists only running sessions and `/load` only sessions that are not running; both look at the current workspace's main sessions by default. Flags are letters: `m` main sessions, `s` sub-sessions, `ms` both, and adding `a` spans workspaces (for example `/ps msa`, `/load s`).

`/kill` and `/delete` differ in whether data is retained: `/kill` only terminates the Agent, keeping both the history and the session record available after the next wake; `/delete` removes the session record, messages and assets, and cannot be undone.

`/delete-history [days] [s|m|sm]` deletes sessions inactive for more than the given number of days, judged by last activity time; sessions that are still running are left alone. This cannot be undone, and it lists how many sessions match and asks for confirmation first. Days default to 3 and the flag defaults to `s`: `s` deletes child sessions only, `m` main sessions only, and `ms` or `sm` both (separate tokens like `s m` work too). For example, `/delete-history 7` deletes child sessions inactive for more than seven days and `/delete-history 3 m` deletes main sessions inactive for more than three days.

`/gc` reclaims right away every non-root leaf child session that is idle, unattended and not handing off, regardless of the idle limit and of the host setting `child_reclaim_minutes` (that setting governs automatic reclaim every minute; `0` disables automatic reclaim). Root sessions are not touched, and session records, messages and history are kept so the sessions can be woken again.

`/rename` modifies the name field in the session record; `/title` has the model read the current conversation and rename the session. Automatic naming runs only after the first answer finishes; to change the name afterwards, use `/title` or `/rename`.

## Runtime control

| Command | Effect |
|---|---|
| `/clear` | Clear the screen (clears the display only) |
| `/free` | Clear the inbox (messages not yet sent) |
| `/low <text>` | Send the text at **low priority**: it is taken only after the current answer finishes, behind normal messages |
| `/brief` | Toggle the **brief / detailed** display modes (written to the host setting `view_mode`, retained across restarts): brief mode collapses thinking and tool calls into single echo lines and leaves one summary line when the round ends |
| `/handoff` | Generate the handoff document and switch to a new context |

`/clear` and `/free` serve different purposes: the former clears the display, while the latter clears messages that have not yet been sent.

`/handoff [self|summary]` takes an optional handoff method, asked for with a picker when left out: `self` continues writing the handoff document in this session, `summary` writes it in a separate call. After the document is written the session switches to a new context and the original context is kept as an archived session.

## Configuration and models

| Command | Effect |
|---|---|
| `/config` | Open the configuration centre: endpoints, models, image models, MCP servers, agent definitions, settings and plugins (see [Configuration](configuration/index.md)) |
| `/model` | Switch the model (this session by default; `a` agent definition; `g` global; `r` same-model sessions) |
| `/think` | Switch thinking effort |
| `/auto-handoff [off\|on\|smart]` | Set the automatic handoff switch of this session |
| `/agent` | Set the default agent definition (affects new sessions only) |
| `/key` | Set an endpoint's API key |
| `/mcp` | Manage MCP servers: add, remove, edit, enable and disable (see [Extensions: MCP servers](extensions/mcp.md)) |
| `/lang` | Switch the interface language |
| `/theme` | Switch the interface theme (`auto` / `dark` / `light`; stored in the CLI's local preferences, not in host settings) |

`/auto-handoff` opens a picker with three choices (starting at the current switch) when no argument is given: `off` attaches a form asking how to hand off once usage passes the handoff line, `on` starts a self handoff directly, and `smart` starts a self handoff only while nobody is attending the session and asks otherwise. The value can also be given right after the command. A root session starts at `off` and a session created by another session starts at `smart`.

`/model` provides three scopes, selected by its arguments:

| Form | Scope | Written to | Effect |
|---|---|---|---|
| `/model`, `/model <model id>` | This session | The session record's `model_id` | This session only |
| `/model a [model id]` | Agent definition | The agent definition's `model_id` | All future sessions of that Agent |
| `/model g [model id]` | Global | `default_model` in `settings.json` (settings-domain field) | The fallback for Agents with no bound model |
| `/model r [model id]` | Same-model sessions | Each session record's `model_id` | Every session on the host whose current model equals this session's (running sessions are skipped and reported) |

Without a model id the command opens a picker (choose an endpoint, then a model under it); with a model id it switches directly. A session resolves and records its model when it is created, so changing the agent definition or the global default affects only sessions created afterwards; to move several existing sessions to the same model, use `/model r` (rewrites every session on the current session's model) or run `/model` in each session.

`/think` changes the level for this session by default (written to the session record's `reasoning_level`; choosing "follow model default" clears that field, after which the agent definition's level and then the model's default apply); with `a` it changes `model_params.reasoning_level` on the agent definition instead, for example `/think a high`. When resolving request parameters, the host takes the session's `reasoning_level` first, then the agent definition's `model_params.reasoning_level`, then the model's `default_params.reasoning_level`; see "Context and models" in the host documentation for the exact rules.

The available levels are the `reasoning_levels` field of the currently effective model intersected with the kernel list (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`): whichever levels the intersection lists are the levels you can choose. If it contains no `off`, there is no off level to choose.

`/theme` with no argument opens a three-way picker with the current choice preselected; `/theme auto` uses the terminal background detected at startup and falls back to dark when it cannot be detected. The theme is stored only in `<data root>/v2/cli/preferences.json`, not in host settings.

The `/agent` command and the "agent definition" scope of `/model` serve different purposes: `/agent` changes the default agent definition used by new sessions and does not affect the current session; `/model` changes the model used by the current session.

## Other

| Command | Effect |
|---|---|
| `/reload` | Reload tools, skills and MCP servers |
| `/upgrade` | Select the highest version among the release tags and upgrade the host |
| `/version` | Show the versions of the CLI, the host, and the host-side SDK and Core |
| `/error` | Show the step, original message and category of the most recent failure |
| `/help [command]` | Show help: all commands, or the usage and description of one command |
| `/editor` | Compose a long message in an external editor |
| `/shutdown` | Shut the host down and return to the connect screen |
| `/exit` (`/quit`) | Exit the program without shutting the host down |

`/upgrade` upgrades the host rather than the client. The command queries the highest version among the release tags; after confirmation, the host records the version for its next start and exits to perform the upgrade, while package installation and startup are handled by the launch method. During this period, other clients on this machine (including the desktop app) disconnect. Sessions and history are stored in the database and remain after the restart, but a request in progress is interrupted.

After adding files to a capability directory or modifying `mcp.json`, run `/reload` to make them take effect. Automatic refresh on the host side is controlled by `autoRefreshTools`; when it is `off`, only this command can make new capabilities take effect.

`/version` prints the CLI, host, and host-side SDK and Core versions on one line. The last three come from the host's handshake reply (`versions` of `host.initialize`) and represent the **versions actually running on that machine**; a remote host may run packages different from those built into the client. When they cannot be obtained from the host, they are displayed as `unknown` rather than being replaced by the client's built-in versions.

`/editor` opens an external editor on a temporary file (taken from `$EDITOR`, then `$VISUAL`; when neither is set, `notepad` on Windows and `vi` on other platforms). After you save and quit, the file's content is placed into the input box.

## Command attributes

Each command in the command tables carries the following attributes, which control its behaviour:

- **Needs idle** (`/model`, `/think`, `/revert`, `/handoff`): while the session is answering a round, the command is refused directly and reported as "Needs an idle session: unavailable while a response is in progress"; entries still queued do not matter
- **Blocks input** (`/title`, `/handoff`): during execution the host needs to call a model, which may take tens of seconds. The input box is locked for this period; otherwise any further input would be written silently into a hidden buffer, with no interface feedback

Both attributes belong to the commands themselves rather than to a host-side whitelist.
