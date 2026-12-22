# AI-Zen CLI

[![npm version](https://img.shields.io/npm/v/@ai-zen/cli)](https://www.npmjs.com/package/@ai-zen/cli)
[![unpacked size](https://img.shields.io/npm/unpacked-size/@ai-zen/cli)](https://www.npmjs.com/package/@ai-zen/cli)
[![license](https://img.shields.io/npm/l/@ai-zen/cli)](https://github.com/ai-zen/cli/blob/main/LICENSE)

AI-Zen 宿主的终端客户端。一个可执行文件，两种用法：交互界面，与面向脚本的一次性调用。客户端只负责连接、渲染与发送命令；会话、历史与模型配置都在宿主那一侧。

[English](README.md) | 中文

## 安装

需要 Node.js 24 及以上，以及一台可达的宿主 —— 已经在跑，或者一台都没有，此时客户端会在本机启动一台。

```bash
npm i -g @ai-zen/cli
ai
```

```console
$ ai --version
2.0.0-alpha.14
```

`ai`、`aiz`、`zen` 三个名字等价。不装全局也可以运行，这个命令不会在机器上留下常驻安装：

```bash
npx -y @ai-zen/cli@alpha
```

启动后先到连接屏。选「本机」会确认本机上的宿主正在运行（尚未安装时先下载），然后连接它；选「远程」则填写地址与令牌。地址可以写成 `wss://example.com/ai-zen` 或 `10.0.0.5:8790`，不写协议前缀时按 `ws://` 处理。令牌留空表示使用本机宿主的令牌，宿主启动时把它写进 `<数据根>/v2/run/token`。

显式指定连接目标可以跳过连接屏，脚本也可以用环境变量交同样的两件事：

```bash
ai --server ws://192.168.1.10:8790
AI_ZEN_SERVER_URL=wss://example.com/ai-zen AI_ZEN_SERVER_TOKEN=<令牌> ai "把这段日志总结一下"
```

远端令牌走 `AI_ZEN_SERVER_TOKEN` 而不写在命令行上，因为命令行参数会出现在 `ps` 输出与 shell 历史里。`ai --server-status` 以 JSON 打印运行中宿主的状态，不启动宿主、不进入界面，宿主未运行时退 1。宿主在后台运行：`agents-host serve` 只负责确保它在运行，必要时将其启动后退出；实际提供服务的进程由内部子命令 `app` 启动，日志写入 `<数据根>/v2/logs/app.log`。

## 两种模式

同一个进程只走其中一条：

| 调用方式 | 模式 |
|---|---|
| 带位置参数，或 stdin / stdout 不是 TTY | 纯 stdio：一次性调用，stdout 只有助手最终的文本，日志与进度走 stderr |
| 无参数且 stdin / stdout 都是 TTY，或 `--tui` | 交互界面 |

```bash
ai "这个仓库用了哪些构建脚本"     # 一次性，不写入数据库
ai --save "看完 src 后总结一下"    # 一次性，但保存为真实会话
ai --new                          # 进入界面，新建会话，不续接该目录上一次的会话
```

退出码分三档：`0` 成功；`1` 启动之后的失败；`2` 命令本身用法错误，例如 `--tui` 但终端不是 TTY、地址格式错误、没有输入。脚本可以依赖这一区分。

## 界面

从下往上：状态栏、输入区、排队区、阶段行、命令与文件候选菜单、附加的图片、通知栏，其余为会话转录。在输入区打字，按 `Enter` 发送；`/` 打开命令菜单，`@` 补全文件路径，`PgUp` / `PgDn` 回看历史。

| 键 | 作用 |
|---|---|
| `Enter` / `Ctrl+J` | 发送 / 换行 |
| `/` · `@` | 命令菜单 · 文件补全 |
| `PgUp` `PgDn` | 回看历史 |
| `Ctrl+C` | 生成中中断；有草稿时清空输入；空输入时退出 |
| `Ctrl+D` 两次 | 退出程序，宿主继续运行 |
| `Ctrl+X` / `Ctrl+G` | 清本会话通知 / 清全部通知 |

Agent 运行期间仍可输入，但只有中止与回看会生效：已发送的内容进入排队区，等当前这批回答结束后被取用。不提供 `Alt` 快捷键，因为它在终端、shell、tmux 与输入法之间行为不一致；应用级操作只使用 `Ctrl`。各部位与全部键位见[界面](docs/zh/interface.md)。

## 命令

输入 `/` 打开候选，`/help` 列出全部。常用的：

| 命令 | 作用 |
|---|---|
| `/new` · `/load` · `/sessions` | 新建 · 打开 · 列出并切换会话 |
| `/low <正文>` · `/brief` | 以低优先级发送正文（当前回答结束后才会被取用）· 在简洁与详细两种显示模式间切换 |
| `/ws` | 工作区：列出、切换、新建、删除 |
| `/model` · `/think` | 切换模型（会话 / 助手定义 / 全局）· 切换思考强度 |
| `/back` | 撤回上一条消息并重新编辑发送 |
| `/free` · `/clear` | 清空排队区 · 清屏 |
| `/handoff` · `/migrate` | 生成交接文档 · 生成并切换记忆（旧记忆归档） |
| `/config` | 配置中心：端点、模型、助手定义 |
| `/reload` | 重新加载工具、技能与 MCP 服务器 |
| `/upgrade` | 升级宿主到发布标签里的最高版本 |
| `/kill` · `/delete` · `/shutdown` · `/exit` | 终止 agent（保留历史）· 删除会话 · 关闭宿主 · 退出程序 |

有一类命令在 Agent 运行期间会被拒绝：`/model`、`/think`、`/back`、`/handoff`、`/migrate`。这些命令会修改该会话正在使用的设置，中途更改会导致工具调用格式不一致。全部命令、三档作用域与两条命令属性见[命令](docs/zh/commands.md)。

## 配置

配置都保存在宿主侧，客户端只存自己的界面偏好。`<数据根>/v2/settings.json` 存放各项偏好，包括全局 `defaultModel`（工作区层位于 `<工作区>/.ai-zen/settings.json`）；端点、文本模型与图片模型保存在宿主的数据库中，通过 `models.*` 这组过程管理；助手定义位于 `<数据根>/v2/agents/*.json`；`<数据根>/v2/cli/preferences.json` 只保存界面语言。`<数据根>` 由 `AI_ZEN_DIR` 指定，缺省为 `~/.ai-zen`。

模型按三级解析：会话覆盖 > 助手定义 > 全局回退（`settings.json` 的 `defaultModel`）。三级均未取到时将报错并指出哪份定义没有绑定模型，不会静默选用出厂模型。

`/think` 的档位来自当前模型记录里的 `reasoningLevels`：列出哪些档位即可选择哪些；强制思考的模型没有关闭档位。

## shell 钩子

将输入错误的命令转发给模型：

```bash
ai hook install      # 向 ~/.zshrc 或 ~/.bashrc 写入 command_not_found_* 钩子
ai hook uninstall
```

钩子执行 `ai --tui --new -- "$@"`：进入界面、新建会话，并将原命令作为首条消息发送。仅支持 `zsh` 与 `bash`。

## 它不做什么

- 它不是宿主。客户端不做本地推理，也不存会话：连不上宿主就没有可做的事。在本机起一台用 `npx -y @ai-zen/agents-host@alpha serve`，或者连到别处运行的一台。
- 它不管端点密钥。端点及其 `apiKey` 属于宿主的配置，不属于客户端；配置中心也是通过宿主去改。要让密钥不落在客户端机器上，就把 CLI 指向一台远端宿主。
- 它不签发凭据。它用 `<数据根>/v2/run/token` 里的本机令牌，或者你给它的令牌；签发在宿主那一侧，是 `agents-host token create`，见[宿主 README](https://github.com/ai-zen/agents/blob/main/packages/host/README.md)。
- 它不为别的 shell 服务。命令不存在钩子只装到 `zsh` 与 `bash`；别的 shell 自己写一个等价的 `ai --tui --new --`。

## 构建这一仓

只给改 CLI 本身的人看；上面那些命令才是使用者执行的。

```bash
pnpm install
pnpm build       # rolldown → dist/index.js
pnpm test        # 先 tsc --noEmit -p tsconfig.test.json，再 vitest
pnpm test:e2e    # 需要真实端口与运行中的宿主
pnpm dev         # 编译本工作区的宿主与 CLI，对着本机宿主跑 CLI
```

`pnpm dev` 用数据根上已经在跑的宿主，没有就起一台，并在 CLI 退出后让它继续运行。`--` 之后的参数交给 CLI（`pnpm dev -- --resume`）。本工作区通过 `link:` 引用 `../agents/packages` 里的 `@ai-zen/*`，所以那一仓要检出在旁边并先构建。

## 文档

- [快速开始](docs/zh/getting-started.md) —— 安装、连接屏、两种模式、退出码
- [界面](docs/zh/interface.md) —— 各部位、全部键位、浮层
- [命令](docs/zh/commands.md) —— 全部命令、作用域与属性
- [配置](docs/zh/configuration.md) —— 配置中心、模型三级、思考强度、阈值
- [管道与钩子](docs/zh/pipeline.md) —— 一次性调用的输出契约、shell 钩子
- [故障排查](docs/zh/troubleshooting.md) —— 连不上、命令被拒、按键诊断、日志、升级
- [Issues](https://github.com/ai-zen/cli/issues) —— 缺陷与功能请求

## 许可

MIT，见 [`LICENSE`](LICENSE)。
