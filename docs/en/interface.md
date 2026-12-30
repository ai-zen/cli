# Interface

The interface occupies one terminal window, arranged from the bottom up: the input box is fixed at the bottom and the session transcript takes the remaining height.

## Layout (from bottom up)

| Position | Area | Content |
|---|---|---|
| Bottom | Status bar | Model and thinking level, gate indicators (`inbox` / `taking`, each `open` or `paused`), usage and rate, and keyboard hints. When the width is insufficient, a whole block moves to the next line rather than being split |
| Above it | Input area | A hint row and an input row. The hint row changes with the state (see the table below) |
| Above it | Async tasks row | How many async tasks are currently running (e.g. `2 async tasks running`), styled like the inbox area; hidden when nothing is running |
| Above it | Inbox area | Entries the Agent has not yet taken, prefixed `pending`. When the entries take more than three lines, only the first two are shown and one further line reports `{n} more waiting` |
| Above it | Phase row | The operation the Agent is currently performing |
| Above it | Bottom menu | Command candidates when `/` is entered and file candidates when `@` is entered; both share this area |
| Above it | Attached images bar | The number of pasted images waiting to be sent |
| Above it | Notice bar | Failures, hints and command results. Notices never enter the session transcript |
| Remaining | Session transcript | Message content, scrollable for review |

The hint row of the input area changes with the state:

| State | Hint row |
|---|---|
| Ready | `Enter send · Ctrl+J newline · / commands · PgUp history` |
| Generating | `Esc interrupts · Enter sends · Ctrl+J newline · / commands · PgUp for history` (a sent message enters the inbox) |
| Output paused | `Ctrl+R resumes taking input · Enter sends · PgUp for history` |
| Reviewing history | `↕ browsing history · PgUp/PgDn pages · sending jumps back to the bottom` |
| With notices present | `Ctrl+X clears this session's notices · Ctrl+G clears all` is appended at the end |

The hint row starts with the current workspace path, followed by the key hints for the state; a path under the home directory is written `~/…`. When the row does not fit, the key hints move to the next line as a whole; only when they still do not fit are they split between hints at `·`.

Phase row values: `Working…`, `Connecting…`, `Awaiting first token…`, `Thinking…`, `Calling tool…`, `Waiting for the tool…`, `Streaming…`, `Handing off…` (tool names are not shown).

The usage section of the status bar shows `this answer {n}` (shown as `context {n}%` when the model declares a context window) and `total {n}`; while generating it shows the live rate `⚡ {rate}`, and when idle the average rate `⚡ avg {rate}`, in tok/s.

## Sending, newlines and pasting

| Key | Function |
|---|---|
| `Enter` | Send |
| `Ctrl+J` | Newline |
| `Ctrl+V` / `⌘V` | Paste. When the clipboard contains an image, it is attached to the message; otherwise the text is pasted |
| `Ctrl+S` | Stash the current draft; when the draft is empty, restore the stashed draft |
| `/` | Open the command candidate menu |
| `@` | Open file completion |

## Editing the input

| Key | Function |
|---|---|
| `Ctrl+A` / `Ctrl+E` | Move to the start / end of the line |
| `Ctrl+U` / `Ctrl+K` / `Ctrl+W` | Delete to the start of the line / to the end of the line / to the previous whitespace |
| `Ctrl+Backspace` / `Ctrl+Delete` | Delete the previous / next word |
| `Ctrl+Y` | Restore the most recently deleted content |
| `Ctrl+_` or `Ctrl+Shift+-` | Undo the last input edit |
| `↑` / `↓` | Previous / next history entry (messages you sent only); moves the cursor first while the draft has multiple lines; switches candidates while a menu is open |
| `Ctrl+P` / `Ctrl+N` | Same previous / next history entry; switches candidates while a menu is open |

## Interrupting, pausing and exiting

| Key | Function |
|---|---|
| `Ctrl+C` | While generating: abort the current request. While idle with a draft: clear the input. With empty input: exit |
| `Esc` | While generating: abort the current request. While a handoff is in progress: abandon the handoff and restore the state from before it. Otherwise, in order: close the `@` candidate menu, clear attached images, clear the input and return to the bottom of the transcript |
| `Ctrl+R` | Resume accepting input while the output gate is closed (the hint row shows `Ctrl+R resumes taking input`) |
| `Ctrl+D` | With a draft: delete the character after the cursor. With an empty draft: press twice to exit |

