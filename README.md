# AI-Zen CLI

[![npm version](https://img.shields.io/npm/v/@ai-zen/cli)](https://www.npmjs.com/package/@ai-zen/cli)
[![unpacked size](https://img.shields.io/npm/unpacked-size/@ai-zen/cli)](https://www.npmjs.com/package/@ai-zen/cli)
[![license](https://img.shields.io/npm/l/@ai-zen/cli)](https://github.com/ai-zen/cli/blob/main/LICENSE)

English | [中文](README.zh.md)

## Overview

`@ai-zen/cli` is the terminal client for an AI-Zen host. One executable serves either of two modes: an interactive interface for use at a terminal, and a pure stdio mode for scripts and pipes. The client connects to a host, renders the session and sends commands. Sessions, history, model configuration and endpoint keys are kept on the host side; the client itself does not call models or store session data.

Node.js 24 or newer and a reachable host are required. The host may already be running on this machine, or the client can start a local one, downloading it first if necessary.

## Installation

```bash
npm i -g @ai-zen/cli@alpha
ai
```

```console
$ ai --version
2.0.0-alpha.31
```

`ai`, `aiz` and `zen` are three names for the same entry point. Without a global installation, run the package directly:

```bash
npx -y @ai-zen/cli@alpha
```

Startup opens the connect screen. Choosing "Local" ensures that a host is running on this machine (downloading it first if necessary) and connects to it; choosing "Remote" asks for an address and an access token. The address may be `wss://example.com/ai-zen` or `10.0.0.5:8790`; when no scheme is given, it is treated as `ws://`. Leaving the token empty means using the local host's token, which is generated when that host starts and written to `<data root>/v2/run/token`.

An explicit target skips the connect screen, and scripts can supply the same two pieces of information through environment variables:

```bash
ai --server ws://192.168.1.10:8790
AI_ZEN_SERVER_URL=wss://example.com/ai-zen AI_ZEN_SERVER_TOKEN=<token> ai "summarise this log"
```

The remote token is passed in `AI_ZEN_SERVER_TOKEN` rather than on the command line, because command-line arguments appear in `ps` output and shell history. `ai --server-status` prints the status of the running host as JSON, starts no host, opens no interface, and exits `1` when no host is running. The host runs as a background process: `agents-host serve` only ensures that the host is running (starting it when necessary) and then exits; the process that actually serves requests is started by the internal `app` subcommand, and its log is written to `<data root>/v2/logs/app.log`.

## Two modes

Each process uses exactly one of the following two modes:

| Invocation | Mode |
|---|---|
| With positional arguments, or when stdin / stdout is not a TTY | Pure stdio: a one-shot call; stdout carries only the final assistant text, while logs and progress go to stderr |
| With no arguments and both stdin and stdout as TTYs, or with `--tui` | Interactive interface |

```bash
ai "which build scripts does this repo use"   # one-shot call, not written to the database
ai --save "read src and write a summary"      # one-shot call, saved as a regular session
ai --new                                      # open the interface with a new session, without resuming the last one in this directory
```

Exit codes fall into three bands during normal use: `0` for success, `1` for a failure after the run has started, and `2` for an invocation error such as `--tui` without a TTY, a malformed address, or no input. Pipeline calls can additionally return `130` after `Ctrl+C` and `0` when a downstream reader closes the pipe early; see [Pipeline and hooks](docs/en/pipeline.md) for details.

## Interface

From the bottom up, the interface contains the status bar, input area, inbox area, phase row, command and file candidate menu, attached-image bar and notice bar, with the session transcript occupying the remaining space. Type in the input area and press `Enter` to send; `/` opens the command menu, `@` completes file paths, and `PgUp` / `PgDn` review history.

| Key | Effect |
|---|---|
| `Enter` / `Ctrl+J` | Send / newline |
| `/` · `@` | Open the command menu · complete file paths |
| `PgUp` `PgDn` | Review history |
| `Ctrl+C` | Abort the current request while generating; clear the input when there is a draft; exit when the input is empty |
| `Ctrl+D` twice | Exit the program; the host keeps running |
| `Ctrl+X` / `Ctrl+G` | Clear this session's notices / clear all notices |

While the Agent is running, you can still type and send messages: content you send is not lost, but enters the inbox and is taken once the current answer finishes. Commands that require an idle session are refused during a run. The interface provides no `Alt` shortcuts, because `Alt` combinations behave differently across terminals, shells, tmux and input methods; application-level actions use `Ctrl` only. See [Interface](docs/en/interface.md) for the description of each area and all keyboard shortcuts.

## Commands

Enter `/` to open command candidates and `/help` to list every command. The common commands are:

| Command | Effect |
|---|---|
| `/new` · `/load` · `/sessions` | Create, open, list and switch sessions |
| `/low <text>` · `/brief` | Send text at low priority (taken after the current answer finishes) · switch between the brief and detailed display modes |
| `/model` · `/think` | Switch the model (this session / `a` agent definition / `g` global / `r` same-model sessions) · switch thinking effort |
| `/revert` | Take back a message you sent to edit and send again |
| `/free` · `/clear` | Clear the inbox · clear the screen |
| `/handoff` · `/auto-handoff` | Write a handoff document and switch to a new context (the old session is kept as an archived session) · set the automatic handoff switch |
| `/config` | Open the configuration centre: endpoints, models, image models, MCP servers, agent definitions, settings and plugins |
| `/reload` | Reload tools, skills and MCP servers |
| `/upgrade` | Upgrade the host to the highest version among the release tags |
| `/version` · `/error` | Show host-side version information · show the step, original message and category of the most recent failure |
| `/gc` · `/delete-history` · `/kill` · `/delete` | Reclaim idle child sessions · remove expired historical sessions · terminate the Agent (history is retained) · delete the session |
| `/shutdown` · `/exit` | Shut the host down · exit the program |

`/model`, `/think`, `/revert` and `/handoff` are refused while the Agent is running: these commands modify settings that the session is using, and changing them mid-run would make tool-call formats inconsistent. The complete command list, the scopes of `/model` and the two command attributes are documented in [Commands](docs/en/commands.md). Parallel sessions, handing work to child sessions and handoff are in [Sessions and collaboration](docs/en/sessions.md); skills, user tools, MCP servers, user plugins and scheduled tasks are in [Extensions](docs/en/extensions/index.md).

## Configuration

Configuration is stored on the host side; the client keeps only its own interface preferences. `<data root>/v2/settings.json` holds preference items, including the global `default_model` (the project layer at `<project>/.ai-zen/settings.json` wins over the user layer); endpoints, text models and image models live in `<data root>/v2/models.json` (JSONC, mode `0600`); assistant definitions are in `<data root>/v2/agents/*.json`; skills, user tools and user plugins live in `<data root>/v2/skills/`, `<data root>/v2/tools/` and `<data root>/v2/plugins/` (a project layer can override them); memory is in `<data root>/v2/memory/memory.md`; `<data root>/v2/cli/preferences.json` stores only the interface language and theme. `<data root>` is specified by `AI_ZEN_DIR` and defaults to `~/.ai-zen`. All of it can be edited in the configuration centre (`/config`); see [Configuration](docs/en/configuration/index.md) and [Extensions](docs/en/extensions/index.md).

The model is resolved through three levels in order: a session override, then the assistant definition, then the global fallback (`default_model` in `settings.json`). When none of the three levels resolves a model, the command reports an error and identifies which definition has no bound model, rather than silently choosing a factory model.

The levels offered by `/think` come from the `reasoning_levels` field in the current model record: whichever levels that field lists are available. A model that must think has no off level.

## Shell hook

The shell hook forwards an unrecognized command to the AI:

```bash
ai hook install      # write a command_not_found_* hook into ~/.zshrc or ~/.bashrc
ai hook uninstall    # remove the hook
```

The hook runs `ai --tui --new -- "$@"`: it enters the interface, creates a new session, and sends the original command as the first message. The write target depends on `$SHELL`: when it contains `zsh`, the hook is written to `command_not_found_handler` in `~/.zshrc`; when it contains `bash`, to `command_not_found_handle` in `~/.bashrc`. Other shells are not supported, and the command reports a clear notice.

## Scope and limits

- **Host requirement**: The CLI is not a host. It performs no local inference and keeps no local session store; without a reachable host there is nothing for the client to connect to. To run a host on this machine, execute `npx -y @ai-zen/agents-host@alpha serve`, or connect to a host running elsewhere.
- **Endpoint keys**: The CLI does not manage provider keys. Endpoints and their `api_key` fields belong to the host's configuration, not to the client; the configuration centre edits them through the host. To keep keys off client machines, point the CLI at a remote host.
- **Credential issuance**: The CLI does not issue credentials. It uses the local token at `<data root>/v2/run/token` or a token supplied to it; credential issuance is performed on the host side with `agents-host token create`, documented in the [host README](https://github.com/ai-zen/agents/blob/main/packages/host/README.md).
- **Shell support**: The command-not-found hook is installed for `zsh` and `bash` only. Other shells require an equivalent `ai --tui --new --` invocation to be defined separately.

## Building this repository

This section is intended for contributors working on the CLI itself; end users run the commands described above.

```bash
pnpm install
pnpm build       # rolldown → dist/index.js
pnpm test        # tsc --noEmit -p tsconfig.test.json, then vitest
pnpm test:e2e    # requires real ports and a running host
pnpm dev         # build the workspace host and this CLI, then run the CLI against the local host
```

`pnpm dev` uses the host already running on the data root, or starts one, and leaves it running after the CLI exits. Arguments after `--` are passed to the CLI (`pnpm dev -- --resume`). The workspace links the `@ai-zen/*` packages from `../agents/packages`, so the `agents` repository must be checked out next to this one and built first.

## Documentation

- [Quick start](docs/en/getting-started.md) — installation, the connect screen, the two run modes, the first conversation, exiting and exit codes
- [Interface](docs/en/interface.md) — all keyboard shortcuts, interface behaviour and overlays
- [Commands](docs/en/commands.md) — the complete command list, the scopes and command attributes
- [Sessions and collaboration](docs/en/sessions.md) — kinds of sessions, switching and tidying up, delegating to child sessions, attendance, reclaim, handoff and search
- [Extensions](docs/en/extensions/index.md) — extension points at a glance, when changes take effect and precedence, permissions; skills, tools, MCP servers, user plugins, scheduled tasks
- [Configuration](docs/en/configuration/index.md) — where configuration lives, the configuration centre, models and thinking effort, assistant definitions and thresholds, settings and memory, language and theme
- [Pipeline and hooks](docs/en/pipeline.md) — the output contract and exit codes of one-shot calls, the shell hook
- [Troubleshooting](docs/en/troubleshooting.md) — connection problems, refused commands, notices, capabilities not taking effect, key diagnostics, logs and upgrades
- [Issues](https://github.com/ai-zen/cli/issues) — bug reports and feature requests

## License

MIT, see [`LICENSE`](LICENSE).
