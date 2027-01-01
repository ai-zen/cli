# Troubleshooting

## Cannot connect to the host

The client looks for a host in a fixed order. You can use the following steps to determine how far the connection has progressed:

1. The address specified by `--server <url>` (the token comes from `AI_ZEN_SERVER_TOKEN`)
2. The `AI_ZEN_SERVER_URL` environment variable
3. The host recorded last time: `<data root>/v2/cli/connection.json` (written by the connect screen: choosing "Local" records `local`; choosing a remote host and "remember" records the address and the token)
4. The local host's address: `<data root>/v2/run/host.json`, with the credential at `<data root>/v2/run/token`
5. The local host not running: the client starts a host (local instance) and waits for it to begin listening

When item 1 or 2 names a host, the client contacts only that host (it does not read the local discovery file and starts no process); steps 4 and 5 run only when items 1 to 4 are all absent or point to the local host.

Diagnostic steps:

```bash
ai --server-status                 # print the host status (JSON); does not start a host or open the interface
cat <data root>/v2/run/host.json   # view the currently serving host: address, port, process ID
ls -l <data root>/v2/run/token     # check whether the local credential exists
```

`--server-status` returns 0 when the host is running and 1 when it is not, so it can be used directly in scripts. While running it prints `running`, `endpoint` and `host` (the versions of the host, the SDK and Core); otherwise it prints `reason`. The command only examines the address specified by `--server` / `AI_ZEN_SERVER_URL` and the **local** discovery file; it does not read the remote host recorded in `connection.json`. To query a remote host, pass `--server <url>` as well. If the process recorded in `host.json` no longer exists (for example, it was terminated with `kill -9` or the machine restarted), the file may be left behind: you can delete the file, or start the host, which overwrites it with new content.

When a remote host cannot be reached, check the following three items in order: the address's protocol prefix (when omitted, it is treated as `ws://`), whether the host was started with `--public` (a host listening only on the loopback address cannot be reached externally), and whether a credential has been generated on that machine with `token create`.

## The first-run setup appears on start

The first-run setup appears when the host has no usable model or API key: choose a provider (the list comes from the endpoints registered on the host; pick "New endpoint" when nothing is available) and enter its key, and you enter the chat after saving. Pressing `Esc` abandons the setup and the program exits; complete it later with `/config` at any time. If you have already entered a key but the setup still appears, check in `/config` under Endpoints that the key was saved and that the target model is bound to an endpoint.

## Interface notices

The notice bar never enters the session transcript; `Ctrl+X` clears this session's notices and `Ctrl+G` clears all notices (the corresponding hints appear in the key-hint row below the input). Common notices are listed below:

| Notice | Meaning |
|---|---|
| `✖ Cannot start the session: {error}` | Wake failed: the definition cannot be read, the model cannot be resolved, or the history structure is incorrect |
| `Could not resume this session: {error}` | Failed to resume from the session that was last open |
| `A handoff is in progress, so this message was not sent. Press Esc to abort the handoff and restore the previous state` | Input is not accepted during a handoff; the second sentence states the next step |
| `Handoff interrupted; the previous state has been restored` | `Esc` was pressed to abort the handoff |
| `No workspace entered yet: @ completion is unavailable` | No workspace has been selected, so no file list can be obtained |
| `Could not read the notice list, so nothing was cleared: {error}` | Pressing `Ctrl+G` to clear all could not read the list (usually the connection has dropped); confirm first whether the host is still running |

## Commands refused

"Unavailable while busy": `/model`, `/think`, `/revert` and `/handoff` carry this mark in the slash menu, and running one reports `/{name} needs an idle session: …`. These commands do not run while the session is answering a round; entries still queued do not matter. Wait for the current answer to finish, or press `Ctrl+C` to abort.

The input box is locked during `/title` and `/handoff`: these commands need to call a model and may take tens of seconds. Content entered during this period does not take effect; it is not lost, but is held temporarily.

## Newly added capabilities not taking effect

Please check in order (the complete locations, formats and timings of every extension point are in [Extensions](extensions/index.md)):

