# AI-Zen CLI

[![npm version](https://img.shields.io/npm/v/@ai-zen/cli)](https://www.npmjs.com/package/@ai-zen/cli)
[![unpacked size](https://img.shields.io/npm/unpacked-size/@ai-zen/cli)](https://www.npmjs.com/package/@ai-zen/cli)
[![license](https://img.shields.io/npm/l/@ai-zen/cli)](https://github.com/ai-zen/cli/blob/main/LICENSE)

The terminal client for AI-Zen agents. One executable takes either of two modes: an interactive interface for a person at a terminal, and pure stdio for scripts and pipes. The client connects to a host, renders the session and sends commands; sessions, history, model configuration and provider keys live on the host.

English | [中文](README.zh.md)

## Install

Node.js 24 or newer, and a host to connect to — either one already running, or none, in which case the client starts a local one.

```bash
npm i -g @ai-zen/cli
ai
```

```console
$ ai --version
2.0.0-alpha.17
```

`ai`, `aiz` and `zen` are three names for the same entry point. Without a global install there is a single command to run, which installs nothing permanently:

```bash
npx -y @ai-zen/cli@alpha
```

Startup lands on the connect screen. Choosing "local" makes sure a host is running on this machine, downloading it first if necessary, and connects to it; choosing "remote" asks for an address and a token. The address may be `wss://example.com/ai-zen` or `10.0.0.5:8790`, and a value with no scheme is treated as `ws://`. An empty token means the local host's token, which is written to `<data root>/v2/run/token` when that host starts.

An explicit target skips the screen, and scripts can pass the same two facts through the environment:

```bash
ai --server ws://192.168.1.10:8790
AI_ZEN_SERVER_URL=wss://example.com/ai-zen AI_ZEN_SERVER_TOKEN=<token> ai "summarise this log"
```

The remote token goes in `AI_ZEN_SERVER_TOKEN` rather than on the command line, because argv appears in `ps` output and in shell history. `ai --server-status` prints the status of the running host as JSON, starts nothing, opens no interface, and exits 1 when no host is running. The host runs in the background: `agents-host serve` only ensures that it is up, starting it if needed, and then exits; the process that actually serves requests is started through the internal `app` subcommand, and its log is written to `<data root>/v2/logs/app.log`.

## Two modes

One process takes exactly one of them:

| Invocation | Mode |
|---|---|
| With positional arguments, or stdin / stdout not a TTY | Pure stdio: one call, stdout carries only the final assistant text, logs and progress go to stderr |
| No arguments and both stdin and stdout TTYs, or `--tui` | Interactive interface |

```bash
ai "which build scripts does this repo use"   # one-shot, nothing persisted
ai --save "read src and summarise it"         # one-shot, written into a real session
ai --new                                      # open the interface on a new session
```

Exit codes come in three bands: `0` success; `1` failure after the run has started; `2` the command itself was wrong, such as `--tui` without a TTY, a malformed address, or no input. Scripts can rely on that split.

## Inside the interface

From the bottom up: status bar, input area, inbox area, phase row, command and file candidate menu, attached images, notice bar, and the transcript filling the rest. Type to the input row and press `Enter`; `/` opens the command menu, `@` completes file paths, and `PgUp` / `PgDn` look back through history.

| Key | Effect |
|---|---|
| `Enter` / `Ctrl+J` | Send / newline |
| `/` · `@` | Command menu · file completion |
| `PgUp` `PgDn` | Look back through history |
| `Ctrl+C` | Aborts while the agent generates, clears the input when there is a draft, exits on an empty input |
| `Ctrl+D` twice | Exits the program and leaves the host running |
| `Ctrl+X` / `Ctrl+G` | Clear this session's notices / clear all notices |

While the agent runs, typing is still possible, but only abort and looking back take effect: anything sent waits in the inbox and is taken when the current batch finishes. There are no `Alt` shortcuts, because they behave differently across terminals, shells, tmux and input methods; application-level actions live on `Ctrl` only. Every area and all key bindings are in [Interface](docs/en/interface.md).

## Commands

Type `/` for candidates and `/help` for the whole list. The common ones:

| Command | Effect |
|---|---|
| `/new` `/load` `/sessions` | Create, open, list and switch sessions |
| `/low <text>` `/brief` | Send the text at low priority (taken up once the current round finishes); switch between the brief and detailed display |
| `/ws` | Workspaces: list, switch, create, delete |
| `/model` `/think` | Switch model (session, agent definition or global) and thinking level |
| `/back` | Take back the last user message to edit and resend |
| `/free` `/clear` | Empty the inbox · clear the screen |
| `/handoff` `/migrate` | Write a handoff document; write it and swap memory |
| `/config` | Configuration centre: endpoints, models, agent definitions |
| `/reload` | Reload tools, skills and MCP servers |
| `/upgrade` | Upgrade the host to the highest release tag |
| `/kill` `/delete` `/shutdown` `/exit` | Terminate the agent, delete the session, shut the host down, exit the program |

`/model`, `/think`, `/back`, `/handoff` and `/migrate` are refused while the agent is busy: each changes settings the session is using at that moment, and swapping them mid-run makes tool call formats mismatch. The full list, its two scopes and its two attributes are in [Commands](docs/en/commands.md).

## Configuration

Configuration is kept on the host side; the client stores only its own interface preferences. `<data root>/v2/settings.json` holds the preferences, including the global `defaultModel` (the workspace layer lives in `<workspace>/.ai-zen/settings.json`); endpoints, text models and image models live in the host's database and are managed through the `models.*` procedures; agent definitions are in `<data root>/v2/agents/*.json`; `<data root>/v2/cli/preferences.json` holds nothing but the interface language. `<data root>` comes from `AI_ZEN_DIR` and defaults to `~/.ai-zen`.

The model is resolved in three levels: a session override, then the agent definition, then the global fallback (`defaultModel` in `settings.json`). When all three are empty the command fails and names the definition with no bound model, rather than quietly picking a factory model.

`/think` offers the levels the current model lists in its `reasoningLevels` record: whatever that record holds is what you can pick, and a model that must think has no off level.

## Shell hook

The hook turns a mistyped command into a question for the model:

```bash
ai hook install      # writes a command_not_found_* hook into ~/.zshrc or ~/.bashrc
ai hook uninstall
```

It runs `ai --tui --new -- "$@"`: the interface opens, a new session starts, and the mistyped command is sent as the first message. Shells other than `zsh` and `bash` are not supported.

## What it does not do

- It is not a host. There is no local inference and no local session store: without a reachable host the client has nothing to talk to. Start one on this machine with `npx -y @ai-zen/agents-host@alpha serve`, or connect to one that runs elsewhere.
- It does not manage provider keys. Endpoints and their `apiKey` fields belong to the host's configuration, not to the client; the configuration centre edits them through the host. An installation that must keep keys off client machines points the CLI at a remote host.
- It does not mint credentials. It uses the local token at `<data root>/v2/run/token` or the one given to it; minting is `agents-host token create` on the host side, documented in the [host README](https://github.com/ai-zen/agents/blob/main/packages/host/README.md).
- It does not serve other shells. The command-not-found hook is installed for `zsh` and `bash` only; for anything else, define the equivalent yourself with `ai --tui --new --`.

## Build this repository

Only for work on the CLI itself; the commands above are what end users run.

```bash
pnpm install
pnpm build       # rolldown → dist/index.js
pnpm test        # tsc --noEmit -p tsconfig.test.json, then vitest
pnpm test:e2e    # needs real ports and a running host
pnpm dev         # build the workspace host and this CLI, run the CLI against the local host
```

`pnpm dev` uses the host already running on the data root, or starts one, and leaves it running when the CLI exits. Arguments after `--` go to the CLI (`pnpm dev -- --resume`). The workspace links the `@ai-zen/*` packages from `../agents/packages`, so that repository has to be checked out next to this one and built first.

## Documentation

- [Getting started](docs/en/getting-started.md) — install, the connect screen, both modes, exit codes
- [Interface](docs/en/interface.md) — every area, all key bindings, overlays
- [Commands](docs/en/commands.md) — the full list, its scopes and attributes
- [Configuration](docs/en/configuration.md) — the configuration centre, model resolution, thinking levels, thresholds
- [Pipeline and hooks](docs/en/pipeline.md) — the output contract of a one-shot call, the shell hook
- [Troubleshooting](docs/en/troubleshooting.md) — cannot connect, commands refused, diagnostics, logs, upgrades
- [Issues](https://github.com/ai-zen/cli/issues) — bug reports and feature requests

## License

MIT, see [`LICENSE`](LICENSE).
