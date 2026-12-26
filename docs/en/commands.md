# Commands

Enter `/` to open the candidate menu and `/help` to list all commands (grouped into session, run control, configuration and models, and other, each with its usage); `/help <command>` shows the usage, description and attributes of one command. Commands are handled by the client: the host provides only a method table and does not recognize command names such as `/back` or `/pin`. `/mcp`, `/handoff`, `/migrate` and `/upgrade` appear in the command list only when the host provides the corresponding capability (`mcp` / `handoff` / `upgrades`).

## Common tasks

```text
/model glm-5.3            # switch the model (this session only)
/think high               # raise the thinking effort (this session only)
/low check the edge cases once more   # queue at low priority: taken after the current answer finishes
/back                     # take back the last message, edit and resend
```

```text
/sessions                 # switch to another session (sub-sessions are listed too)
/ws                       # switch or create a workspace
/rename refactoring plan  # rename the current session
/kill                     # terminate the Agent, keeping the session and its history
```

## Sessions

| Command | Effect |
|---|---|
| `/new` | Create a new session |
| `/load` | Open a saved session; `--all` spans workspaces |
| `/sessions` (`/ps`) | List sessions and switch between them; `--all` spans workspaces |
| `/ws` | Workspaces: list, switch, create and delete |
| `/pin` | Pin or unpin the current session |
| `/rename <name>` (`/save`) | Rename the current session |
| `/title` | Have the model give the session a new name |
| `/back` (`/revert`) | Take back the last message so it can be edited and sent again |
| `/kill` | Terminate the current session's Agent while keeping its history |
| `/delete` | Delete the current session, including its messages and assets |

`/new`, `/load`, `/sessions` and `/ws` do not interrupt a running session: switching views does not interrupt the original session, which continues to run in the background.

`/kill` and `/delete` differ in whether data is retained: `/kill` only terminates the Agent, keeping both the history and the session record available after the next wake; `/delete` removes the session record, messages and assets, and cannot be undone.

`/rename` modifies the name field in the session record; `/title` has the model read the current conversation and rename the session. Automatic naming runs only after the first answer finishes; to change the name afterwards, use `/title` or `/rename`.

## Runtime control

| Command | Effect |
|---|---|
| `/clear` | Clear the screen (clears the display only) |
| `/free` | Clear the inbox (messages not yet sent) |
| `/low <text>` | Send the text at **low priority**: it is taken only after the current answer finishes, behind normal messages |
| `/brief` | Toggle the **brief / detailed** display modes (written to the host setting `viewMode`, retained across restarts): brief mode collapses thinking and tool calls into single echo lines and leaves one summary line when the round ends |
| `/handoff` | Write the handoff document only, without switching context |
| `/migrate` | Write the handoff document and switch to a new context |

`/clear` and `/free` serve different purposes: the former clears the display, while the latter clears messages that have not yet been sent.

`/handoff` and `/migrate` correspond to two handoff methods: the former only exports the document and does not switch context; the latter switches context after writing the document and saves the original context separately as an archived session.

## Configuration and models

| Command | Effect |
|---|---|
| `/config` | Open the configuration centre: endpoints, models and agent definitions |
| `/model` | Switch the model (this session by default; `-a` agent definition; `-g` global; `-r` same-model sessions) |
| `/think` (`/effort`) | Switch thinking effort |
| `/agent` | Set the default agent definition (affects new sessions only) |
| `/key` | Set an endpoint's API key |
| `/mcp` | Manage MCP servers: add, remove, edit, enable and disable |
| `/lang` | Switch the interface language |

`/model` provides three scopes, selected by its arguments:

