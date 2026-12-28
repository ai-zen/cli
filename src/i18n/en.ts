export const en: Record<string, string> = {
  "input.placeholder": "Type a message, / commands, @ files…",
  "input.hint.ready": "Enter send · Ctrl+J newline · / commands · PgUp history",
  "input.hint.paused": "Ctrl+R resumes taking input · Enter sends · PgUp for history",
  "input.hint.working": "Esc interrupts · PgUp for history",
  "input.hint.scrolling": "↕ browsing history · PgUp/PgDn pages · sending jumps back to the bottom",
  "input.hint.initializing": "Initializing…",
  "mention.scanning": "Reading workspace files…",
  "input.pastedImages": "{n} attached · Ctrl+V add more · Esc to clear",

  "status.queued": "queued",
  "status.gate": "{name}\u00a0{state}",
  "status.gateInput": "inbox",
  "status.gateOutput": "taking",
  "status.gateOpen": "open",
  "status.gateClosed": "paused",
  "status.dead": "terminated",
  "status.noModel": "—",
  "status.effort": " · thinking ",
  "status.context": "context\u00a0{n}%",
  "status.last_tokens": "this answer\u00a0{n}",
  "status.total_tokens": "total\u00a0{n}",
  "status.avgRate": "⚡\u00a0avg\u00a0{rate}",

  "effort.off": "off",
  "effort.minimal": "minimal",
  "effort.low": "low",
  "effort.medium": "medium",
  "effort.high": "high",
  "effort.xhigh": "xhigh",
  "effort.max": "max",
  "effort.default": "default",
  "effort.custom": "custom",
  "effort.unsupported": "—",

  "phase.working": "Working…",
  "phase.connecting": "Connecting…",
  "phase.waitingFirstToken": "Awaiting first token…",
  "phase.thinking": "Thinking…",
  "phase.toolCalling": "Calling tool…",
  "phase.toolWaiting": "Waiting for the tool…",
  "phase.streaming": "Streaming…",
  "phase.handoff": "Handing off…",

  "inbox.pending": "pending",
  "inbox.more": "{n} more waiting",

  "notice.reloaded": "New settings applied (messages retained)",
  "notice.draftSaved": "Input saved (Ctrl+S to restore)",
  "notice.draftRestored": "Draft restored",
  "notice.imagePasted": "Image pasted ({n} attached). Enter to send",
  "notice.imagesCleared": "Attached images cleared",
  "notice.textTooLarge":
    "Clipboard text is {size}KB, which exceeds the {limit}KB limit, so nothing was pasted. Save long content to a file and reference it with @",
  "notice.clipboardEmpty": "The clipboard is empty",
  "notice.clipboardUnavailable":
    "No clipboard tool found: pbpaste on macOS, wl-paste or xclip on Linux",
  "notice.inputCleared": "Input cleared · press Ctrl+C again to exit",
  "notice.handoffBlocksInput":
    "A handoff is in progress, so this message was not sent. Press Esc to abort the handoff and restore the previous state",
  "notice.handoffAborted": "Handoff interrupted; the previous state has been restored",
  "notice.resumeFailed": "Could not resume this session: {error}",
  "notice.pressCtrlDAgain": "Press Ctrl+D again to exit",
  "notice.languageChanged": "Interface language switched to English",
  "notice.languageHostFailed":
    "The host side still uses the old language: {error} (this machine has switched)",
  "notice.deleteAllHint": "Ctrl+X clears this session's notices · Ctrl+G clears all",
  "notice.deleteAllFailed": "Could not clear the notices: {error}",
  "notice.mentionNoWorkspace": "No workspace entered yet: @ completion is unavailable",
  "notice.deleteAllAllTitle":
    "Clear all {n} notices? This includes global notices and unseen notices from other sessions. This cannot be undone.",
  "notice.deleteAllAllConfirm": "Clear all",
  "notice.deleteAllAllCancel": "Keep them",
  "notice.deleteAllAllDone":
    "Cleared all {n} notices (including global notices and notices from other sessions)",
  "notice.deleteAllAllCancelled": "No notices were cleared",
  "notice.deleteAllAllFailed": "Could not clear all notices: {error}",
  "notice.deleteAllAllListFailed":
    "Could not read the notice list, so nothing was cleared: {error}",
  "notice.imagePickTitle": "Select an image to open with the system default program",
  "notice.imagePickItem": "Message {message} · image {image}",
  "notice.imagePickEmpty":
    "No openable image in this session (only images stored as assets can be opened)",
  "notice.imageOpened": "Opened with the system default program: {path}",
  "notice.imageGone": "The image no longer exists: {error}",
  "notice.imageTempFailed":
    "The image was received, but it could not be written to a temporary file: {error}",
  "notice.imageNoOpener":
    "The image was retrieved, but no open command is available on this machine (tried {command}): the file is at {path}",
  "notice.imageOpenFailed":
    "The image could not be opened ({command} exited {code}): the file is at {path}",
  "cmd.load.desc": "Open a saved session (a: all workspaces)",
  "cmd.sessions.desc": "List sessions and switch (a crosses workspaces)",
  "cmd.ws.desc": "Workspace: list, pick, create, delete",
  "cmd.pin.desc": "Pin the current session, or unpin it",
  "cmd.new.desc": "Start a new session",
  "cmd.back.desc": "Take back the last message to edit and resend",
  "cmd.title.desc": "Have the model rename this session",
  "cmd.form.desc": "Debug: show every kind of form field at once",
  "cmd.form.title": "Form fields (↑↓ switch field, ←→ switch option, space toggles, Enter submits)",
  "cmd.form.fieldText": "Text (required)",
  "cmd.form.fieldTextHint": "40 chars max",
  "cmd.form.fieldEmail": "Email (format: email)",
  "cmd.form.fieldEnum": "Single choice (required)",
  "cmd.form.enumSelf": "First",
  "cmd.form.enumSummary": "Second",
  "cmd.form.enumNo": "Third",
  "cmd.form.fieldNumber": "Number (1-10)",
  "cmd.form.fieldInteger": "Integer",
  "cmd.form.fieldBoolean": "Boolean",
  "cmd.form.fieldMulti": "Multi-select (max 2)",
  "cmd.form.empty": "(empty)",
  "cmd.form.done": "Form content: {fields}",
  "cmd.form.skipped": "Nothing entered; the form was closed",
  "cmd.rename.desc": "Rename this session",
  "cmd.rename.usage": "Current name: {name}. Usage: /rename <name>",
  "cmd.rename.done": 'Renamed to "{name}"',
  "cmd.title.done": 'Renamed to "{name}"',
  "cmd.title.unchanged": "The model did not provide a usable name; the name is unchanged",
  "cmd.title.rowChanged":
    "The name was not changed: the record was modified before the name could be written back",
  "cmd.editor.desc": "Compose a long message in your editor",
  "cmd.clear.desc": "Clear the screen",
  "cmd.free.desc": "Clear the inbox",
  "cmd.brief.desc": "Toggle brief / detailed mode",
  "cmd.brief.brief": "Switched to brief mode",
  "cmd.brief.detailed": "Switched to detailed mode",
  "cmd.brief.saveFailed": "{mode}, but saving to the host settings failed: {error}",
  "cmd.free.inboxCleared": "Cleared {n} message(s)",
  "cmd.low.desc": "Send the text as a low-priority message",
  "cmd.low.empty": "Nothing to send. Usage: /low <text>",
  "cmd.config.desc": "Open the configuration center: endpoints, models",
  "cmd.menuNeedsIdle": "unavailable while busy",
  "cmd.needsIdle":
    "{name} requires an idle session: a response is in progress. Switching models or reasoning effort during a response would mix settings in the same request, and revert and handoff will also be refused",
  "cmd.model.desc": "Session/-a agent/-g global/-r same-model sessions",
  "cmd.agent.desc": "Set the default agent (new sessions only)",
  "cmd.reload.desc": "Rediscover tools, skills and MCP servers",
  "cmd.upgrade.desc": "Move the host to the highest release tag",
  "cmd.mcp.desc": "Manage MCP servers: add, remove, edit, toggle",
  "cmd.lang.desc": "Switch interface language",
  "cmd.think.desc": "Thinking effort: session; -a agent definition",
  "cmd.key.desc": "Set the endpoint's API key",
  "cmd.handoff.desc": "Write the handoff document only (no context swap)",
  "cmd.migrate.desc": "Write the document and switch to a new context",
  "cmd.version.desc": "Show version information",
  "cmd.help.desc": "Show this help",
  "cmd.kill.desc": "Kill this session's agent (history stays)",
  "cmd.deleteHistory.desc": "Delete expired history sessions (records, messages and assets)",
  "cmd.gc.desc": "Reclaim idle leaf child sessions now (only stops agents in memory; records and history stay)",
  "cmd.autoHandoff.desc": "Set the automatic handoff switch of this session (off / on / smart)",
  "cmd.autoHandoff.syntax": "[off|on|smart]",
  "cmd.autoHandoff.help":
    "With no argument a picker opens: off asks with a form above the handoff line, on starts a self handoff directly above the handoff line, and smart starts a self handoff only while nobody is attending the session and asks otherwise. The value can also be given right after the command.",
  "cmd.delete.desc": "Delete this session: messages and assets go too",
  "cmd.shutdown.desc": "Shut the host down, back to the connect screen",
  "cmd.exit.desc": "Quit the CLI (the host keeps running)",
  "cmd.running": "Running /{name}…",
  "cmd.failed": "Command /{name} did not finish: {error}",
  "cmd.error.desc": "Show the last failure: step, original text, class",
  "cmd.error.none": "No failure has been recorded yet",
  "cmd.error.title": "Failure {index}/{total}",
  "cmd.error.range": "Only the last {n} failures are kept: /error takes an index from 1 to {n}",
  "cmd.error.sentence": "Sentence: {text}",
  "cmd.error.hostCode": "Class: {code}",
  "cmd.error.path": "Step: {path}",
  "cmd.error.errorName": "Original error: {name}",
  "cmd.error.original": "Original: {text}",
  "cmd.error.issue": "Issue {index}: {text}",
  "cmd.error.cause": "Cause {index}: {text}",

  "common.current": " (current)",
  "common.listSeparator": ", ",
  "cmd.model.noModels": "No models yet",
  "cmd.model.title": "Switch model ({scope} · {endpoint}) · now: {level}",
  "cmd.model.endpointTitle": "Choose a provider ({scope}) · now: {level}",
  "cmd.model.endpointHint": "{count} models",
  "cmd.model.scope.session": "this session",
  "cmd.model.scope.agent": "agent",
  "cmd.model.scope.global": "global",
  "cmd.model.scope.matching": "same-model sessions",
  "cmd.model.replaced": "Switched {n} session(s) to {name} ({id})",
  "cmd.model.replacedSkipped":
    "Switched {n} session(s) to {name} ({id}); {skipped} running, skipped",
  "cmd.model.allAlready": "Every session on the current model already uses {name} ({id})",
  "cmd.model.cancelled": "Model switch cancelled",
  "cmd.agent.noAgents": "No agent definitions yet",
  "cmd.agent.title": "Pick the primary agent; it also becomes the default",
  "cmd.agent.cancelled": "Agent switch cancelled",
  "cmd.reload.done":
    "Reloaded: tools, skills and MCP servers used by this workspace were re-read from disk",
  "cmd.reload.idle":
    "Reloaded: no session is currently using this workspace; it will be assembled from the new settings on next use",
  "cmd.reload.stale":
    "These workspaces were not refreshed this time and still run on the old settings: {cwds}",
  "cmd.reload.errors": "Some files could not be read: {reasons}",
  "cmd.upgrade.newest":
    "Already on the latest version v{version}; no newer release tag is available",
  "cmd.upgrade.unknownVersion": "unknown",
  "cmd.upgrade.stopFailed":
    "Recorded v{version} for the next start, but could not stop the old host process: {error}",
  "cmd.upgrade.pinnedNotRunning":
    "No host is running on this machine: recorded v{version} for the next start",
  "cmd.upgrade.offlineDone":
    "Recorded v{version} for the next start · pick Local on the connect screen to launch it",
  "cmd.upgrade.found": "New version found: v{current} → v{target}",
  "cmd.upgrade.confirmTitle":
    "Upgrade the host: v{current} → v{target}. The host first verifies that this version is available and records the version to launch next, then exits to perform the upgrade; the launcher then takes over: {installing}{starting}. Other clients connected to this machine (including the desktop app) will be disconnected.",
  "cmd.upgrade.confirm": "Upgrade the host",
  "cmd.upgrade.cancel": "Cancel",
  "cmd.upgrade.cancelled": "No upgrade: the host is still v{current}",
  "cmd.upgrade.tagsFailed":
    "Cannot fetch releases for {pkg} (registry unreachable, or no parseable version tag); nothing was changed",
  "cmd.upgrade.handoff":
    "The host was asked to upgrade to v{version}: it verifies that this version is available, records the version to launch next, then exits to perform the upgrade",
  "cmd.upgrade.rejected":
    "The host did not move to v{version}: {error} (it is still running v{current})",
  "cmd.upgrade.backToConnect":
    "The host is being relaunched as v{version}; reconnect once it is back",
  "cmd.upgrade.waiting":
    "The host is restarting as v{version}; waiting for the launcher on that machine to start it…",
  "cmd.upgrade.remoteDone":
    "The host has been upgraded to v{version}: reconnect to use this version",
  "cmd.upgrade.remoteNotBack":
    "The host exited for v{version} and did not restart within {seconds}s: the launcher on that machine did not start it (the package could not be installed, or no such launcher exists)",
  "cmd.upgrade.remoteWrongVersion":
    "The host restarted as v{actual} rather than the target v{version}: the launcher on that machine started a different version",
  "cmd.think.followDefault": "Follow the model default",
  "cmd.think.clearHintSession": "Remove this session's reasoning params",
  "cmd.think.clearHintAgent": "Remove the agent's reasoning params",
  "cmd.think.cancelled": "Reasoning effort change cancelled",
  "cmd.think.unchanged": "Reasoning effort unchanged",
  "cmd.help.title": "Available commands:",
  "cmd.help.footer": "Run /help <command> for the usage and details of one command",
  "cmd.help.usage": "Usage: {usage}",
  "cmd.help.aliases": "Aliases: {list}",
  "cmd.help.needsIdle": "Needs an idle session: unavailable while a response is in progress",
  "cmd.help.blocksInput": "Blocks input: the input box is locked while it runs",
  "cmd.group.session": "Session",
  "cmd.group.control": "Run control",
  "cmd.group.config": "Configuration and models",
  "cmd.group.other": "Other",
  "cmd.load.syntax": "[a]",
  "cmd.load.help":
    "a lists and picks across all workspaces; without it only the current workspace's sessions are listed.",
  "cmd.sessions.syntax": "[a]",
  "cmd.sessions.help":
    "a lists and switches across all workspaces; without it only the current workspace's sessions are listed.",
  "cmd.ws.syntax": "[new [path] | delete <name or ID>]",
  "cmd.ws.help":
    "Without arguments: open the workspace picker.\n/ws new [path]: create a workspace for that directory and switch to it (the current directory when no path is given).\n/ws delete <name or ID>: delete the workspace and the sessions under it; the directory contents are untouched.",
  "cmd.pin.syntax": "[on|off]",
  "cmd.pin.help":
    "Without arguments: toggle whether the current session is pinned; on pins it, off unpins it.",
  "cmd.rename.syntax": "<name>",
  "cmd.rename.help":
    "Renames the current session to the text given; without text it shows the current name and usage.",
  "cmd.low.syntax": "<text>",
  "cmd.low.help":
    "The text is delivered at low priority: it is taken only after the current answer finishes, behind normal messages.",
  "cmd.model.syntax": "[-a|-g|-r] [model id]",
  "cmd.model.help":
    "Without a model id a picker opens (endpoint first, then model); with a model id it switches directly.\n-a: writes to the agent definition and applies to sessions created from that agent afterwards.\n-g: writes the global default model used as the fallback for agents without a model.\n-r: switches every session on the host whose model equals this session's; sessions that are running are left alone.",
  "cmd.think.syntax": "[-a] [level]",
  "cmd.think.help":
    "Without a level a picker opens; Follow the model default clears the level on this session or on the agent definition.\nBy default the level is written to this session; -a writes it to the agent definition for sessions created afterwards.\nThe available levels come from the current model's reasoning_levels.",
  "cmd.agent.syntax": "[agent id]",
  "cmd.agent.help":
    "Without an id a picker opens; this changes the default agent definition and applies only to sessions created afterwards.",
  "cmd.mcp.syntax": "[user|workspace]",
  "cmd.mcp.help":
    "user or workspace picks the scope to open (the older global / project spellings are still accepted); without an argument the wizard opens and asks for the scope.",
  "cmd.lang.syntax": "[zh|en]",
  "cmd.lang.help": "zh or en; without an argument it toggles between Chinese and English.",
  "cmd.handoff.syntax": "[self|summary]",
  "cmd.handoff.help":
    "self: continue writing the handoff document in this session; summary: write it in a separate call.\nWithout a mode a picker opens first. Only the document is produced; the context is not switched.",
  "cmd.migrate.syntax": "[self|summary]",
  "cmd.migrate.help":
    "Same modes as /handoff. After the document is written the session switches to a new context and the old context is kept as an archived session.",
  "cmd.error.syntax": "[index]",
  "cmd.error.help":
    "Without an index the latest failure is shown; with an index you can read the other failures that are kept. Details include the step, the original text, the class and the original error.",
  "cmd.help.syntax": "[command]",
  "cmd.help.help":
    "Without arguments every command is listed; with a command name (e.g. /help model) the usage, description and attributes of that command are shown.",
  "cmd.kill.syntax": "[session name or ID]",
  "cmd.kill.help":
    "Without arguments the agent of the current session is killed; a session name or ID prefix targets another session. It asks for confirmation first, and messages still in the inbox are dropped.",
  "cmd.gc.help": "Stops the agents of live leaf child sessions that are idle, unattended and not handing off (the same rule as automatic reclaim, but ignoring the time limit and the child_reclaim_minutes setting); session records, messages and history stay and the sessions can be woken again. Root sessions are not touched.",
  "cmd.deleteHistory.syntax": "[days] [s|m|sm]",
  "cmd.deleteHistory.help":
    "Deletes sessions created more than the given number of days ago, together with their records, messages and assets; this cannot be undone. The number of days defaults to 3.\n"
    + "Without a flag only child sessions are deleted: s child sessions, m main sessions, ms or sm both (separate tokens like s m work too).\n"
    + "Examples: /delete-history 7 deletes child sessions older than seven days; /delete-history 3 m deletes main sessions older than three days; /delete-history 2 sm deletes all sessions older than two days.",
  "cmd.version.line": "cli {cli} · host {host} · sdk {sdk} (host side) · core {core} (host side)",
  "cmd.version.hostUnknown": "unknown",
  "cmd.new.started": "Started a new session",
  "cmd.load.none": "No saved sessions yet",
  "cmd.load.titleReplacing": "Pick a session to open (this one keeps running in the background)",
  "cmd.load.titleAll":
    "Pick a session to open · all workspaces (this one keeps running in the background)",
  "cmd.load.hintAll": "workspace {workspace} · {id}",
  "cmd.load.cancelled": "Open cancelled",
  "cmd.sessions.title": "Sessions (pick one; whatever is running keeps running)",
  "cmd.sessions.onlyOne": "This workspace has only this session — nothing else to switch to",
  "cmd.sessions.cancelled": "Switch cancelled",
  "cmd.sessions.already": "Already on this session",
  "cmd.sessions.idle": "idle",
  "cmd.sessions.queued": "queued (messages waiting, not started yet)",
  "cmd.sessions.working": "working",
  "cmd.sessions.dead": "not running (starts automatically when a message is sent)",
  "cmd.sessions.inboxPending": "{n} pending",
  "cmd.sessions.pinned": "pinned",
  "cmd.sessions.model": "model {id}",
  "cmd.sessions.noModel": "no usable model",
  "cmd.sessions.updated": "updated {time}",
  "cmd.sessions.untitled": "New session {time}",
  "cmd.sessions.archived": "{name} (archived)",
  "cmd.sessions.workspace": "workspace {name}",
  "cmd.sessions.none": "No sessions in this workspace yet",
  "cmd.sessions.noneAll": "No sessions yet",
  "cmd.ws.title": "Switch workspace (new sessions are saved here)",
  "cmd.ws.cancelled": "Workspace switch cancelled",
  "cmd.ws.switched":
    'Switched to workspace "{name}" ({path}) · the current session is unchanged; new sessions will be saved here',
  "cmd.ws.none": "No workspaces yet",
  "cmd.ws.newHintLocal": "Use /ws new to register the current directory as a workspace",
  "cmd.ws.newHintRemote":
    "Use /ws new <path on the host> to create one (~ stands for the home directory on the host; that directory is on the host machine)",
  "cmd.ws.newNeedsPath":
    "A remote host needs a path: /ws new <path> (a leading ~ means the host's home directory; the directory is on the host machine, so it cannot be guessed here)",
  "cmd.ws.unknownArg":
    "Unknown argument: {arg} (usage: /ws, /ws new [path], or /ws delete <workspace name or id>)",
  "cmd.ws.deleteUsage": "Usage: /ws delete <workspace name or id> (/ws lists existing workspaces)",
  "cmd.ws.deleteUnknown":
    'No workspace named "{arg}": use /ws to list existing workspaces; name or ID both work',
  "cmd.ws.deleteTitle":
    'Delete workspace "{name}"? Its {sessions} sessions will be deleted as well (messages and assets cannot be recovered); the contents of {path} are not affected',
  "cmd.ws.deleteConfirm": "Delete this workspace",
  "cmd.ws.deleteCancel": "Cancel",
  "cmd.ws.deleteCancelled": "Nothing deleted: the workspace is still present",
  "cmd.ws.deleteDone":
    'Deleted workspace "{name}" and its {sessions} sessions; the contents of {path} were not affected',
  "cmd.ws.deleteNoSessionLeft": "No other sessions remain",
  "cmd.handoff.empty": "Nothing to hand off in this session",
  "cmd.migrate.empty": "Nothing to migrate in this session",
  "cmd.back.empty": "No messages to retract",
  "cmd.back.title": "Pick the message to retract (everything after it is deleted)",
  "cmd.back.cancelled": "Revert cancelled",
  "cmd.back.done":
    "Reverted: {n} messages deleted; the reverted message has been placed in the input",
  "cmd.pin.unknown": "Unknown argument: {value} (use on / off, or no argument to toggle)",
  "cmd.pin.done": 'Pinned "{name}"',
  "cmd.pin.undone": 'Unpinned "{name}"',
  "cmd.shutdown.title":
    "Shut down the host? Other clients on this machine (including the desktop app) will also be disconnected",
  "cmd.shutdown.confirm": "Shut down, disconnecting other clients",
  "cmd.shutdown.cancel": "Cancel",
  "cmd.shutdown.cancelled": "Host shutdown cancelled",
  "cmd.kill.title":
    'Terminate "{name}"? {pending} message(s) in the inbox will be discarded and the request in progress will be interrupted.',
  "cmd.kill.confirm": "Kill this session's agent",
  "cmd.kill.cancel": "Cancel",
  "cmd.kill.cancelled": "Not terminated: the session and its agent are both retained",
  "cmd.kill.done": 'Terminated "{name}"',
  "cmd.kill.alreadyDead": '"{name}" is not running',
  "cmd.kill.unknown":
    'No session named "{arg}": /sessions lists the sessions in this workspace; a name or an ID prefix both work',
  "cmd.kill.ambiguous": '"{arg}" matches {n} sessions; provide a longer ID prefix: {ids}',
  "cmd.delete.title":
    'Delete "{name}"? This session contains {messages} messages and references {assets} assets; deletion cannot be undone, and its notices will also be deleted.',
  "cmd.delete.confirm": "Delete this session",
  "cmd.delete.cancel": "Cancel",
  "cmd.delete.cancelled": "Nothing deleted: the session is still present",
  "cmd.delete.done": "Deleted this session: {messages} messages and {assets} assets were deleted",
  "cmd.delete.switched": 'Switched to "{name}"',
  "cmd.delete.noOtherSession": "No other session in this workspace",
  "cmd.deleteHistory.title":
    "Delete {count} sessions older than {days} days? Records, messages and assets are deleted with them, and this cannot be undone.",
  "cmd.deleteHistory.confirm": "Delete these {count} sessions",
  "cmd.deleteHistory.cancel": "Cancel",
  "cmd.deleteHistory.cancelled": "Nothing deleted: the sessions are still present",
  "cmd.deleteHistory.nothing": "No sessions older than {days} days match the selection",
  "cmd.deleteHistory.done": "Deleted {sessions} sessions: {messages} messages and {assets} assets were deleted with them",
  "cmd.deleteHistory.skipped": "{count} of them could not be deleted",
  "cmd.deleteHistory.noOther": "No other session is left on the host",
  "cmd.autoHandoff.title": "Automatic handoff switch of this session",
  "cmd.autoHandoff.off": "Off",
  "cmd.autoHandoff.offHint": "Above the handoff line, attach a form asking how to hand off",
  "cmd.autoHandoff.on": "On",
  "cmd.autoHandoff.onHint": "Above the handoff line, start a self handoff directly",
  "cmd.autoHandoff.smart": "Smart",
  "cmd.autoHandoff.smartHint": "Start a self handoff directly when unattended; ask when someone is attending",
  "cmd.autoHandoff.done": "Automatic handoff set to: {mode}",
  "cmd.autoHandoff.cancelled": "Automatic handoff switch left unchanged",
  "cmd.autoHandoff.unknown": "Unknown value: {value} (use off / on / smart)",
  "cmd.gc.done": "Reclaimed {count} idle child sessions",
  "cmd.gc.none": "No idle child sessions to reclaim",
  "cmd.gc.usage": "Usage: /gc (no arguments)",
  "cmd.deleteHistory.badArg": "Unknown argument \"{arg}\": /delete-history takes a number of days and s (child sessions) / m (main sessions) / ms (both)",
  "cmd.shutdown.done":
    "The host has been shut down and all local connections were closed · returned to the connect screen; you can start it again or connect to another host",
  "cmd.shutdown.notRunning":
    "No host is running on this machine: the discovery file has no live host process, so there is nothing to shut down",
  "cmd.shutdown.failed": "Could not stop the local host process: {error}",
  "cmd.shutdown.remoteOffline":
    "Not connected to that remote host ({error}): a remote host can only be shut down by itself once you are connected",
  "cmd.model.unknown": "Unknown model: {id} (available: {options})",
  "cmd.model.already": 'The "{scope}" model is already {id}',
  "cmd.model.done": 'Switched the "{scope}" model to {name} ({id})',
  "cmd.model.keyMissing": "{endpoint} has no API key yet — set it before switching",
  "cmd.model.keyCancelled": "Did not switch to {model}: {endpoint} has no API key",
  "cmd.agent.unknown": "Unknown agent: {id} (available: {options})",
  "cmd.agent.unavailableReason": 'Agent "{name}" is unavailable: {reason}',
  "cmd.agent.alreadyOn": "{summary} (this session already uses this agent)",
  "cmd.mcp.unknownScope":
    "Unknown scope: {scope} (use user / workspace; the older global / project are still accepted; or omit the argument)",
  "cmd.lang.unknown": "Unknown language: {lang} (use zh / en, or no argument)",
  "cmd.think.notAdjustable": "Model {id} has no usable reasoning levels, so it cannot be adjusted",
  "cmd.think.unknown": "Unknown effort: {level} (available: {options} / default)",
  "cmd.think.titleSession": "Reasoning effort · this session (current: {level})",
  "cmd.think.titleAgent":
    "Reasoning effort · this agent definition (affects sessions created later; current: {level})",
  "cmd.handoff.unknownMode": "Unknown handoff mode: {who} (use self / summary)",
  "cmd.handoff.modeTitle": "Choose a handoff method",
  "cmd.handoff.modeSelf": "Self handoff: continue writing the handoff document in this session",
  "cmd.handoff.modeSummary": "Separate handoff: write the handoff document in a separate call",
  "cmd.handoff.cancelled": "Handoff cancelled",
  "cmd.handoff.started":
    "Document generation started · the document path will be provided when finished · this session is unaffected",
  "cmd.migrate.started":
    "Handoff started · this session will switch to a new context when finished · the original session will be saved as a new session",
  "cmd.unknown": "Unknown command: {cmd} (type /help to see them all)",
  "cmd.needsSession":
    "No session is open, so /{name} is unavailable: use /new to start one or /load to open one",

  "chat.configReadFailed": "Could not read the config: {error}",
  "chat.modelNoEndpoint": "Model {id} has no usable endpoint",
  "chat.configUpdated": "Config updated: {line}",
  "chat.configUpdatedMulti": "Config updated:\n{lines}",
  "chat.sessionReloadFailed": "Could not apply the new settings: {error}",
  "chat.bootFailed": "✖ Cannot start the session: {error}",
  "chat.sessionRemoved": "This session has been deleted",
  "chat.noSession": "No session is open: use /new to start one or /load to open one",
  "welcome.tagline": "AI collaboration in your terminal",
  "msg.imageAssetHeader":
    "[image {n}] The asset is stored on the host and is not expanded in the terminal (Ctrl+O to open)",
  "msg.imageSize": "Size: {width} × {height}",
  "msg.imageSizeUnknown": "Size: unknown",
  "msg.imageName": "File name: {name}",
  "msg.imageSizeUnknownValue": "unknown size",
  "msg.file": "[File: {name}]",
  "msg.inlineFile": "inline file",
  "msg.userHeader": "You",
  "msg.aiHeader": "AI",
  "msg.pendingReply": "Replying…",
  "msg.briefThought": "Thought for {seconds}s",
  "msg.briefTools": "Called {tools} tools",

  "effort.followDefault": "follow the model default",
  "effort.quoted": '"{label}"',
  "effort.summary":
    'Reasoning effort set to {label} · written to agent definition "{id}" (model {model})',
  "effort.summarySession":
    "Reasoning effort set to {label} · written to this session (model {model})",
  "modelSwitch.resetHint": " · reasoning effort reset to the model default",
  "modelSwitch.summary":
    'Model switched: {name} ({id}) · written to agent definition "{agent}"{hint}',
  "agentSwitch.err.agentMissing": 'Agent "{id}" does not exist',
  "agentSwitch.summary": "Primary agent switched: {name} ({id}) · model {model} ({model_id})",

  "stdio.noInput":
    'ai: no input: put the instruction after -p (ai -p "review this log"), or pipe it in (cat file | ai -p "review this log")',
  "stdio.noAnswer":
    "ai: the host returned no assistant message, so there is no body to print for this round",
  "stdio.abortedAnswer": "ai: this answer was aborted, so there is no body to print",
  "stdio.noAgent":
    "ai: the host configuration has no default agent (config.default_agent): set one first, since this mode takes its model and permissions from that agent",
  "stdio.cancelled": "ai: this run was cancelled",
  "stdio.savedSession": "Saved session: {id}",
  "stdio.runFailed": "ai: this run failed: {error}",
  "app.goodbye": "\nSession closed.\n",
  "app.noAgents": "No agent definitions available; create one in the configuration center first",
  "app.noDefaultAgent": "No default agent is selected; use /agent to choose one first",
  "app.bootFailed": "✖ Cannot start the session: {error}",
  "app.unexpected": "✖ An unexpected error occurred: {error}",
  "app.modelSwitchFailed": "✖ This session could not switch to the chosen model: {error}",

  "connect.remoteTokenRequired":
    'The remote host "{url}" requires an access token: set AI_ZEN_SERVER_TOKEN or enter it on the connect screen (the token in the local data root, {tokenFile}, does not apply to this host)',
  "host.discovery.fileMissing": "Host discovery file not found: {hostFile}",
  "host.discovery.dead": "The process named by the host discovery file is gone: {pid} ({hostFile})",
  "host.token.unreadable":
    "Cannot read the local token: {tokenFile} (no token has been written under this data root yet)",
  "cmd.upgrade.remoteHost":
    "This connection is to a remote host reached by address: packages cannot be installed on that machine, so the upgrade cannot be performed",

  "connect.title": "Connect to a host",
  "connect.firstRunHint": "Select which host to connect to (local or remote)",
  "connect.offline": "Do not connect, go straight to the interface",
  "connect.offlineHint":
    "The interface and the commands that manage the local host (/upgrade, /shutdown) keep working",
  "connect.local": "Local",
  "connect.localHint": "Start the host on this machine (downloads it first if necessary)",
  "connect.remote": "Remote",
  "connect.remoteHint": "Enter an address and a token",
  "connect.retry": "Retry",
  "connect.exit": "Exit",
  "connect.exitHint": "Do not connect for now",
  "connect.keys": "↑↓ select · Enter confirm · Esc exit",
  "connect.connecting": "Connecting…",
  "connect.addressTitle": "Host address",
  "connect.addressHelp":
    "e.g. wss://example.com/ai-zen, 10.0.0.5:8790 (no scheme is treated as ws://)",
  "connect.tokenTitle": "Access token",
  "connect.tokenHelp":
    "Leave empty to use the local host's token (loopback addresses only; generated when the host starts)",
  "connect.continue": "Continue",
  "connect.back": "Back",
  "connect.connect": "Connect",
  "connect.rememberTitle": "Remember this token?",
  "connect.rememberHelp":
    "Remember writes it to cli/connection.json on this machine; Do not remember asks for it again next time. The token is the only credential for this host, so whether it is stored on disk is your choice",
  "connect.rememberYes": "Remember",
  "connect.rememberYesHint": "No need to enter it next time",
  "connect.rememberNo": "Do not remember",
  "connect.rememberNoHint": "Use it once; enter it again next time",

  "ws.folderMissing": " (directory no longer exists)",
  "ws.title": "Select a workspace",
  "ws.hint":
    "The host is on another machine: the workspaces below and any path you enter are on that machine",
  "ws.newLabel": "New workspace…",
  "ws.loading": "Reading workspaces…",
  "ws.pathTitle": "Workspace directory (path on the host)",
  "ws.pathHelp":
    "e.g. /srv/repos/api, or ~/repos (the home directory on the host). This path is on the host machine, not on this machine",
  "ws.pathEmpty": "Enter a path on the host",
  "ws.pathSubmit": "Use this directory",
  "ws.back": "Back to the list",
  "ws.keys": "↑↓ select · Enter confirm · Esc exit",

  "download.title": "Preparing the local host",
  "download.stage.resolving": "Looking up the version to download…",
  "download.stage.downloading": "Downloading the host…",
  "download.stage.installing": "Downloading and installing the host (slow the first time)…",
  "download.stage.starting": "Starting the host…",
  "download.stage.migrating": "Migrating host data (upgrading the database schema)…",
  "download.cancelled": "Cancelled; the local host was not started",
  "download.keysRunning": "Esc / Ctrl+C cancels and returns to the connect screen",
  "download.keysFailed": "R to retry · Esc returns to the connect screen",

  "cli.help.title": "ai — AI-Zen CLI v{version}",
  "cli.help.usage":
    '\nUsage:\n  ai                              Start the interactive UI (TUI; stdin/stdout must be a TTY)\n  ai <prompt>                     Ask in pure stdio mode; the result goes to stdout\n  cat file | ai "summarize it"   Pipe content in; the argument is the instruction\n  ai hook install                 Install the shell fallback hook (route unknown commands to the AI)\n  ai hook uninstall               Uninstall the shell fallback hook',
  "cli.help.options":
    "\nOptions:\n  --save                          Save this session to the archive (disabled by default)\n  --tui [prompt…]                 Force the interactive UI; the prompt is sent automatically as the first message (used by the shell hook)\n  --new                           Start a new session instead of resuming the previous one\n  --server <url>                  Connect to the specified host (e.g. wss://example.com/ai-zen; AI_ZEN_SERVER_URL works too)\n  -h, --help                      Show this help\n  -v, --version                   Show the version\n  --server-status                 Print the resident host status as JSON (exit code 1 when not running)\n  -p, --print <prompt>            Specify the instruction explicitly (same as ai <prompt>; use the full form in scripts)",
  "cli.help.notes":
    "\nNotes:\n  stdio mode is non-interactive: the result is written to stdout and logs to stderr; exit code 0 on success.\n  A remote token is passed in AI_ZEN_SERVER_TOKEN, never on the command line (argv appears in ps output and shell history).",

  "cli.hookUsage": "Usage: ai hook install|uninstall",
  "cli.hookUnknownAction": "Unknown subcommand: {action}",
  "cli.tuiRequiresTty":
    "ai: --tui requires an interactive terminal (stdin and stdout must be TTYs)",
  "hook.unsupportedShell": "✖ Unsupported shell (bash / zsh only)",
  "hook.alreadyInstalled": "ai hook is already installed; nothing to do",
  "hook.installed": "ai hook installed into {file}",
  "hook.updated": "ai hook updated to the latest version ({file})",
  "hook.restartHint": "    Restart the terminal or run source {file} to apply",
  "hook.forwardHint": "    Unknown commands will then be forwarded to the AI",
  "hook.notInstalledNoFile": "ai hook is not installed (file not found)",
  "hook.notInstalled": "ai hook is not installed",
  "hook.uninstalled": "ai hook removed from {file}",

  "env.badServerUrl":
    "Invalid host address: {endpoint} (must start with ws://, wss://, http:// or https://)",

  "server.addressRequired":
    "--server needs an address (for example: --server wss://example.com/ai-zen)",

  "connect.localTokenMissing":
    'Cannot connect to the host: the data root "{dataRoot}" has no local token ({tokenFile}). A host writes that file when it starts; if the file is missing, no host has ever been started on this machine',

  "cmd.sessionGone": 'Session "{id}" no longer exists (it was deleted)',
  "session.subscribeClosed":
    'Cannot subscribe to session "{id}": the host closed the stream before the subscription completed',
  "session.goneNoWorkspace":
    'Session "{id}" no longer exists (it was deleted): cannot read its workspace',
  "session.disconnected":
    "The connection to the host is gone; it will not receive any further updates",
  "host.notConnected": "Not connected to a host",
  "host.offline":
    "Not connected to a host: the interface keeps working, /upgrade upgrades and /shutdown stops the local host",
  "host.offlineState": "Not connected",
  "host.reconnect.localOnly":
    "Only a local host can reconnect automatically: a remote address must be reconnected manually",
  "host.reconnect.failed": "Cannot reconnect to the host: {error}",
  "host.handshakeFailed":
    "The host did not answer the handshake ({error}): modules and version are unknown, everything else works as usual",
  "host.reconnected": "Reconnected to the host and restored this session",
  "sessions.noCurrent": "There is no current session: enter a session before creating a new one",
  "sessions.noWorkspaceOnSession":
    'Session "{id}" has no workspace (that field is empty), so a new session cannot be created',
  "sessions.noWorkspaceChosen":
    "No workspace has been entered yet: choose one with /ws first (the directory on a remote host cannot be inferred locally)",
  "settings.fieldMissing":
    'The settings returned by the host have no field "{key}": the field may be unregistered, or this version does not support it',
  "settings.badViewMode": 'The "view_mode" setting is neither detailed nor brief (it is {value})',
};
