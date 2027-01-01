# Interface

The interface is one terminal window: the session transcript takes most of the space, with the input box and status bar fixed at the bottom. This page lists all keyboard shortcuts, the behaviour tied to session state, and how overlays work.

## Sending, wrapping and pasting

| Key | Function |
|---|---|
| `Enter` | Send |
| `Ctrl+J` | New line |
| `Ctrl+V` / `⌘V` | Paste. Image clipboard content is attached to the message; otherwise the text is pasted |
| `Ctrl+S` | Stash the current draft; with an empty draft, restore the stashed draft |
| `/` | Open the command candidate menu |
| `@` | Open file completion |
| `PgUp` / `PgDn` | Page back through history; some terminals keep these keys for themselves, in which case `Ctrl+B` / `Ctrl+F` work instead |
| Wheel | Scroll line by line |
| `Ctrl+L` | Clear the screen (the display only; messages are unaffected) |
| `Ctrl+O` | Pick an image in this session and open it with the system's default program |

When the terminal supports the kitty keyboard protocol, `⌘[` / `⌘]` page and `⌘;` / `⌘'` scroll line by line. The interface provides no `Alt` shortcuts; application-level actions use `Ctrl` only.

## Editing the input

| Key | Function |
|---|---|
| `Ctrl+A` / `Ctrl+E` | Move to the start / end of the line |
| `Ctrl+U` / `Ctrl+K` / `Ctrl+W` | Delete to the start of the line / to the end / to the previous whitespace |
| `Ctrl+Backspace` / `Ctrl+Delete` | Delete the previous word / the next word |
| `Ctrl+Y` | Restore the most recently deleted text |
| `Ctrl+_` or `Ctrl+Shift+-` | Undo the last input edit |
| `↑` / `↓` | Previous / next history entry (messages you sent only); a multi-line draft moves the cursor first, and an open menu switches candidates |
| `Ctrl+P` / `Ctrl+N` | Same as previous / next history entry; switches candidates while a menu is open |

## Interrupting, pausing and exiting

| Key | Function |
|---|---|
| `Ctrl+C` | While generating: interrupt this request. Idle with a draft: clear the input. With an empty input: exit |
| `Esc` | While generating: interrupt this request; while handing off: abandon the handoff and restore the state before it; otherwise close the `@` candidate menu, clear attached images, clear the input and return to the bottom of the transcript, in that order |
| `Ctrl+R` | Resume accepting input when the output gate is closed (the hint row shows "Ctrl+R resumes taking input") |
| `Ctrl+D` | With a draft: delete the character after the cursor. With an empty draft: press twice to exit |

## Behaviour while the Agent is running

While the Agent is running you can still type in the input box, but only two kinds of keys take effect: interruption (`Ctrl+C`) and review (scrolling, paging). What you send is not lost: it enters the queue and is taken once the current answer finishes.

Commands that need an idle session (`/model`, `/think`, `/revert`, `/handoff`) are refused while the session is answering a round and report "Needs an idle session: unavailable while a response is in progress".

## Notices

The notice bar shows failures, hints and command results, with the key hints shown on the hint row below the input box. Notices do not enter the session transcript, and clearing them does not affect the session.

| Key | Function |
|---|---|
| `Ctrl+X` | Clear this session's notices |
| `Ctrl+G` | Clear all notices (asks for confirmation) |

## Overlays

The following overlays cover the session transcript:

- **Pickers**: models, sessions, workspaces, thinking effort, handoff method, command candidates and file candidates. Use `↑↓` to choose, `Enter` to confirm, `Esc` to cancel
- **Forms**: shown when an MCP server asks for parameters. Use `↑↓` to switch fields, `←→` to switch options, space to tick, `Enter` to submit, `Esc` to close
- **Confirmations**: irreversible actions such as clearing all notices, upgrading the host and deleting a session ask for confirmation first
- **Detail panel**: the results of `/help` and `/error` are shown in a scrollable panel. Use `↑↓` to scroll line by line, `PgUp` / `PgDn` to page, `Esc` to close
