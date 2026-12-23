# Interface

The interface occupies one terminal window, arranged from the bottom up: the input box is fixed at the bottom and the session transcript takes the remaining height. The frame height always equals the number of terminal rows: the layout calculates its row count before rendering rather than relying on wrapping at render time.

## Layout (from bottom up)

| Position | Area | Content |
|---|---|---|
| Bottom | Status bar | Model and thinking level, gate indicators (`inbox` / `taking`, each `open` or `paused`), usage and rate, and keyboard hints. When the width is insufficient, a whole block moves to the next line rather than being split |
| Above it | Input area | A hint row and an input row. The hint row changes with the state: `Enter send · Ctrl+J newline · / commands · PgUp history` when ready, `Esc interrupts · PgUp for history` while generating, `Ctrl+R resumes taking input · Enter sends · PgUp for history` while output is paused, and `↕ browsing history · PgUp/PgDn pages · sending jumps back to the bottom` while reviewing history; when notices are present, `Ctrl+X clears this session's notices · Ctrl+G clears all` is appended at the end |
| Above it | Inbox area | Entries the Agent has not yet taken, prefixed `pending`. When the entries take more than three lines, only the first two are shown and one further line reports `{n} more waiting` |
| Above it | Phase row | The operation the Agent is currently performing |
| Above it | Bottom menu | Command candidates when `/` is entered and file candidates when `@` is entered; both share this area |
| Above it | Attached images bar | The number of pasted images waiting to be sent |
| Above it | Notice bar | Failures, hints and command results. Notices never enter the session transcript; `Ctrl+X` clears this session's notices and `Ctrl+G` clears all notices (the corresponding key hints are shown in the hint row below the input, not in the notice bar) |
| Remaining | Session transcript | Message content, scrollable for review |

Phase row values: `Working…`, `Connecting…`, `Awaiting first token…`, `Thinking…`, `Calling tool…`, `Waiting for the tool…`, `Streaming…`, `Handing off…` (tool names are not shown).

The usage section of the status bar shows `this answer {n}` (shown as `context {n}%` when the model declares a context window) and `total {n}`; while generating it shows the live rate `⚡ {rate}`, and when idle the average rate `⚡ avg {rate}`, in tok/s.

## Keyboard shortcuts

### Input

| Key | Function |
|---|---|
| `Enter` | Send |
| `Ctrl+J` | Newline |
| `Ctrl+V` / `⌘V` | Paste. When the clipboard contains an image, it is attached to the message; otherwise the text is pasted |
| `Ctrl+S` | Stash the current draft; when the draft is empty, restore the stashed draft |
| `Ctrl+A` / `Ctrl+E` | Move to the start / end of the line |
| `Ctrl+U` / `Ctrl+K` / `Ctrl+W` | Delete to the start of the line / to the end of the line / to the previous whitespace |
| `Ctrl+Backspace` / `Ctrl+Delete` | Delete the previous / next word |
| `Ctrl+Y` | Restore the most recently deleted content |
| `Ctrl+_` or `Ctrl+Shift+-` | Undo the last input edit |
| `Ctrl+P` / `Ctrl+N` | Previous / next history entry; switches candidates while a menu is open |
| `Ctrl+C` | While generating: abort the current request. While idle with a draft: clear the input. With empty input: exit |
| `Ctrl+R` | Resume accepting input while the output gate is closed (the hint row shows `Ctrl+R resumes taking input`) |
| `Ctrl+D` | With a draft: delete the character after the cursor. With an empty draft: press twice to exit |

### Review and display

| Key | Function |
|---|---|
| Mouse wheel | Scroll line by line |
| `PgUp` / `PgDn` | Page up / down. Some terminals reserve these keys for their own scrollback; `Ctrl+B` / `Ctrl+F` can be used instead |
| `Ctrl+L` | Clear the screen (clears the display only; messages are unaffected) |
| `Ctrl+O` | Select an image from this session and open it with the system's default program |
| `Ctrl+X` / `Ctrl+G` | Clear this session's notices / clear all notices (the latter requires confirmation) |
| `Esc` | While a handoff is in progress: abandon the handoff and restore the state from before it. While generating: abort the current request. Otherwise, in order: close the `@` candidate menu, clear attached images, clear the input and return to the bottom of the transcript |

When the terminal supports the kitty keyboard protocol, `⌘[` / `⌘]` page and `⌘;` / `⌘'` scroll by line.

The interface does not provide `Alt` shortcuts. `Alt` combinations are commonly claimed by terminal emulators, shells, tmux and input methods, and the same combination may behave differently on different machines; application-level actions use `Ctrl` only.

## Behaviour while the Agent is running

While the Agent is running, you can still type in the input box, but only two kinds of keys take effect: aborting (`Ctrl+C`) and reviewing (scrolling, paging). Content that has been sent is not lost: it enters the inbox area and is taken once the current answer finishes.

Commands that require an idle session (`/model`, `/think`, `/back`, `/handoff`, `/migrate`) are refused while the session is running, reporting "unavailable while busy": these commands modify settings that the session is currently using, and changing the model or thinking parameters mid-run would make tool-call formats inconsistent.

## Overlays

The following overlays are drawn above the session transcript and share the same layout space:

- **Pickers**: models, sessions, workspaces, thinking effort, handoff method, command candidates and file candidates. Use `↑↓` to select, `Enter` to confirm and `Esc` to cancel
- **Forms**: shown when an MCP server requires additional parameters. Use `↑↓` to switch fields, `←→` to switch options, space to toggle a checkbox, `Enter` to submit and `Esc` to close. Field types include text, number, integer, boolean, single-choice and multi-choice; a text field can carry format validation for email, URL, date and date-time. A form with one required single-choice field and no buttons (such as the handoff-method question) is drawn as a picker
- **Confirmations**: irreversible operations such as clearing all notices or upgrading the host require confirmation

`/form` displays every type of form field at once, for checking rendering and key bindings.

## Session transcript details

- Tool call lines have **no `⚙` prefix**; they show only the tool name and a summary of its result.
- The virtual cursor in the input box uses the character's background colour (not an inverted block); input content is no longer truncated with `…`, and a line that does not fit wraps to the next line.

Delegation is performed only through sub-sessions (switched in `/sessions`): the interface does not provide sub-agent panes and has no agent-tabs layer.

## Boundary with notices

Notices, command receipts and log warnings never enter the message list: they represent events in the present and are not part of the conversation. Clearing notices does not affect the session; upon reconnection, the host's notice table fills in the failures and threshold crossings that occurred during the period.