## Review and display

| Key | Function |
|---|---|
| Mouse wheel | Scroll line by line |
| `PgUp` / `PgDn` | Page up / down. Some terminals reserve these keys for their own scrollback; `Ctrl+B` / `Ctrl+F` can be used instead |
| `Ctrl+L` | Clear the screen (clears the display only; messages are unaffected) |
| `Ctrl+O` | Select an image from this session and open it with the system's default program |

When the terminal supports the kitty keyboard protocol, `⌘[` / `⌘]` page and `⌘;` / `⌘'` scroll by line.

The interface does not provide `Alt` shortcuts. `Alt` combinations are commonly claimed by terminal emulators, shells, tmux and input methods, and the same combination may behave differently on different machines; application-level actions use `Ctrl` only.

## Theme

The interface has three themes — auto, dark and light — switched with `/theme [auto|dark|light]`; with no argument a three-way picker opens with the current choice preselected.

- `auto` (the default) detects the terminal background at startup: it first queries the terminal background colour (OSC 11) with a short timeout; a reply that arrives after the timeout is still discarded and never reaches the input box or command parsing. Without a reply it consults the `COLORFGBG` environment variable, and if that is missing too — or the session is not a TTY or not interactive — it uses dark
- `dark` / `light` apply the full palette of the chosen theme: body text, user / assistant / reasoning / tool / error / warning / running states, selection and highlights, raised surface blocks, the input box, status bar, notices and syntax highlighting (including JSON)
- The theme preference is stored only in the CLI's own preferences file, `<data root>/v2/cli/preferences.json`, under `theme`; it is never written to host settings. A manual choice overrides auto-detection, and the detected result is not persisted
- Switching themes redraws the current screen immediately, without restarting the interface and without losing existing messages or the current interface state

## Notices

| Key | Function |
|---|---|
| `Ctrl+X` | Clear this session's notices |
| `Ctrl+G` | Clear all notices (requires confirmation) |

The notice bar shows failures, hints and command results; the corresponding key hints appear in the hint row below the input. Notices never enter the session transcript, and clearing them does not affect the session; upon reconnection, the host's notice table fills in the failures and threshold crossings that occurred during the period.

## Behaviour while the Agent is running

While the Agent is running, you can still type in the input box, but only two kinds of keys take effect: aborting (`Ctrl+C`) and reviewing (scrolling, paging). Content that has been sent is not lost: it enters the inbox area and is taken once the current answer finishes.

Commands that require an idle session (`/model`, `/think`, `/revert`, `/handoff`) are refused while the session is answering a round, reporting "unavailable while busy".

## Overlays

The following overlays are drawn above the session transcript and share the same layout space:

- **Pickers**: models, sessions, workspaces, thinking effort, handoff method, command candidates and file candidates. Use `↑↓` to select, `Enter` to confirm and `Esc` to cancel
- **Forms**: shown when an MCP server requires additional parameters. Use `↑↓` to switch fields, `←→` to switch options, space to toggle a checkbox, `Enter` to submit and `Esc` to close. Field types include text, number, integer, boolean, single-choice and multi-choice; a text field can carry format validation for email, URL, date and date-time. A form with one required single-choice field and no buttons (such as the handoff-method question) is drawn as a picker
- **Confirmations**: irreversible operations such as clearing all notices or upgrading the host require confirmation

## Session transcript details

- Tool call lines carry no `⚙` prefix; they show only the tool name and a summary of its result
- Message header: a message the user sent reads "You"; a message pushed by another session or a plugin reads "Pushed automatically by <source label>" (in the same colour as "AI"), and hidden messages stay out of the transcript
- A pushed message whose body is entirely JSON (such as an `async_exec` result) is shown on a single JSON-highlighted line and cut off when it is wider than the line
- The virtual cursor in the input box uses the character's background colour (not an inverted block); input content is not truncated with `…`, and a line that does not fit wraps to the next line

Delegation is performed only through sub-sessions (switched in `/sessions`): the interface does not provide sub-agent panes and has no agent-tabs layer.
