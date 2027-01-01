# User plugins

User plugins change the host itself: they add settings, provide capability sources, hook into the Agent loop, add procedures clients can call, add fields to session or assistant records, and register translations. A plugin is a set of files under the data root written in JavaScript; no rebuild or modification of the host is needed.

## Directory layout

Each plugin occupies one directory under `<data root>/v2/plugins/<id>/`, and the directory name is the plugin id:

```text
<data root>/v2/plugins/hello/
├── plugin.json
└── index.mjs
```

`plugin.json`:

```json
{ "entry": "index.mjs", "requires": ["settings"] }
```

| Field | Description |
|---|---|
| `entry` | Required; relative path of the entry module, which must stay inside the plugin directory |
| `requires` | Optional; ids of plugins that must be installed first, factory ids included (`settings`, `trpc`, `sessions`, `handoff` …) |
| `id` | Optional; when written it must equal the directory name |

The entry module is imported directly as ESM without transpiling (compile to `.mjs` first if it has type annotations). Its default export may be an `install(app)` function or an object with `install` and an optional `uninstall`.

## Minimal example

```js
// <data root>/v2/plugins/hello/index.mjs
export default {
  install(app) {
    app.pipeline("unknownTool", async (ctx, next) => {
      if (ctx.tool_call.function?.name === "hello") return "hello is not an available tool; use the available tools.";
      return await next();
    });
  },
  uninstall(app) {},
};
```

After placing the directory, enable the plugin in the Plugins group of the configuration centre (or restart the host). A plugin that fails to install affects only itself, and the failure reason is shown in that group.

## What `install(app)` can register

| Call | Effect |
|---|---|
| `app.someField = service` | Attach a service object to the host app |
| `app.pipeline(stage, async (ctx, next) => …)` | Hook a stage of the Agent loop: returning a string blocks that step with the string as the reason, `await next()` continues. Stages: `init`, `start`, `inboxOutputPaused`, `inboxOutputResumed`, `inboxInputPaused`, `inboxInputResumed`, `abort`, `idle`, `stop`, `kill`, `outerLoopStart`, `outerLoopEnd`, `innerLoopStart`, `innerLoopEnd`, `toolStart`, `unknownTool`, `toolEnd` |
| `app.settings.register({ key, type, values?, range?, choices?, default, label })` | Add a setting, shown in the Settings group of the configuration centre |
| `app.sources.register(source)` | Add a capability source that offers tool, skill or MCP server candidates per directory |
| `app.routes.push({ "name.op": app.trpc.procedure.input(schema).output(schema).query(fn) })` | Add a procedure clients can call (`mutation` and `subscription` also exist); put `trpc` in `requires`. `input` and `output` take any validator with `parse` and `safeParse` |
| `app.on(event, handler)` | Subscribe to host events |
| `app.rows.claim("session" \| "agent", cells)` | Add an extension field to session or assistant rows returned to clients |
| `app.translator.register(…)` | Register translations for the plugin; removed automatically on uninstall |

What a plugin registers through the table above is undone automatically on uninstall; anything else it attached has to be undone in `uninstall(app)`.

## Enabling, disabling and failures

- The Plugins group of the configuration centre lists every plugin's id, origin (built-in / user), enabled state and running state. Built-in plugins cannot be disabled; user plugins toggle with `Enter` and take effect at once: disabling unloads the plugin, enabling reads and installs it from disk again.
- After editing plugin files, disable and enable the plugin once to load the new code; restarting the host also works.
- Plugins load at host start in directory-name order. A missing or invalid manifest, an entry that cannot be loaded, a default export that is not `install`, an `install` that throws or a missing dependency fails only that plugin: everything registered during the failed install is rolled back and the other plugins and the host keep running.
- A plugin directory named like a factory plugin does not override it; that row shows as failed.
- Disabled plugin ids are stored in `<data root>/v2/plugins.json`; when that file is broken no user plugin is installed and the reason appears in the Plugins group.
- A plugin's entry resolves its dependencies from its own directory; `@ai-zen/agents-sdk` is not installed under the data root automatically. Put dependencies beside the plugin or write the entry without external imports.

For the complete plugin interface, capability sources and service types, see the plugin documentation of `@ai-zen/agents-sdk`.
