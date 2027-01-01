# Sessions and collaboration

A host can hold many sessions at once: you have one of them open, the others keep working in the background; and the Agent can hand work to sessions it creates so several sessions move the same task forward in parallel. This page covers the kinds of sessions, how to switch between them and tidy up, and how sessions work with each other.

## Kinds of sessions

| Kind | Description |
|---|---|
| Root session | A session you create or open in the interface (`/new`, `/load`) |
| Child session | A session created by another session and handed a task; its answer goes back to the session that created it automatically |
| Archived session | The old history moved aside by a handoff; read-only, takes no new messages, shown as "name (archived)" in session lists |

Every session belongs to a workspace. A session is either working (executing a round), pending (messages are waiting in its queue) or idle; in the interface "running" means the session's Agent is still in memory, and "not running" means the record and history remain while the Agent has stopped (`/load` reopens it).

## Creating, opening and switching

| Command | Effect |
|---|---|
| `/new` | Create a root session in the current session's workspace (or the interface's workspace when there is no session) |
| `/sessions` (`/ps`) | List **running** sessions and switch to one; by default root sessions of the current workspace |
| `/load` | Open a **non-running** session; by default root sessions of the current workspace |
| `/kill` | Stop the Agent of the current session or another session (by name or id prefix), keeping history |
| `/gc` | Reclaim idle, unattended child leaf sessions that are not handing off |
| `/delete-history [days] [s|m|sm]` | Remove sessions with no activity for the given number of days, including records, messages and assets |
| `/delete` | Delete the current session with its messages and assets |
| `/pin` · `/rename <name>` · `/title` | Pin, rename, or let the model rename the current session |

`/sessions` and `/load` take a combination of letters: `m` for root sessions, `s` for child sessions, `ms` for both (they may also be written separately); add `a` to look across workspaces, for example `/ps msa`, `/load s` or `/load msa`. Without letters only root sessions of the current workspace are listed. Switching to another session does not interrupt the current one: it keeps running in the background.

`/gc` ignores the idle limit and the `child_reclaim_minutes` setting (`0` disables automatic reclaim); root sessions are never reclaimed, no matter how long they stay idle.

`/delete-history` looks at the last activity time and never touches running sessions. Days default to 3; the marker defaults to `s`: `s` removes child sessions only, `m` root sessions only, `ms` or `sm` both. It lists the count and asks for confirmation before deleting, and deletion cannot be undone.

## Handing work to other sessions

The Agent collaborates with the other sessions on the host through the following tools (a one-shot call has no session and does not get them):

| Tool | Effect |
|---|---|
| `create_session` | Create a child session and send it a task message (prompt, assistant definition, session name, working directory); returns the new session's id and name immediately |
| `post_message` | Send a message to an existing session |
| `read_session_status` | Look up a session's state at this moment and a short excerpt of its latest answer |
| `wake_session` | Give a session without an Agent its Agent back, optionally with a message |
| `update_session` | Change a session's name or lineage (another parent session, or promote it to a root session) |

Collaboration rules:

- **Answers return by themselves**: whenever a child session produces a new answer, the host pushes it to the session that created it (its owner) as a message from the child; the owner never polls. Answers only go back one level, the level that created them; nesting is unlimited.
- **Viewing exception**: while you are looking at a child session, that session counts as **attended**; while attended, its answers stay there and are not pushed to the session that created it (unless the `attend_silences_reply` setting is `false`). Attendance also affects automatic handoff: a `smart` session asks instead of handing off automatically while attended.
- **Messaging someone else's session**: `post_message` can send to a session you did not create, but that session's answers still go to its own owner; check with `read_session_status` when you need the result.
- **Child sessions do not read memory**: the memory message is injected only into root sessions, at creation and at handoff alike.
- **Reclaiming child sessions**: a leaf child session idle for longer than the `child_reclaim_minutes` setting (default 10 minutes, `0` disables it) is reclaimed automatically: only the Agent in memory is stopped, the record and history stay, and it can be woken again with `/load` or `wake_session`. Sessions that are running, attended or handing off are not reclaimed; root sessions are never reclaimed. `/gc` applies the same rules immediately.

## Factory assistant definitions

The host ships the following assistant definitions; the Agent picks one per task when creating a child session:

| Definition | Good at |
|---|---|
| `default` | Everyday assistant: does simple tasks itself and hands complex, multi-step or parallelisable work to other sessions |
| `router` | Splits and routes work: does only reading files and quick read-only checks itself and hands everything else to other sessions, reusing an existing session only when the task is directly related |
| `worker` | Executes the task it is handed and reports back; it has no permission to create sessions |

Use `/agent` to set the definition new sessions use by default, or open the Assistant definitions group of the configuration centre to view and edit the prompts, permissions and thresholds of the three definitions (see [Configuration: Assistant definitions and thresholds](configuration/agents.md)).

## Long conversations and handoff

When a session approaches its context limit, a handoff compacts the context: the session first writes a handoff document, the old history moves to an archived session, and the current session continues in a new context with the document path and a resume instruction.

| Command | Effect |
|---|---|
| `/handoff [self|summary]` | Start a handoff: `self` has the session write the document itself, `summary` writes it in a separate call; with no argument a picker asks for the method |
| `/auto-handoff [off|on|smart]` | Set the automatic handoff switch for the current session |

- **Handoff and guard thresholds**: both are absolute token counts with factory values `400000` and `800000`, set on the assistant definition (see [Configuration: Assistant definitions and thresholds](configuration/agents.md)). Above the handoff threshold the automatic handoff switch decides what happens; at or above the guard threshold the session's next request is refused with an explanation.
- **Automatic handoff switch**: a root session starts at `off` (a form asks when the threshold is passed); a child session created by another session starts at `smart` (starts a self handoff directly while nobody is attending, asks otherwise); `on` starts a self handoff directly when the threshold is passed. The form offers self handoff, summary handoff and no handoff; a session that chose "no handoff" is not asked again.
- **Handoff document**: written to `<working directory>/.ai-zen/handoffs/<YYYYMMDD-HHMMSS>.md`; the template can be replaced by a skill with the id `handoff` (see [Extensions: Skills](extensions/skills.md)).
- **After the swap**: the old history becomes an archived session with its full record; the current session receives a message telling it to read the handoff document first and naming the archived session it took over and any earlier archived chain.
- **Finding old content**: the Agent can search message text in the current workspace (including archived sessions) or in the current session's handoff chain with `find_session_content`, and read one message with its context back by id with `read_session_content`; hidden messages are not searched but can be read by id.

## Several clients sharing one host

A host can serve several clients at once (several terminal windows, the desktop app, editors). Whichever client has a session open is attending it; only when every client has left the session does it become unattended. Any session can be continued from any client, and closing one client does not interrupt the sessions on the host.
