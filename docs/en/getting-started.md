# Quick start

`@ai-zen/cli` is the terminal client for an AI-Zen host. The client itself does not call models and does not store session data: sessions, history and model configuration are all kept on the host side, and the client is responsible for connecting, rendering the interface and sending commands.

## Requirements

- Node.js 24 or newer
- A reachable host (`@ai-zen/agents-host`), either on this machine or remote
- A key for an OpenAI-compatible endpoint, configured on the host side

## Installation and startup

```bash
npm i -g @ai-zen/cli
ai
```

Three command names are equivalent: `ai`, `aiz` and `zen`. To build from source, run `npm run build` in the `cli` repository; the entry file is `dist/index.js`.

Startup opens the connect screen first:

| Option | Description |
|---|---|
| Local | Start the host on this machine and connect to it. If the host is not yet installed, it is downloaded first and started when necessary; the interface shows download and startup progress |
| Remote | Enter the host address and access token |

Use `↑↓` to select, `Enter` to confirm and `Esc` to exit. The address may be entered as `wss://example.com/ai-zen` or `10.0.0.5:8790`; when no scheme is given, it is treated as `ws://`. Leaving the token empty means using the local host's token. That token is generated automatically when the host starts and is stored at `<data root>/v2/run/token`.

The host started this way runs as a **background** process: `agents-host serve` only ensures that the App for that data root is running and then exits with code 0; the service itself is provided by the internal `agents-host app` subcommand. The host therefore does not occupy the current terminal, and its log is written to `<data root>/v2/logs/app.log`. Each data root can run only one App (lock file: `<data root>/v2/run/app.lock`); a second instance is rejected immediately, and its message gives the process ID holding the lock.

When the connection target is already known, you can skip the connect screen:

```bash
ai --server ws://192.168.1.10:8790
```

## Run modes

A single process is always in exactly one of the following modes:

| Invocation | Run mode |
|---|---|
| With positional arguments, or when stdin / stdout is not a TTY | Pure stdio mode: a one-shot call that writes only the final assistant text to stdout, with logs and progress on stderr |
| With no arguments and both stdin / stdout as TTYs, or with `--tui` | Interactive interface mode |

```bash
ai "which build scripts does this repository use"   # one-shot call, not written to the database
ai --save "read src and write a summary"             # one-shot call, saved as a regular session
ai --new                                             # open the interface with a new session, without resuming the last one in this directory
```

`--tui` explicitly requests the interactive interface. If the terminal does not support it, the command exits with an error instead of falling back to stdio mode.

## Entering the interface

Type directly in the input box at the bottom of the screen. Press `Enter` to send and `Ctrl+J` for a newline. Entering `/` opens the command menu, entering `@` opens file completion, and pressing `PgUp` reviews the history.

A session corresponds to a workspace directory on the host. The first time you enter a directory, the interface asks you to select a workspace. The workspace is the directory in which the session performs its tasks; both `@` completion and tool relative paths are based on it.

## Exiting

| Action | Result |
|---|---|
| Press `Ctrl+D` twice | Exit the program; the host keeps running |
| `/exit` (alias `/quit`) | Same as pressing `Ctrl+D` twice |
| `/shutdown` | Shut the host down and return to the connect screen |

Exiting the program does not affect sessions: history is stored on the host, and the next time you enter the same directory, the session last opened there is resumed.

## Exit codes

| Exit code | Meaning |
|---|---|
| `0` | Success (including `--help`, `--version`, the `hook` usage message, and `--server-status` when it detects that the host is running) |
| `1` | A runtime failure: a model error, `--server-status` detecting that the host is not running, or an unrecognized `hook` subcommand |
| `2` | An invocation error: `--tui` specified but the terminal is not a TTY, a malformed `--server` address, or no input in pure stdio mode |

Scripts can rely on this distinction: `1` indicates a runtime failure and `2` an invocation error.

## Next steps

- Interface layout and keyboard shortcuts: [Interface](interface.md)
- All commands: [Commands](commands.md)
- Configuration storage, models and thinking effort: [Configuration](configuration.md)
- Pipeline usage and the shell hook: [Pipeline and hooks](pipeline.md)
