# Quick start

`@ai-zen/cli` is the terminal client for an AI-Zen host. The client itself does not call models and does not store session data: sessions, history and model configuration are all kept on the host side, and the client is responsible for connecting, rendering the interface and sending commands. You do not have to provide a host yourself: pick Local on the connect screen and the client downloads the local host, starts it in the background and connects to it. To use a remote host, just enter its address.

## Installation

```bash
npm i -g @ai-zen/cli@alpha
```

| Item | Description |
|---|---|
| Requirements | Node.js 24 or newer; an API key for a model endpoint (entered in the first-run setup when the client starts — no need to edit files by hand) |
| Command names | `ai`, `aiz` and `zen` are equivalent |
| Build from source | Run `npm run build` in the `cli` repository; the entry file is `dist/index.js` |

## First start

Run `ai` in any directory and follow the steps below:

| Step | Screen | Action |
|---|---|---|
| 1 Connect to a host | Connect screen | `↑↓` to select, `Enter` to confirm, `Esc` to exit; choose Local or Remote |
| 2 Prepare the host | Download progress (Local only) | The client looks up which version to download, downloads the host (slow the first time) and starts it; `Esc` or `Ctrl+C` cancels and returns to the connect screen |
| 3 First-run setup | Setup wizard (only when the host has no usable model or key yet) | Choose a provider (or "New endpoint") and enter its API key; after saving, the primary model of that endpoint becomes the default model and you enter the chat directly |
| 4 Enter the chat | Chat screen | Type in the input box at the bottom and press `Enter` to send |

The two options of the connect screen:

| Option | Description |
|---|---|
| Local | Start a host on this machine and connect to it. If the host is not yet installed, it is downloaded first; the download and startup progress is shown on screen |
| Remote | Enter the host address and access token in turn; then choose "remember / don't remember" for the token. "Remember" writes it to `<data root>/v2/cli/connection.json` on this machine, so it is not needed again next time |

When the local host cannot be reached, or connects but does not match the handshake (its self-report is missing), the **host diagnostics** screen opens: it shows the failure reason together with the local host's process id, running state and version, and offers retrying the connection, restarting the host, killing the host and upgrading the host (picking the highest version among the release tags and restarting); `Esc` returns to the connect screen to pick Remote instead.

The address may be entered as `wss://example.com/ai-zen` or `10.0.0.5:8790`; when no scheme is given, it is treated as `ws://`. Leaving the token empty means using the local host's token (valid only for loopback addresses; generated automatically when the host starts and stored at `<data root>/v2/run/token`).

You can skip the first-run setup by pressing `Esc` (the program then exits) and complete it later with `/config`; on every later start, the client opens the setup again as long as a model or key is still missing.

## Everyday use

```bash
ai            # enter the chat and resume the last session opened in this directory
ai --new      # enter the chat with a new session, without resuming
ai --tui "summarize the git log"   # enter the chat and send the prompt as the first message automatically
```

- Sending: type in the input box at the bottom, press `Enter` to send and `Ctrl+J` for a newline. Entering `/` opens the command menu, entering `@` opens file completion, and pressing `PgUp` reviews the history
- Automatic resume: running `ai` again in the same directory resumes the session last opened in that workspace; history is stored on the host, so exiting the program does not affect sessions

## Workspaces

A session corresponds to a workspace directory on the host, in which the session performs its tasks; both `@` completion and tool relative paths are based on it.

- **Local host**: the directory `ai` was started in becomes the workspace; it is registered automatically and its session is resumed
- **Remote host** (non-loopback address): the workspace remembered from last time is entered; when nothing is remembered yet (for example, the first connection to that host), the workspace picker opens, where you can pick one from the list or create a new one

A workspace is registered automatically from the directory `ai` starts in; to reach sessions in another project, pick across workspaces with `/load msa` or `/ps msa`.

## Asking from the command line

Without the interface, pass the question as an argument:

