# Scheduled tasks

Scheduled tasks let the host deliver a message to a session at a chosen time, or start a new session to receive it. Tasks are created and managed by the Agent — for example say "every morning at nine, summarise yesterday's commits and send them to me" in a conversation; the desktop app's settings centre also manages all tasks in one place.

## Creating and managing

Just ask the Agent in the terminal; it uses the following tools (not offered to one-shot calls):

| Tool | Effect |
|---|---|
| `schedule_create` | Create a task: message, target, rule, missed policy and so on |
| `schedule_list` | List the tasks the session created |
| `schedule_update` | Change a task the session created: message, rule, target, enabled state, missed policy |
| `schedule_delete` | Delete a task the session created |

A session can only see, change and delete the tasks it created; another session's tasks are invisible. The desktop app's settings centre can see and manage every task.

## What a task consists of

| Item | Description |
|---|---|
| Target | The current session (default), or a new session at firing time (in the caller's workspace, with the caller's assistant definition) |
| Message | The text delivered at firing time, non-empty; delivered as a high-priority message with the source label "scheduled task" (「定时任务」 in Chinese) |
| Rule | A one-off time, a fixed interval or a cron expression — one of the three |
| Missed policy | `once` (default) or `skip`, deciding whether a missed slot fires late |
| Enabled | When off, the task does not fire; a one-off task disables itself after firing |

The rules:

- **One-off**: an epoch timestamp in milliseconds, which must be later than the creation or edit time.
- **Fixed interval**: a positive number of milliseconds.
- **Cron**: five fields `minute hour day-of-month month day-of-week`, supporting `*`, lists (`1,15`), ranges (`1-5`) and steps (`*/15`, `9-17/2`); weekday `0` and `7` both mean Sunday. When both day-of-month and weekday are restricted, matching either one fires. The timezone is an IANA timezone name; the host's local zone is used when none is given.

An invalid rule, a target session or workspace that no longer exists, or an empty message makes creation and editing fail with the reason stated.

## Missed slots

Scheduling runs inside the host process. When a task is due, the host first records this firing and advances the next firing time into the future, and only then delivers, so a process that exits before delivering does not fire the same slot twice.

| Situation | `once` (default) | `skip` |
|---|---|---|
| Up to 5 minutes late | Fires once late | Skipped and recorded as `skipped` |
| More than 5 minutes late | Skipped | Skipped and recorded as `skipped` |
| The first scan after the system resumes from suspend, or after the host starts | Fires the overdue slot once | Skipped |

A one-off task whose slot is skipped is disabled. When the target session or workspace has been deleted, delivery fails and the reason is recorded; a failed delivery is not retried.

Each task records when it last ran, the result (`ok`, `error` or `skipped`) and the reason.

## Keeping awake

While any scheduled task is enabled, the host keeps the system from idle sleep (the `keep_awake` setting, on by default; the display can still turn off). To leave it entirely to the system power settings, turn `keep_awake` off in the Settings group of the configuration centre.
