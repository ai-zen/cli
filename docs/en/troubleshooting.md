# Troubleshooting

## Cannot reach the host

The client looks for a host in a fixed order. Check how far it gets:

1. The address given by `--server <url>` (the token comes from `AI_ZEN_SERVER_TOKEN`)
2. The `AI_ZEN_SERVER_URL` environment variable
3. The host remembered last time: `<data root>/v2/cli/connection.json` (exists only after picking a remote host on the connect screen and choosing "remember")
4. The local host: the address in `<data root>/v2/run/host.json` plus the credential in `<data root>/v2/run/token`
5. The local host is not running: start a host (local instance) and wait for it to listen

Whichever host 1 or 2 names is the only one contacted (no discovery file is read, nothing is started); only when none of the first four is there, or the remembered one is local, do steps 4 and 5 apply.

Three diagnostics:

```bash
ai --server-status                 # print host status; does not start one, does not open the interface
cat <data root>/v2/run/host.json   # who is serving: address, port, pid
ls -l <data root>/v2/run/token     # whether the local credential exists
```

`--server-status` returns 0 when a host is running and 1 when not, which makes it usable in scripts. It only looks at the address given by `--server` / `AI_ZEN_SERVER_URL` and at the **local** discovery file — it does not read the remote host remembered in `connection.json`; to ask about a remote one, pass `--server <url>`. If the process recorded in `host.json` is gone (killed with `-9`, machine rebooted), the file may be stale: delete it, or just start the host and it will overwrite it.

For a remote host, check three things first: the address scheme (no scheme means `ws://`), whether the host was started with `--public` (a loopback-only instance cannot be reached from outside), and whether a credential was minted on that machine with `token create`.

## Notices in the interface

The notice bar stays out of the transcript; `Ctrl+X` clears this session's notices, `Ctrl+G` clears all (that hint sits in the key-hint row under the input). The common ones:

| Notice | Meaning |
|---|---|
| `✖ Cannot start the session: {error}` | Waking failed: the definition could not be read, no model resolved, the history shape is wrong |
| `Could not resume this session: {error}` | Continuing the session that was last open failed |
| `A handoff is in progress, so this message was not sent. Press Esc to abort the handoff and restore the previous state` | Input is not accepted during a handoff; the second sentence states the next step |
| `Handoff interrupted; the previous state has been restored` | `Esc` was pressed |
| `No workspace entered yet: @ completion is unavailable` | No workspace has been selected, so there is no file list to complete from |
| `Could not read the notice list, so nothing was cleared: {error}` | Clearing all with `Ctrl+G` could not read the list (usually the connection dropped); check whether the host is still running |

## Commands refused

"Unavailable while busy": `/model`, `/think`, `/back`, `/handoff` and `/migrate` carry that mark in the slash menu, and typing one says `/{name} needs this session idle: …` — they change settings the session is currently using, so they do not run while the agent is busy. Wait for the batch to finish, or interrupt with `Ctrl+C`.

The input row is held during `/title`, `/handoff` and `/migrate` because those call a model for tens of seconds. Keys typed then do nothing — they are held, not lost.

## New capabilities do not take effect

Check three things, in order:

1. Is the file in the right directory. Tools go in `.agents/tools/` (in the workspace) or `<data root>/v2/tools/`; a skill is one directory per skill holding a `SKILL.md`, looked up in `.ai-zen/skills/<id>/SKILL.md`, `.agents/skills/<id>/SKILL.md` (in the workspace), `<data root>/v2/skills/<id>/SKILL.md` and `~/.agents/skills/<id>/SKILL.md`. What sits in `agents/` (`<data root>/v2/agents/<id>.json`) is an agent definition, not a capability
2. Is the name claimed by a nearer layer. The nearest layer wins, so a file in the workspace shadows one under the data root
3. The host-side refresh timing. The `autoRefreshTools` cell in `settings.json` has three tiers: `inner-loop-start` (the factory default: re-read before every request, so the next request sees the file), `outer-loop-start` (seen the next time the agent is woken) and `off` (only `/reload` applies it)

`/reload` reports the result: when sessions use the workspace, "Reloaded: tools, skills and MCP servers used by this workspace were re-read from disk"; when none do, "Reloaded: no session is using this workspace right now; it will be assembled from the new settings on next use"; workspaces not refreshed this time and files that could not be read are listed separately.

## Keys have no effect

Terminals encode keys very differently, especially macOS `Option` and `PgUp`/`PgDn`. Turn on key diagnostics:

```bash
AIZ_DEBUG_KEYS=1 ai                       # appends to <data root>/v2/logs/cli/keys.log
AIZ_DEBUG_KEYS=1 AIZ_KEYS_FILE=/tmp/k aiz # writes to a specific file
```

The switch is read once at process start; setting it while the process runs has no effect. How to read the log:

| Observation | Conclusion |
|---|---|
| The key was pressed, no new line in the log | The key never arrived: a system shortcut or the terminal's key mapping took it |
| There is a line, but `input` / `flags` differ from what you expect | The sequence arrives; the matching rules are the problem |
| There is a line with `raw=false` | The terminal is not in raw mode and interpreted the key itself |

`Alt` combinations are deliberately not shortcuts: they behave differently across terminals, shells, tmux and input methods. Use the `Ctrl` equivalents.

## Logs

The client writes no log file itself: its diagnostics go to stderr (in pipeline mode stdout is reserved for the result), so redirect it to keep a copy. The host side does have a landing spot — whichever process starts it decides which file its output goes into:

| Location | Content |
|---|---|
| `<data root>/v2/logs/acp-spawn.log` | The output of the host the client (command line / ACP) started |
| `<data root>/v2/logs/app.log` | The output of the app that `agents-host serve` started (see [Getting started](getting-started.md)) |
| `<data root>/v2/logs/cli/keys.log` | Key diagnostics, written only on a run with `AIZ_DEBUG_KEYS=1` |
| `<data root>/v2/run/host.json` | The host's address and pid, for deciding whether it is alive |

## Upgrades

```bash
# inside the interface
/upgrade
```

It queries the release tags for the highest version, confirms with the user, and then has the host record the version to launch next and exit to perform the upgrade; package installation and startup are handled by the launcher. Other clients on this machine (including the desktop app) disconnect during the upgrade. A **remote** host reached by address cannot be upgraded: `/upgrade` reports "This connection is to a remote host reached by address: packages cannot be installed on that machine, so the upgrade cannot be performed".

Two common failures:

- "Already on the latest version v{version}; no newer release tag is available": no higher resolvable version exists among the tags
- "Cannot fetch releases for @ai-zen/agents-host (registry unreachable, or no parseable version tag); nothing was changed": the registry is unreachable, or the tags carry no resolvable version number. Check the network and the registry configuration

When a host upgrade fails it reports the reason and keeps running the old version. Sessions and history are stored in the database and unaffected, but the interrupted request is not resent.

## Three ways to stop

| Action | Session | Agent | Host |
|---|---|---|---|
| `/kill` | Kept | Terminated | Keeps running |
| `/delete` | Deleted, with messages and assets | Terminated | Keeps running |
| `/shutdown` | Kept | All terminated | Shut down; the interface returns to the connect screen |