```bash
ai "which build scripts does this repository use"   # one-shot call: not written to the database, not listed among sessions
ai --save "read src and write a summary"             # one-shot call, saved as a regular session
cat error.log | ai "what is the root cause"          # pass content through a pipe; the argument is the instruction
```

The output contract, exit codes and the shell hook of one-shot calls are described in [Pipeline and hooks](pipeline.md).

## Connecting to a remote host

```bash
ai --server ws://192.168.1.10:8790    # skip the connect screen and connect directly
```

| Method | How |
|---|---|
| Command-line argument | `--server <url>`; pass the token in the environment variable `AI_ZEN_SERVER_TOKEN` (not on the command line, which would end up in the shell history) |
| Environment variable | `AI_ZEN_SERVER_URL` specifies the address |
| Connect screen | Choose Remote and enter the address and the token |

When the host side is already prepared (by running `agents-host serve` on that machine), a remote host works out of the box; the host must be started with `--public` to be reachable from other machines.

## Run modes

A single process is always in exactly one of the following modes:

| Invocation | Run mode |
|---|---|
| With positional arguments, or when stdin / stdout is not a TTY | Pure stdio mode: a one-shot call that writes only the final assistant text to stdout, with logs and progress on stderr |
| With no arguments and both stdin / stdout as TTYs, or with `--tui` | Interactive interface mode |

`--tui` explicitly requests the interactive interface. If the terminal does not support it, the command exits with an error (exit code `2`) instead of falling back to stdio mode.

## The host process

A host started by the client runs as a **background** process, along the same path as running `agents-host serve` by hand: `agents-host serve` only ensures that the App for that data root is running and then exits with code 0; the service itself is provided by the internal `agents-host app` subcommand. Running `agents-host serve` directly is therefore only needed when you deploy a host yourself (for remote clients, or one host machine shared by several clients).

| Item | Location / behaviour |
|---|---|
| Host log | `<data root>/v2/logs/app.log`; the current terminal is not occupied |
| Local token | `<data root>/v2/run/token`, generated automatically when the host starts |
| Single-instance lock | Each data root can run only one App (lock file: `<data root>/v2/run/app.lock`); a second instance is rejected immediately, and its message gives the process ID holding the lock |
| Data root | `~/.ai-zen` by default; set the environment variable `AI_ZEN_DIR` to use another directory |

## Exiting

| Action | Result |
|---|---|
| Press `Ctrl+D` twice | Exit the program; the host keeps running |
| `/exit` (alias `/quit`) | Same as pressing `Ctrl+D` twice |
| `/shutdown` | Shut the host down and return to the connect screen (it is not started again automatically; pick Local on the connect screen to start it); without a connection the local host process recorded in the discovery file is stopped |

## Exit codes

| Exit code | Meaning |
|---|---|
| `0` | Success (including `--help`, `--version`, the `hook` usage message, and `--server-status` when it detects that the host is running) |
| `1` | A runtime failure: a model error, an unreachable host, `--server-status` detecting that the host is not running, or an unrecognized `hook` subcommand |
| `2` | An invocation error: `--tui` specified but the terminal is not a TTY, a malformed `--server` address, or no input in pure stdio mode |

Scripts can rely on this distinction: `1` indicates a runtime failure and `2` an invocation error.

## Next steps

- Keyboard shortcuts and interface behaviour: [Interface](interface.md)
- All commands: [Commands](commands.md)
- Parallel sessions, handing work to child sessions and handoff: [Sessions and collaboration](sessions.md)
- Skills, user tools, MCP servers, user plugins and scheduled tasks: [Extensions](extensions/index.md)
- Models, assistant definitions, settings and memory: [Configuration](configuration/index.md)
- Pipeline usage and the shell hook: [Pipeline and hooks](pipeline.md)
- Cannot connect, refused commands and other problems: [Troubleshooting](troubleshooting.md)
