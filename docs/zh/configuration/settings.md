# 设置与记忆

本页说明偏好设置的两层文件、常用设置项，以及跨会话记忆。

## 设置文件

设置分为两层，均为 JSONC 格式（可写注释）：

| 层 | 文件 | 说明 |
|---|---|---|
| 项目层 | `<工作区>/.ai-zen/settings.json` | 只对该工作区生效，优先于用户层 |
| 用户层 | `<数据根>/v2/settings.json` | 对该宿主上的全部工作区生效 |

读取按 **项目层 > 用户层 > 出厂默认** 取值。设置通过配置中心的「设置」分组修改（由宿主写入用户层），也可以直接编辑项目层的文件；项目层在每次读取该工作区设置时重新读取，用户层在宿主启动时读取，直接编辑用户层文件后需重启宿主才生效。文件中无法识别的键会告警并忽略；某层文件无法读取时该层按无配置处理。

## 常用设置项

| 键 | 取值 | 出厂值 | 作用 |
|---|---|---|---|
| `language` | `en`、`zh` | `en` | 宿主输出（通知、报错、提示）使用的语言 |
| `auto_title` | 布尔 | `true` | 新会话首次回复后是否自动生成名称 |
| `max_tool_output` | 数字 | `32768` | 单次工具调用输出提供给模型的最大字符数 |
| `default_agent` | 助手定义 id | `default` | 未指定助手时使用的定义（`/agent` 修改的就是该项） |
| `default_model` | 模型 id 或空 | 空 | 会话与助手定义均未指定模型时使用的模型 |
| `default_image_model` | 图片模型 id | `cogview-4` | 未指定图片模型时使用的图片模型 |
| `naming_model` | 模型 id 或空 | 空 | 自动命名与 `/title` 使用的模型；为空时用会话自身的模型 |
| `view_mode` | `detailed`、`brief` | `detailed` | 终端回复的显示级别（`/brief` 切换） |
| `bell_on_idle` | 布尔 | `true` | 一轮结束或需要作答时，若已经十秒没有按键就在终端响铃 |
| `child_reclaim_minutes` | 数字，0 起 | `10` | 非主会话的叶子子会话空闲多少分钟后只停掉 Agent（记录与历史保留）；`0` 表示不回收 |
| `attend_silences_reply` | 布尔 | `true` | 有人查看子会话时，是否屏蔽该子会话向父会话的自动回话 |
| `autoRefreshTools` | `inner-loop-start`、`outer-loop-start`、`off` | `inner-loop-start` | 新增技能、工具或 MCP 服务器后模型何时可见 |
| `keep_awake` | 布尔 | `true` | 有启用的定时任务时阻止系统进入空闲睡眠（屏幕可照常关闭） |
| `aborted_strategy` | `keep`、`drop` | `keep` | 被中断的回合是保留进下一轮请求，还是整块丢弃 |
| `default_migration_model` | 模型 id | `deepseek-flash` | 迁移使用的模型 |

`default_agent`、`default_model`、`default_image_model`、`naming_model` 与 `default_migration_model` 属于引用：写入的 id 必须存在于模型目录或助手定义中，否则写入时会被拒绝。

## 记忆

记忆文件位于 `<数据根>/v2/memory/memory.md`，以 Markdown 编写；超过 4096 个字符时只使用前 4096 个字符并说明截断。

- 记忆仅在**创建主会话**时与**主会话交接**时读取一次，作为一条隐藏消息注入上下文；由其他会话创建的子会话不读取记忆。
- 修改记忆后，新建会话或对主会话执行 `/handoff` 才会读到新内容；当前已打开的会话继续使用原记忆。
- 可以让 Agent 在会话中修改记忆文件，也可以自行编辑该文件。