| Form | Scope | Written to | Effect |
|---|---|---|---|
| `/model`, `/model <model id>` | This session | The session record's `modelId` | This session only |
| `/model -a [model id]` (`--agent`) | Agent definition | The agent definition's `modelId` | All future sessions of that Agent |
| `/model -g [model id]` (`--global`) | Global | `defaultModel` in `settings.json` (settings-domain field) | The fallback for Agents with no bound model |
| `/model -r [model id]` (`--replace`) | Same-model sessions | Each session record's `modelId` | Every session on the host whose current model equals this session's (running sessions are skipped and reported) |

Without a model id the command opens a picker (choose an endpoint, then a model under it); with a model id it switches directly. A session resolves and records its model when it is created, so changing the agent definition or the global default affects only sessions created afterwards; to move several existing sessions to the same model, use `/model -r` (rewrites every session on the current session's model) or run `/model` in each session.

`/think` changes the level for this session by default (written to the session record's `thinkingLevel`; choosing "follow model default" clears that field, after which the agent definition's level and then the model's default apply); with `-a` / `--agent` it changes `modelParams.reasoningLevel` on the agent definition instead, for example `/think -a high`. When resolving request parameters, the host takes the session's `thinkingLevel` first, then the agent definition's `modelParams.reasoningLevel`, then the model's `defaultParams.reasoningLevel`; see "Context and models" in the host documentation for the exact rules.

The available levels come from the `reasoningLevels` field of the currently effective model: whichever levels that field lists are the levels you can choose. If that field contains no off level (for example, for some models that always think), there is no off level to choose.

The `/agent` command and the "agent definition" scope of `/model` serve different purposes: `/agent` changes the default agent definition used by new sessions and does not affect the current session; `/model` changes the model used by the current session.

## Other

| Command | Effect |
|---|---|
| `/reload` | Reload tools, skills and MCP servers |
| `/upgrade` | Select the highest version among the release tags and upgrade the host |
| `/version` | Show the versions of the CLI, the host, and the host-side SDK and Core |
| `/error` | Show the step, original message and category of the most recent failure |
| `/help [command]` | Show help: all commands, or the usage and description of one command |
| `/form` | Debugging: display every type of form field |
| `/editor` | Compose a long message in an external editor |
| `/shutdown` | Shut the host down and return to the connect screen |
| `/exit` (`/quit`) | Exit the program without shutting the host down |

`/upgrade` upgrades the host rather than the client. The command queries the highest version among the release tags; after confirmation, the host records the version for its next start and exits to perform the upgrade, while package installation and startup are handled by the launch method. During this period, other clients on this machine (including the desktop app) disconnect. Sessions and history are stored in the database and remain after the restart, but a request in progress is interrupted.

After adding files to a capability directory or modifying `mcp.json`, run `/reload` to make them take effect. Automatic refresh on the host side is controlled by `autoRefreshTools`; when it is `off`, only this command can make new capabilities take effect.

`/version` prints the CLI, host, and host-side SDK and Core versions on one line. The last three come from the host's handshake reply (`versions` of `host.initialize`) and represent the **versions actually running on that machine**; a remote host may run packages different from those built into the client. When they cannot be obtained from the host, they are displayed as `unknown` rather than being replaced by the client's built-in versions.

`/editor` opens an external editor on a temporary file (taken from `$EDITOR`, then `$VISUAL`; when neither is set, `notepad` on Windows and `vi` on other platforms). After you save and quit, the file's content is placed into the input box. `/form` shows every type of form field, for checking rendering and key bindings only.

## Command attributes

Each command in the command tables carries the following attributes, which control its behaviour:

- **Needs idle** (`/model`, `/think`, `/back`, `/handoff`, `/migrate`): while the session is running, the command is refused directly and reported as "unavailable while busy". These commands modify settings that the session is currently using; changing them mid-run causes tool-call formats to become inconsistent or is rejected by the host immediately
- **Blocks input** (`/title`, `/handoff`, `/migrate`): during execution the host needs to call a model, which may take tens of seconds. The input box is locked for this period; otherwise any further input would be written silently into a hidden buffer, with no interface feedback

Both attributes belong to the commands themselves rather than to a host-side whitelist.