1. Whether the file is in the correct directory. User tools belong in `<project>/.agents/tools/` or `<data root>/v2/tools/`; a skill is one `SKILL.md` per directory, recognized at `<project>/.ai-zen/skills/<id>/SKILL.md`, `<project>/.agents/skills/<id>/SKILL.md`, `<data root>/v2/skills/<id>/SKILL.md` and `~/.agents/skills/<id>/SKILL.md`; MCP servers live in the `mcp.json` files of the various layers; user plugins live in `<data root>/v2/plugins/<id>/plugin.json`; what is stored in `agents/` (`<data root>/v2/agents/<id>.json`) are assistant definitions, not capabilities
2. Whether the name is claimed by a nearer layer. A same-named item resolves to the nearer layer: a same-named item in the project directory shadows one under the data root
3. The refresh timing on the host side. The `autoRefreshTools` setting has three values: `inner-loop-start` (factory default; re-scanned before every request, so visible on the next request), `outer-loop-start` (visible when the next batch starts), and `off` (takes effect only through `/reload`)
4. Whether the assistant definition's permissions let the capability through. A dimension that is not written denies everything, and a capability that is excluded never enters the model's capability list
5. Whether the user plugin installed. The Plugins group of the configuration centre shows its state and failure reason; after editing plugin files, disable and enable it again in that group
6. Whether memory is in effect. Memory is read only when a root session is created and at a root handoff; a session that is already open keeps the old content

The reply from `/reload` reports the result: when sessions are using the workspace, it shows `Reloaded: tools, skills and MCP servers used by this workspace were re-read from disk`; when no session is using the workspace, it shows `Reloaded: no session is currently using this workspace; it will be assembled from the new settings on next use`. Workspaces not refreshed this time and files that could not be read are listed separately.

## Keys have no response

Key encodings differ considerably between terminals (especially macOS Option and `PgUp`/`PgDn`). You can enable key diagnostics:

```bash
AIZ_DEBUG_KEYS=1 ai                       # appends to <data root>/v2/logs/cli/keys.log
AIZ_DEBUG_KEYS=1 AIZ_KEYS_FILE=/tmp/k aiz # writes to the specified file
```

This switch is read only once when the process starts; setting it during a run has no effect. To interpret the log:

| Observation | Conclusion |
|---|---|
| No new line in the log after a key is pressed | The key never reached the application: it was intercepted by a system shortcut or the terminal's key mapping |
| A new line appears, but `input` / `flags` differ from expectations | The sequence was received; the issue is in the matching rules |
| A new line appears with `raw=false` | The terminal is not in raw mode; the key is handled by the terminal itself |

The interface does not set `Alt` combinations as shortcuts, because their behaviour differs across terminals, shells, tmux and input methods. Please use the equivalent `Ctrl` keys.

## Logs

The client itself does not write log files: diagnostics go to stderr (in pipeline mode stdout is used only for the result), and you can redirect stderr to keep a copy. On the host side there are fixed locations, and whether the background App is started by the client, by ACP or by `agents-host serve`, its output goes to the same log:

| Location | Content |
|---|---|
| `<data root>/v2/logs/app.log` | Output of the background App (started by the client, ACP or `agents-host serve`; see [Quick start](getting-started.md)) |
| `<data root>/v2/logs/cli/keys.log` | Key diagnostics, written only during runs with `AIZ_DEBUG_KEYS=1` |
| `<data root>/v2/run/host.json` | The host's address and process ID, used to determine whether the host is running |

## Upgrades

```bash
# inside the interactive interface
/upgrade
```

This command queries the highest version among the release tags; after confirmation, the host records the version for its next start and exits to perform the upgrade, while package installation and startup are handled by the launch method. During this period, other clients on this machine (including the desktop app) disconnect. A **remote** host connected by address cannot be upgraded: `/upgrade` reports `This connection is to a remote host reached by address: packages cannot be installed on that machine, so the upgrade cannot be performed`.

Common failures:

- `Already on the latest version v{version}; no newer release tag is available`: there is no resolvable version higher than the current one among the release tags
- `Cannot fetch releases for {pkg} (registry unreachable, or no parseable version tag); nothing was changed`: the registry is unreachable, or the tags contain no parseable version number. Please check the network and registry configuration

When the host does not move to the target version, the reason is reported (`The host did not move to v{version}: {error} (it is still running v{current})`) and the host continues running the old version. Sessions and history are stored in the database and are unaffected, but the interrupted request is not resent automatically.

## Differences between the stop operations

| Operation | Session | Agent | Host |
|---|---|---|---|
| `/kill` | Kept | Terminated | Keeps running |
| `/delete` | Deleted, including messages and assets | Terminated | Keeps running |
| `/shutdown` | Kept | All terminated | Shut down; the interface returns to the connect screen |
