# AI-Zen CLI

[![npm version](https://img.shields.io/npm/v/@ai-zen/cli)](https://www.npmjs.com/package/@ai-zen/cli)
[![unpacked size](https://img.shields.io/npm/unpacked-size/@ai-zen/cli)](https://www.npmjs.com/package/@ai-zen/cli)
[![license](https://img.shields.io/npm/l/@ai-zen/cli)](https://github.com/ai-zen/cli/blob/main/LICENSE)

[English](README.md) | 中文

## 概述

`@ai-zen/cli` 是 AI-Zen 宿主的终端客户端。同一可执行文件提供两种用法：面向终端使用者的交互界面，以及面向脚本与管道的纯 stdio 模式。客户端负责连接宿主、渲染界面与发送命令；会话、历史记录、模型配置与端点密钥均保存在宿主一侧，客户端本身不调用模型，也不保存会话数据。

运行需要 Node.js 24 或更高版本，以及一台可达的宿主。宿主可以已在本机运行，也可以由客户端在本机启动（尚未安装时先下载）。

## 安装

```bash
npm i -g @ai-zen/cli@alpha
ai
```

```console
$ ai --version
2.0.0-alpha.29
```

`ai`、`aiz` 与 `zen` 是同一入口的三个命令名。如不进行全局安装，也可直接运行：

```bash
npx -y @ai-zen/cli@alpha
```

启动后首先进入连接界面。选择「本机」时，客户端会确保本机有一台正在运行的宿主（尚未安装时先下载），并连接该宿主；选择「远程」时，需要填写宿主地址与访问令牌。地址可填写为 `wss://example.com/ai-zen` 或 `10.0.0.5:8790`，未指定协议前缀时按 `ws://` 处理。令牌留空表示使用本机宿主的令牌，该令牌在宿主启动时自动生成，保存位置为 `<数据根>/v2/run/token`。

如已明确连接目标，可跳过连接界面；脚本也可通过环境变量提供同样的连接信息：

```bash
ai --server ws://192.168.1.10:8790
AI_ZEN_SERVER_URL=wss://example.com/ai-zen AI_ZEN_SERVER_TOKEN=<令牌> ai "总结日志内容"
```

远端令牌通过 `AI_ZEN_SERVER_TOKEN` 传入，而非写在命令行中：命令行参数会出现在 `ps` 输出与 shell 历史记录中。`ai --server-status` 以 JSON 格式打印运行中宿主的状态，不启动宿主，也不进入界面；宿主未运行时退出码为 `1`。宿主以后台进程方式运行：`agents-host serve` 仅确保宿主正在运行（必要时启动宿主），随后退出；实际提供服务的进程由内部子命令 `app` 启动，日志写入 `<数据根>/v2/logs/app.log`。

## 两种模式

同一进程只会采用以下两种模式之一：

| 调用方式 | 模式 |
|---|---|
| 带位置参数，或 stdin / stdout 不是 TTY | 纯 stdio：一次性调用，stdout 仅包含助手最终的文本，日志与进度输出到 stderr |
| 无参数且 stdin / stdout 均为 TTY，或指定 `--tui` | 交互界面 |

```bash
ai "该仓库使用了哪些构建脚本"       # 一次性调用，不写入数据库
ai --save "阅读 src 后写一份总结"     # 一次性调用，并保存为正式会话
ai --new                             # 进入交互界面并新建会话，不续接该目录上一次的会话
```

退出码在常规调用下分为三档：`0` 表示成功；`1` 表示启动之后的运行期失败；`2` 表示调用方式错误，例如指定 `--tui` 但终端不是 TTY、地址格式错误或没有输入。管道调用在按下 `Ctrl+C` 时还可返回 `130`，下游提前关闭管道时返回 `0`，详见[管道与钩子](docs/zh/pipeline.md)。

## 界面

界面自下而上包含状态栏、输入区、排队区、阶段行、命令与文件候选菜单、附加图片条与通知栏，其余区域为会话转录。在输入区输入内容后按 `Enter` 发送；输入 `/` 打开命令菜单，输入 `@` 补全文件路径，按 `PgUp` / `PgDn` 回看历史记录。

| 按键 | 作用 |
|---|---|
| `Enter` / `Ctrl+J` | 发送 / 换行 |
| `/` · `@` | 打开命令菜单 · 补全文件路径 |
| `PgUp` `PgDn` | 回看历史记录 |
| `Ctrl+C` | 生成过程中中断本次请求；有草稿时清空输入；输入为空时退出 |
| `Ctrl+D` 两次 | 退出程序，宿主继续运行 |
| `Ctrl+X` / `Ctrl+G` | 清除本会话通知 / 清除全部通知 |

Agent 运行期间仍可继续输入并发送消息：已发送的内容不会丢失，而是进入排队区，在当前回答结束后被取用。需要会话空闲的命令在运行期间会被拒绝。界面不提供 `Alt` 快捷键，因为该组合在不同终端、shell、tmux 与输入法下行为不一致；应用级操作仅使用 `Ctrl`。各区域的说明与全部快捷键见[界面](docs/zh/interface.md)。

## 命令

输入 `/` 打开命令候选，输入 `/help` 列出全部命令。常用命令如下：

| 命令 | 作用 |
|---|---|
| `/new` · `/load` · `/sessions` | 新建、打开、列出并切换会话 |
| `/low <正文>` · `/brief` | 以低优先级发送正文（当前回答结束后才会被取用）· 在简洁与详细两种显示模式之间切换 |
| `/model` · `/think` | 切换模型（本会话 / `a` 助手定义 / `g` 全局 / `r` 同模型会话）· 切换思考强度 |
| `/revert` | 撤回自己发送的消息并重新编辑发送 |
| `/free` · `/clear` | 清空收件箱 · 清屏 |
| `/handoff` · `/auto-handoff` | 生成交接文档并切换到新上下文（原会话另存为存档会话）· 设置自动交接开关 |
| `/config` | 打开配置中心：端点、模型、图片模型、MCP 服务器、助手定义、设置与插件 |
| `/reload` | 重新加载工具、技能与 MCP 服务器 |
| `/upgrade` | 将宿主升级到发布标签中的最高版本 |
| `/version` · `/error` | 显示宿主侧版本信息 · 显示最近一次失败的步骤、原始信息与分类 |
| `/gc` · `/delete-history` · `/kill` · `/delete` | 回收空闲子会话 · 清理过期历史会话 · 终止 Agent（保留历史记录）· 删除该会话 |
| `/shutdown` · `/exit` | 关闭宿主 · 退出程序 |

`/model`、`/think`、`/revert` 与 `/handoff` 在 Agent 运行期间会被拒绝：上述命令会修改该会话正在使用的设置，中途更改会导致工具调用格式不一致。全部命令、`/model` 的各个作用域与两类命令属性见[命令](docs/zh/commands.md)。多会话并行、把工作交给子会话与交接见[会话与协作](docs/zh/sessions.md)；技能、用户工具、MCP 服务器、用户插件与定时任务见[扩展](docs/zh/extensions/index.md)。

## 配置

配置保存在宿主侧，客户端仅保存自身的界面偏好。`<数据根>/v2/settings.json` 存放各项偏好，包括全局 `default_model`（项目层位于 `<项目>/.ai-zen/settings.json`，优先于用户层）；端点、文本模型与图片模型保存在 `<数据根>/v2/models.json`（JSONC，权限 `0600`）；助手定义位于 `<数据根>/v2/agents/*.json`；技能、用户工具与用户插件分别位于 `<数据根>/v2/skills/`、`<数据根>/v2/tools/` 与 `<数据根>/v2/plugins/`（项目层可覆盖）；记忆位于 `<数据根>/v2/memory/memory.md`；`<数据根>/v2/cli/preferences.json` 仅保存界面语言与主题。`<数据根>` 由 `AI_ZEN_DIR` 指定，缺省为 `~/.ai-zen`。以上配置均可在配置中心（`/config`）中修改，详情见[配置](docs/zh/configuration/index.md)与[扩展](docs/zh/extensions/index.md)。

模型按三个层级依次解析：会话覆盖、助手定义、全局回退（`settings.json` 中的 `default_model`）。三个层级均未取到时将报错，并指明哪份定义没有绑定模型，不会静默选用出厂模型。

`/think` 的档位来自当前模型记录中的 `reasoning_levels` 字段：该字段列出哪些档位，即可选择哪些档位；强制思考的模型没有关闭档位。

## shell 钩子

shell 钩子可将无法识别的命令转发给 AI：

```bash
ai hook install      # 向 ~/.zshrc 或 ~/.bashrc 写入 command_not_found_* 钩子
ai hook uninstall    # 删除写入 rc 文件的钩子
```

钩子执行 `ai --tui --new -- "$@"`：进入交互界面、新建会话，并将原命令作为首条消息发送。写入位置取决于 `$SHELL`：包含 `zsh` 时写入 `~/.zshrc` 中的 `command_not_found_handler`，包含 `bash` 时写入 `~/.bashrc` 中的 `command_not_found_handle`。其他 shell 不受支持，命令会给出明确提示。

## 适用范围与限制

- **宿主依赖**：本工具不是宿主。客户端不进行本地推理，也不保存会话数据：没有可达的宿主时，客户端没有可连接的对象。如需在本机运行宿主，可执行 `npx -y @ai-zen/agents-host@alpha serve`，或连接在其他机器上运行的宿主。
- **端点密钥**：本工具不管理端点密钥。端点及其 `api_key` 属于宿主配置，不属于客户端；配置中心同样通过宿主修改上述配置。如需让密钥不落在客户端机器上，请将 CLI 指向远端宿主。
- **凭据签发**：本工具不签发凭据。客户端使用 `<数据根>/v2/run/token` 中的本机令牌，或使用传入的令牌；凭据签发在宿主一侧完成，命令为 `agents-host token create`，详见[宿主 README](https://github.com/ai-zen/agents/blob/main/packages/host/README.md)。
- **shell 支持**：命令不存在钩子仅支持 `zsh` 与 `bash`。其他 shell 需要自行定义等价的 `ai --tui --new --` 调用。

## 构建

本节面向需要修改 CLI 本身的贡献者；最终用户执行上文列出的命令即可。

```bash
pnpm install
pnpm build       # rolldown → dist/index.js
pnpm test        # 先执行 tsc --noEmit -p tsconfig.test.json，再执行 vitest
pnpm test:e2e    # 需要真实端口与运行中的宿主
pnpm dev         # 编译本工作区的宿主与 CLI，并针对本机宿主运行 CLI
```

`pnpm dev` 会使用数据根上已在运行的宿主；如没有，则启动一台，并在 CLI 退出后让其继续运行。`--` 之后的参数会传给 CLI（例如 `pnpm dev -- --resume`）。本工作区通过 `link:` 引用 `../agents/packages` 中的 `@ai-zen/*`，因此需要将 `agents` 仓库检出在相邻目录并先行构建。

## 文档索引

- [快速开始](docs/zh/getting-started.md) —— 安装、连接界面、两种运行模式、首次对话、退出方式与退出码
- [界面](docs/zh/interface.md) —— 全部快捷键、界面行为与覆盖层
- [命令](docs/zh/commands.md) —— 全部命令、作用域与命令属性
- [会话与协作](docs/zh/sessions.md) —— 会话的种类、切换与整理、交给子会话、值守、回收、交接与检索
- [扩展](docs/zh/extensions/index.md) —— 扩展点一览、生效时机与优先级、权限；技能、工具、MCP 服务器、用户插件、定时任务
- [配置](docs/zh/configuration/index.md) —— 配置存放位置、配置中心、模型与思考强度、助手定义与阈值、设置与记忆、语言与主题
- [管道与钩子](docs/zh/pipeline.md) —— 一次性调用的输出约定与退出码、shell 钩子
- [故障排查](docs/zh/troubleshooting.md) —— 无法连接宿主、命令被拒绝、通知提示、能力未生效、按键诊断、日志与升级
- [Issues](https://github.com/ai-zen/cli/issues) —— 缺陷报告与功能请求

## 许可

MIT，见 [`LICENSE`](LICENSE)。
