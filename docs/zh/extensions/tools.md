# 工具

工具是 Agent 可以调用的操作。除内置工具外，您可以在项目目录或数据根中放入脚本文件，为 Agent 增加用户工具。本页先列出内置工具与宿主提供的会话类工具，再说明用户工具的写法。

## 内置工具

内置工具的名称不带前缀，是否可用取决于助手定义的 `permissions.tools`，涉及图片或后台任务的工具还要求宿主具备对应的能力：

| 工具 | 作用 |
|---|---|
| `cwd` | 返回该会话的工作目录 |
| `read` | 读取文件，或按行列范围读取其中一段；未指定范围且文件超过 300 KiB 时直接拒绝并说明大小 |
| `inspect_file` | 只返回文件结构：行数、字符数、行尾格式等，流式扫描，无大小上限 |
| `write` | 写入文件，缺失的父目录自动创建 |
| `edit` | 精确替换一处；`is_replace_all` 为真时替换全部 |
| `batch_edit` | 一次调用执行多处替换；未匹配的替换返回原因，其余仍然生效 |
| `exec` | 在会话的工作目录执行命令；`timeout` 必填，单位毫秒且不超过 10000 |
| `spawn` | 启动命令后立即返回进程号，不返回退出码与输出 |
| `view_image` | 把本地图片作为素材发送给模型；不支持远程地址与 `file://` 链接，需先下载 |
| `generate_image` | 按描述生成图片并作为素材返回，不返回网址或路径 |

## 宿主提供的其他工具

以下工具由宿主按会话提供，同样受 `permissions.tools` 控制：

| 类别 | 工具 | 说明 |
|---|---|---|
| 后台任务 | `async_exec`、`async_cancel` | 启动超出 `exec` 时限的命令；结束后结果自动推回本会话 |
| 技能 | `load_skill` | 读取指定技能的正文（见[扩展：技能](skills.md)） |
| MCP | `load_mcp`、`call_mcp_tool`、`read_mcp_resource`、`get_mcp_task_result`、`cancel_mcp_task` | 连接并使用 MCP 服务器（见[扩展：MCP 服务器](mcp.md)） |
| 会话协作 | `create_session`、`post_message`、`read_session_status`、`wake_session`、`update_session` | 创建子会话、投递消息、查询状态等（见[会话与协作](../sessions.md)） |
| 定时任务 | `schedule_create`、`schedule_list`、`schedule_update`、`schedule_delete` | 定时发送消息或新建会话（见[扩展：定时任务](schedules.md)） |
| 会话检索 | `find_session_content`、`read_session_content` | 搜索并读回旧会话消息（见[会话与协作](../sessions.md)） |

一次性调用不提供后台任务、会话协作、定时任务与会话检索工具。

## 用户工具

把 `.js` 或 `.mjs` 文件放入 `<项目>/.agents/tools/` 或 `<数据根>/v2/tools/`，每个文件提供一个工具。同一文件名以更近的目录为准；宿主按文件名顺序读取 `.js` 与 `.mjs` 文件，其他扩展名不读取。

```js
// <项目>/.agents/tools/greet.mjs
export default {
  function: {
    name: "greet",
    description: "返回问候语",
    parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
  exec: async (args) => `你好，${args.name}！`,
};
```

宿主按下表所示依次识别导出形式（默认导出优先，其次看模块本身）：

| 形式 | 内容 |
|---|---|
| 工具对象 | 含非空字符串 `name`、字符串 `description`、对象类型的 `parameters` 与函数 `call` |
| `{ function, exec }` | `function` 含非空 `name` 与对象类型的 `parameters`，`exec` 作为工具回调 |
| `{ function, callback }` | 同上，`callback` 作为工具回调 |

加载规则：

- 源码中不含 `export` 的文件不会被执行，直接跳过。
- 导入有 5 秒超时；`console.log`、`console.info`、`console.debug` 的输出重定向到 stderr；`process.exit` 与 `process.abort` 被拦截并按加载失败处理。
- 加载失败、导出形式无法识别或工具名已被先前文件占用时，宿主记录一条日志并跳过该文件，其他文件照常加载。
- 用户工具没有所需的域，进入模型的能力清单后同样受 `permissions.tools` 控制。

## 生效

新增或修改工具文件后，宿主在每次请求前自动重新扫描（默认设置 `autoRefreshTools` 为 `inner-loop-start`），或执行 `/reload` 立即生效。详见[扩展](index.md)。
