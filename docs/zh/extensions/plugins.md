# 用户插件

用户插件用于改写宿主自身的行为：增加设置项、提供能力来源、挂接 Agent 循环的阶段、添加客户端可调用的过程、给会话或助手记录增加字段、登记文案。插件是放在数据根中的一组文件，用 JavaScript 编写，无需修改或重新构建宿主。

## 目录结构

每个插件占用 `<数据根>/v2/plugins/<id>/` 中的一个目录，目录名即插件 id：

```text
<数据根>/v2/plugins/hello/
├── plugin.json
└── index.mjs
```

`plugin.json`：

```json
{ "entry": "index.mjs", "requires": ["settings"] }
```

| 字段 | 说明 |
|---|---|
| `entry` | 必填；入口模块的相对路径，必须位于该插件目录内 |
| `requires` | 可选；须先安装的插件 id 列表，可引用内置插件（如 `settings`、`trpc`、`sessions`、`handoff`） |
| `id` | 可选；填写时必须与目录名一致 |

入口模块以 ESM 直接导入，不做转译（如需类型注解，请先编译为 `.mjs`）。默认导出可以是 `install(app)` 函数，或包含 `install` 与可选 `uninstall` 的对象。

## 最小示例

```js
// <数据根>/v2/plugins/hello/index.mjs
export default {
  install(app) {
    app.pipeline("unknownTool", async (ctx, next) => {
      if (ctx.tool_call.function?.name === "hello") return "hello 不是可用工具，请使用已有工具完成任务。";
      return await next();
    });
  },
  uninstall(app) {},
};
```

放入目录后，在配置中心的「插件」分组中启用（或重启宿主）。插件在启动时安装失败只影响该插件本身，失败原因会显示在该分组中。

## `install(app)` 可以登记的内容

| 调用 | 作用 |
|---|---|
| `app.某字段 = 服务` | 在宿主上挂载一个服务对象 |
| `app.pipeline(stage, async (ctx, next) => …)` | 挂接 Agent 循环的某个阶段：返回字符串表示拦截该步骤并以该字符串作为原因，`await next()` 表示继续。可用阶段：`init`、`start`、`inboxOutputPaused`、`inboxOutputResumed`、`inboxInputPaused`、`inboxInputResumed`、`abort`、`idle`、`stop`、`kill`、`outerLoopStart`、`outerLoopEnd`、`innerLoopStart`、`innerLoopEnd`、`toolStart`、`unknownTool`、`toolEnd` |
| `app.settings.register({ key, type, values?, range?, choices?, default, label })` | 增加一个设置项，出现在配置中心的「设置」分组中 |
| `app.sources.register(source)` | 增加一个能力来源，按目录提供工具、技能或 MCP 服务器候选 |
| `app.routes.push({ "名称.操作": app.trpc.procedure.input(校验).output(校验).query(处理) })` | 增加一个客户端可调用的过程（另有 `mutation`、`subscription`）；需在 `requires` 中写 `trpc`。`input` 与 `output` 接受带 `parse` 与 `safeParse` 方法的校验器 |
| `app.on(event, handler)` | 订阅宿主事件 |
| `app.rows.claim("session" \| "agent", cells)` | 为会话记录或助手记录增加一个返回给客户端的扩展字段 |
| `app.translator.register(…)` | 登记插件用到的译文，卸载时自动撤回 |

通过上表登记的内容在卸载时自动撤销；`install` 中直接挂载的其他内容需要在 `uninstall(app)` 中自行撤销。

## 启用、停用与失败

- 在配置中心的「插件」分组中可以查看全部插件的 id、来源（内置 / 用户）、启用状态与运行状态；内置插件不可停用，用户插件按 `Enter` 切换启用状态，切换即时生效：停用会卸载该插件，启用会从磁盘重新读取并安装。
- 修改插件文件后，把该插件停用再启用一次即可加载新代码；也可以在重启宿主后生效。
- 插件在宿主启动时按目录名顺序加载。清单缺失或无效、入口无法加载、默认导出不是 `install`、`install` 抛出错误或依赖缺失时，只有该插件失败，安装过程中已登记的内容全部回滚，其余插件与宿主照常运行。
- 与内置插件同名的插件目录不会覆盖内置插件，该行会显示为安装失败。
- 被停用的插件 id 记录在 `<数据根>/v2/plugins.json`；该文件损坏时不会安装任何用户插件，原因会显示在插件分组中。
- 插件入口按其所在目录解析依赖，数据根下不会自动安装 `@ai-zen/agents-sdk`；需要依赖时请放在插件目录旁，或让入口不引用外部模块。

更完整的插件接口、能力来源与服务类型见 `@ai-zen/agents-sdk` 的插件文档。
