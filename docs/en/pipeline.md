# Pipeline and hooks

In addition to the interactive interface, the same executable provides a mode that draws no interface: one-shot calls for scripts, editor plugins and shell pipelines.

## Trigger conditions

A single rule decides the mode; either of the following conditions places the call in pipeline mode:

- Positional arguments are present (an instruction specified after `-p` / `--print` also counts)
- stdin or stdout is not a TTY

With no arguments and both ends as TTYs, the interactive interface opens. `--tui` is an explicit override: requesting the interface when the terminal cannot support it exits with an error (exit code `2`) instead of falling back to pipeline mode.

## Output contract

| Stream | Content |
|---|---|
| stdout | Only the final assistant text. No ANSI control sequences, emoji prefixes or loading animations |
| stderr | Diagnostics: failure reasons, cancellation messages, reminders such as an unreadable connection record, and the session ID printed by `--save` |

Therefore `ai "…" > answer.txt` produces a clean result with no diagnostics mixed in.

## Invocation forms

```bash
ai "what does this error mean"              # one-shot call: belongs to no session, not written to the database, not listed among sessions
ai -p "what does this error mean"           # explicit form of the same instruction (-p / --print; use the full name in scripts)
cat error.log | ai "what is the root cause" # pass content through a pipe; the argument is the instruction
ai --save "format this configuration as yaml"   # saved as a regular session: create the record, wake it, send, then follow until completion
```

A default invocation neither writes to the database nor creates a workspace record. A one-shot call still needs a directory to assemble capabilities: the command passes the current directory to the host unchanged (`cwd`), and the host assembles capabilities from that path on its own machine; when connecting to a remote host, that path refers to a directory on the **host's machine**. A `--save` invocation creates a workspace record (using the same `cwd`), then creates a session under it, wakes it, sends the message and waits for the reply.

`--save` prints the new session ID to stderr, but does not change the record of the "last opened session": scripted calls should not move the point at which the interactive interface resumes.

## When interaction is unavailable

A one-shot call has no interactive interface and therefore does not handle forms: forms from the host (handoff method selection, MCP server parameter entry) remain pending rather than being answered on your behalf. To use these features, please use the interactive interface.

A one-shot call also has no session, so it does not offer the background-task tools (`async_exec`, `async_cancel`), the session collaboration tools, the schedule tools or the session search tools; the remaining capabilities follow the permissions of the assistant definition used for that call. See [Extensions](extensions/index.md) and [Sessions and collaboration](sessions.md).

## Exit codes

| Exit code | Meaning |
|---|---|
| `0` | Success (including `--help`, `--version`, the `hook` usage message, and `--server-status` detecting a running host); a downstream reader closing the pipe early (`ai -p … \| head -1`) also results in `0` |
| `1` | Failure after startup: a model error, a host refusal, an unreachable host, `--server-status` detecting that the host is not running, or an unrecognized `hook` subcommand |
| `2` | Invocation error: no input, a malformed `--server` address, or `--tui` specified when the terminal is not a TTY |
| `130` | `Ctrl+C` was pressed (`128 + SIGINT`) |

## Shell hook

Forwards an unrecognized command to the AI. Installation and removal:

```bash
ai hook install      # write a command_not_found_* hook into the rc file
ai hook uninstall    # remove the hook from the rc file
ai hook              # display usage only
```

The write target depends on `$SHELL`: when it contains `zsh`, the hook `command_not_found_handler` is written to `~/.zshrc`; when it contains `bash`, the hook `command_not_found_handle` is written to `~/.bashrc`. Other shells are unsupported, and the command gives a clear notice.

The hook runs `ai --tui --new -- "$@"` rather than pipeline mode:

- `--tui`: the user who mistyped a command is at a terminal and needs to review the conversation and ask follow-up questions; pipeline mode prints one passage and exits with no history
- `--new`: each command that does not exist creates a new session; otherwise the content would be appended to the last long session in that directory, disrupting both the context and the session name
- `--`: the separator. To its left are ai's own options; to its right is the mistyped command as-is. Without this separator, `--version` / `--help` / `--server` inside the command would be treated as ai's own arguments (for example, entering `gti --version` would print the version without opening the interface), and when the first word is `hook`, the rc file would even be modified
- `"$@"` preserves word splitting, so arguments that originally contained spaces are not split

The hook block is delimited in the rc file by a fixed pair of markers, and both installation and removal rely on those markers to locate it. These two marker lines are not translated: once translated, the old block can no longer be found, leaving multiple duplicate hooks behind.

If the rc file cannot be read (insufficient permissions or not a regular file), the command reports an error instead of treating the file as empty and writing it back, which would otherwise wipe the user's rc file.

## Relation to the interactive interface

The two modes share the same connection logic, configuration and host; they differ only in the output method:

| Item | Pipeline mode | Interactive interface |
|---|---|---|
| Session | Not created by default; created only when `--save` is specified | Always within a session |
| Output | stdout contains only the answer | Full-frame redraws |
| Forms | Not mounted; remain pending | Answered in overlays |
| Exit | The process ends | The program exits; the host keeps running |
