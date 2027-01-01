# AI-Zen CLI 文档

`@ai-zen/cli` 是 AI-Zen 的终端客户端：连接本机或远端的宿主，在终端里与 Agent 对话，管理会话与配置，也可以把整台宿主当作脚本与管道的入口。客户端本身不调用模型，也不保存会话数据：会话、历史记录、模型配置、技能、工具与插件均存放在宿主一侧。

本套文档面向使用者，按「入门、日常使用、会话与协作、扩展、配置、脚本、排障」的顺序组织，您可以从下表中的任一入口开始。

## 按需求导航

| 您想做什么 | 请阅读 |
|---|---|
| 安装、第一次启动并完成第一次对话 | [快速开始](getting-started.md) |
| 连接另一台机器上的宿主 | [快速开始：连接远端宿主](getting-started.md) |
| 记住快捷键与界面行为 | [界面](interface.md) |
| 查阅全部命令及其参数、作用域与属性 | [命令](commands.md) |
| 同时处理多个会话、把工作交给子会话、压缩长上下文 | [会话与协作](sessions.md) |
| 让 Agent 按需读取工作说明（技能、交接模板） | [扩展：技能](extensions/skills.md) |
| 添加脚本工具，或查看 Agent 有哪些内置工具 | [扩展：工具](extensions/tools.md) |
| 接入外部 MCP 服务器 | [扩展：MCP 服务器](extensions/mcp.md) |
| 用插件改写宿主行为、增加设置项与能力来源 | [扩展：用户插件](extensions/plugins.md) |
| 让 Agent 定时执行任务或提醒 | [扩展：定时任务](extensions/schedules.md) |
| 添加端点与模型、调整思考强度、修改助手定义与阈值 | [配置](configuration/index.md) |
| 在脚本与管道中调用，或让 shell 把输错的命令交给 AI | [管道与钩子](pipeline.md) |
| 处理连接、命令与扩展不生效等问题 | [故障排查](troubleshooting.md) |

## 文档结构

| 分组 | 页面 |
|---|---|
| 入门 | [快速开始](getting-started.md) · [界面](interface.md) · [命令](commands.md) |
| 会话 | [会话与协作](sessions.md) |
| 扩展 | [概览](extensions/index.md) · [技能](extensions/skills.md) · [工具](extensions/tools.md) · [MCP 服务器](extensions/mcp.md) · [用户插件](extensions/plugins.md) · [定时任务](extensions/schedules.md) |
| 配置 | [概览](configuration/index.md) · [模型与思考强度](configuration/models.md) · [助手定义与阈值](configuration/agents.md) · [设置与记忆](configuration/settings.md) |
| 脚本 | [管道与钩子](pipeline.md) |
| 排障 | [故障排查](troubleshooting.md) |

宿主的部署、令牌与中继等运维内容属于 `@ai-zen/agents-host` 的文档；在终端客户端中使用宿主能力的操作均在本套文档中说明。
