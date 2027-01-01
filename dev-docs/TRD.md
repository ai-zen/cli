# TRD

技术结构说明：分层、模块在哪儿、连接与会话怎么接、TUI 怎么画。面向刚接手这一仓的人；产品行为见 [`PRD.md`](PRD.md)，动手的事见 [`DEVELOPING.md`](DEVELOPING.md)。

## 一、分层

```
@ai-zen/agents-core  ←  @ai-zen/agents-sdk  ←  本仓（@ai-zen/cli）
                              ↘ @ai-zen/agents-host（运行期经 require.resolve 找到入口，交给 ensureHost 拉起）
```

- **core**：只用类型与常量（`AgentNS`、`REASONING_LEVELS`、`ZERO_USAGE`、`Message`）。
- **sdk**：路径与数据根（`pathsFor` / `resolveDataRoot`）、连接与宿主发现（`connectHost` / `ensureHost` / `localHostOf` / `localToken` / `readHostFile` / `readVersionPin` / `writeVersionPin` / `isProcessAlive`）、行与记录的 DTO（`EndpointRow` / `TextModelRow` / `SettingRowWithLayer` / `SessionUpdate*` / `SessionView`…）、`factoryDocuments()` / `familyNames()` / `dimensionSchema`、`assetIdsOf`。错误与设置语义都从 SDK 来，CLI 不自带。
- **host**：只在 devDependencies 里（`link:../agents/packages/host`）；`stdio.ts` 的 `hostEntry()` 用 `createRequire(...).resolve("@ai-zen/agents-host")` 拿到入口交给 `ensureHost`，SDK 按 `AGENTS_HOST_RANGE`（构建期定死的 `^host版本`）用 npx 拉起。
- 依赖方向单向；入口的静态 import 图里不得出现 `ink` / `react`（`npm run check:imports` 守住，TUI 走动态 import）。

## 二、src 布局

非测试源文件 140 个、约 2.3 万行。按目录：

| 目录 / 模块 | 内容 |
|---|---|
| `index.ts` | 可执行入口：`main(argv, deps)`；EPIPE 时不再带栈退出 |
| `app.ts` | `CliApp`：解析 invocation → 分派六类出口；`CliAppDeps` 全可注入（io、runStdio、runTui、readStatus、hook、locale、stdin；测试 seam 保留，改为 hook 输出 / 退出走注入的 `writeOut` / `writeErr` / `exit`） |
| `mode.ts` | `resolveInvocation`（`parseFlags` + `classifyInvocation`）/ `decideMode`：参数面解析与两档判定 |
| `env.ts` | `CliEnv`（数据根、`--server`、令牌）与模块级 `applyCliEnv` / `cliEnv()`（`workspace.ts` / `local-host-control.ts` 等改为可选 `env` 参数、缺省仍 `cliEnv()`；保留的全局读取只在 `commands/host.ts`、`i18n/preferences.ts`、`tui/key-debug.ts`） |
| `stdio.ts` | `runStdio`：stdin 合并、连接、`runOnce` 或 `--save` 建会话、取消 race、EPIPE |
| `session.ts` | `ChatSession`：一段宿主会话的客户端活物（下述） |
| `server-client/` | `connection.ts`（`openHost`：`baseConnectOptions` 汇总选项透传、`HandlesInput` 命名接口、判死、握手、本地宿主丢失监听；`goneAfterMs` 仅测试 seam）、`mirror.ts`（`SessionMirror` / `SessionListMirror`）、`index.ts`（出口） |
| `commands/` | `registry.ts`（33 条命令元数据与解析）、`context.ts`（`ChatCommandHost` 由 `CommandSessionHost` / `CommandUiHost` / `CommandFlowHost` / `CommandHostFacts` 分组接口组合；`CommandContext` / `CommandHandler` 与 `rowOf` / `confirmCommand` / `moveAfterGone` 等公共骨架）、`session.ts` / `model.ts` / `host.ts` / `ui.ts`（按域拆开的 33 个命令实现与各域 `xxxCommands` 表）、`handlers.ts`（骨架：汇总 `HANDLERS` 与 `runCommand`，re-export `moveAfterGone` / `ChatCommandHost` / `CommandExitValue` 以及 `CommandSessionHost` / `CommandUiHost` / `CommandFlowHost` / `CommandHostFacts` 兼容既有导入与测试按组注入）、`types.ts`、`index.ts`（对外出口：`runCommand` / `moveAfterGone`） |
| `tui/` | `index.tsx`（`runTui` 主循环：连接闸 → boot → Chat，挂载 / 卸载 / 信号安全）、`boot.ts`、`connection-gate.ts`、`boot-credential.tsx`（onboarding 闸）、`frame.tsx`（`WizardFrame` / `ListScreenFrame` / `Header` / `textRows`）、`list.tsx`（`ListStep` 与 `SettingChoiceGroup` / `SettingChoiceLists` 类型；`screens/settings.tsx` 与向导共用）、`prompt.tsx`（`PromptScreen` / `promptLayout`）、`line-edit.ts`（单行编辑器 `useLineEdit` / `handleLineEditKey`，`DetailStep` 与 `PromptScreen` 共用）、`layout-constants.ts`（列宽计算函数 `blockTextWidth` / `contentColumns` / `screenWidth` / `innerColumns`、聊天输入块列宽、默认终端 80×24、面板 / 状态栏 / 提示行 / 插件详情嵌边与侧栏宽度）；主题与 ↑ 历史共用事实已移到根级 `theme.ts` / `chat-history.ts`，TUI 从根部导入。其余终端与输入基建：`components.tsx`（共享基础组件与 `padDisplay`）、`highlight.ts`（lowlight 代码高亮）、`mouse.ts`（滚轮 SGR 解析）、`paste.ts`（跨块括号粘贴组装）、`terminal-background.ts`（OSC 11 背景探测）、`cursor-quiet.ts`（滤 ink 光标序列）、`fatal-notices.ts`（致命通知收场）、`input-editing.ts`（`useInputEditing` 草稿编辑器）、`mention.ts`（@ 补全）、`bell.ts`（闲置响铃）、`key-debug.ts`、`status-segments.ts`、`text.ts` |
| `tui/screens/` | `chat.tsx`（主屏薄入口：`useChatController` 取 controller → 向导分支 → 渲染 `ChatView`）、`chat/`（`types` / `support` / `use-chat-session` / `use-chat-input` / `use-chat-keymap` / `use-chat-controller` / `chat-view`；`ChatView` 子组件为 `TranscriptArea` / `ComposerArea` / `InputArea` / `MenuArea` / `OverlayArea`）、connect / host-download / host-diagnose / workspace-pick / settings / plugins、overlays + use-overlays、form-fields、messages-view + lines + render、input + input-row + use-input-editing、layout、frame-buffer、notice + notice-bar、welcome、common-keys、use-chat-viewport、use-wizard-host、use-screen-frame（`useScreenFrame` / `useAlive`）、`index.ts`（生产 barrel：仅 `Chat` / `RENDER_OPTIONS` / `MessageViewMode`，测试直接按模块路径导入） |
| `tui/config-wizard/` | `wizard.tsx`（`STEP_RENDERERS` 表分发）+ `engine.ts` + `fields.ts`（组装层）+ `fields-kit.ts` + `fields-{endpoint,model,mcp,agent}.ts` + 十个 step 渲染器、`detail.tsx` / `prompt-editor.tsx` / `kv-editor.tsx` / `menu.tsx` / `factory.ts` / `mcp-helpers.ts` / `types.ts`、`index.ts`（生产出口：`ConfigWizard` 与向导公共类型；`PromptScreen` / `promptLayout` 从 `tui/prompt.tsx` 导入，`ListStep` 与 `SettingChoice*` 类型从 `tui/list.tsx` 导入；`detail` / `kv-editor` / `menu` / `prompt-editor` 统一用 `ListScreenFrame` 作屏幕壳；`screens/settings.tsx` 不再反向依赖本目录） |
| `i18n/` | `index.ts`（`t`、词典合并、语言探测）、`preferences.ts`（preferences.json、主题、与宿主同步语言）、`zh.ts` / `en.ts` / `zh-wizard.ts` / `en-wizard.ts` |
| 其余根模块 | `settings.ts`（`readConfig`：模型目录 + 设置 → `AppConfig`）、`config.ts`（DTO 与 `Preferences`）、`config-editor.ts`（凭据、掩码、唯一 id、参数与 kv 解析、权限）、`agents-store.ts` / `agent-switch.ts`、`failure.ts` / `failure-ledger.ts`、`host-status.ts`（状态 JSON 与等宿主回来）、`connect-plan.ts` / `server-address.ts`、`workspace.ts`（上次工作区 / 会话记忆，函数接受可选 `env`）、`local-memory.ts`、`local-host-control.ts`（本机宿主发现 / 停进程 / 升级，接受可选 `env`）、`npm.ts`、`version.ts` / `version-compare.ts`、`session-phase.ts` / `session-rate.ts` / `session-status.ts` / `status-blocks.ts`、`reasoning-effort.ts`、`sessions-registry.ts`（构造可选 `env` 透传记忆）、`system-editor.ts`、`clipboard.ts`、`text.ts`、`theme.ts`（不可变冻结快照深 / 浅色调色板、语法高亮与主题偏好应用、会话状态色；`applyThemePreference` 重生成快照并递增 revision，`themeSignature()` 保持缓存失效语义，`resetTheme()` 是测试隔离入口）、`chat-history.ts`（`isOwnUserMessage` / `userDrafts`）、`mcp-command.ts`、`hook.ts`（`HookDeps` 注入 env / 文件 IO / log / error / exit，`installHook` / `uninstallHook` 行为与标记不变）、`host-stage.ts`、`pending-notices.ts`、`plugins.ts`、`types/` |

## 三、连接与会话

- **`openHost(options)`**（`server-client/connection.ts`）：本机模式走 `ensureHost(paths, { entry, range })`（`range` 取常量 `AGENTS_HOST_RANGE`，不是调用方选项）——发现文件与锁都在 SDK；`spawned.unref()`，进程句柄不替宿主撑事件循环；令牌从发现文件读，读不到报错。远端模式 `normalizeAddress` + 令牌（回环可读本地令牌文件）。`onStage` / `goneAfterMs` 由 `baseConnectOptions` 汇总后透传给 `connectHostHandles`；`goneAfterMs` 是测试 seam（生产不传，默认 15 秒判死）；`handlesOf` 的入参是命名接口 `HandlesInput`。
- **判死**：`watchGone` 订阅 tRPC 连接状态，`connecting` 持续超过 15 秒 → `gone` 并关掉 socket；转回 `pending` 就复活。判死不是永久状态。
- **握手**：`host.initialize` → `HostHandles.modules` / `version` / `launcher`（握手回执还带回 `procedures`，由 `handshakeOf` 解析，不进 `HostHandles`）；失败只留 `handshakeError`，不挡连接。
- **本地宿主丢失**：`watchLocalHostFile` 每 2 秒轮询发现文件——url 或 pid 变了报 `changed`，pid 不活了报 `gone`；只报一次，交上层 `reconnectLocalHost`（0 / 0.5 / 1 / 2 / 4 秒五次 `openHost`）。远端模式不提供。
- **`ChatSession.open`** 次序固定：`session.open` 整读当底 → `session.update` 订阅 → 补读 `form.list` 与 `notice.list`（两份不在 `session.open` 里）。订阅被拒（`hostCode === "session-missing"`）→ `session.wake` 后重开重订，这是打开未唤醒会话的常态。
- **流丢失**：订阅出错或收场 → 重订循环（250ms / 500ms / 1s / 2s / 4s / 5s），每轮先 `session.open` 重读再挂流；宿主判死 → 镜像落 `lost`。tRPC 自己重连成功（connecting → pending）时补读一份整快照接上断线窗口。
- **发送**：`send` 先把图片逐个 `asset.upload`（单文件失败收进 warnings，连接级错误上抛），再把 `asset` 段拼进 content 走 `session.push`；`waitForReply` 用「发送前消息 id 基线 + 500ms 轮询」判定回复落地。变更类调用（改名、pin、换模型、闸、取消……）把返回的 `SessionView` 折进镜像。`attend` 上报在场。
- **`SessionMirror`**：`open` 之前到的帧先缓冲、`applyOpen` 后按到达次序补放；`dispatch` 的分派表覆盖全部 `SessionUpdate` 变体（default 分支 `never`，漏变体编译期红）；流增量按 `message_id` 攒 text / reasoning 两栏；`_message_removed` 删片段；流一收就清状态与 alive。`SessionListMirror` 对应 `session.watch`（快照 / 变更 / 移除）。
- **`SessionRegistry`**：客户端同时看着的多段会话（entries + current + opening 去重）；`enter` 接快照 sink、切换时倒在场标记；`newSegment` 在当前工作区建新会话；`drop` / `disposeAll`。续接：`last-session.json` 按 workspace_id 记 session_id（构造可带 `env`，透传给 `workspace.ts` 的记忆函数），续接目标沿 `lineage` 回溯到主会话。

## 四、TUI 渲染

- **ink 固定参数**（`RENDER_OPTIONS`）：`exitOnCtrlC: false`、非备用屏、增量渲染、kitty keyboard 关闭；stdout 包一层 `quietCursor` 滤掉 ink 的显示光标序列，真光标由 ink 的 `useCursor` 定位（输入行的光标格、IME 锚点）。
- **帧节流**：流片进 `FrameBuffer`（60ms 一批）；跨步变化（新消息、忙闲、闸、交接、排队与表单条数）当场 flush；动画钟 80ms、速率采样 250ms。
- **消息 → 行**：`messages-view.ts` 把 `AgentNS.Message` 折成 `RLine`（key、kind、text、spans、struck）。detailed 画思考 / 工具调用 / 正文三段；brief 收口后只画「思考秒数 · 工具数」一行（`ReasoningClock` 记思考时长），进行中回显最后一拍。`aborted_strategy`（keep / drop）决定被中断回合的显示与是否划线；进不了上下文的行加删除线。行内 spans 由 lowlight 高亮（`highlight.ts`：围栏分段、512 条缓存），折行按字素逐格拆再并回 spans（`lines.ts`）。`WeakMap` 以结构化 `MessageLineSignature`（`signatureOf` / `sameSignature`，含列宽、流增量、模式、选项与 theme signature）命中整条消息的行缓存，字段或主题变化即失效。
- **布局**：会话区按可见行数取窗口（`clampViewTop` / `computeChatLayout`）；输入区字素级折行（`layoutInput`）、8 行窗口、光标格内嵌在行文本里（行尾满时独占一行）；状态栏按格组装 segments 再按宽打包折行（`status-segments.ts`）。宽度一律 `string-width` + 字素缓存（`text.ts`）。列宽扣减与横向嵌边统一走 `layout-constants.ts`（`contentColumns` / `innerColumns` / `screenWidth` / `blockTextWidth`、侧栏宽度、聊天输入块列宽、面板 / 状态栏 / 提示行 / 插件详情嵌边、默认终端尺寸），不在各处另写魔法数。
- **共享骨架与常量**：列表屏用 `ListStep`（`src/tui/list.tsx`）/ `ListScreenFrame`（`src/tui/frame.tsx`）（`SettingsList` 已并入扩展后的 `ListStep`，`settings.tsx` / `plugins.tsx` 复用同一骨架；`detail` / `kv-editor` / `menu` / `prompt-editor` 也用 `ListScreenFrame`）；列表键位提示走 `listHints`，等宽补齐走 `components.tsx` 的 `padDisplay`；通知栏正文统一由 `noticeLines` 产出（`noticeBarContent` 已并入）。
- **测试注入面**：屏幕组件不接受 `terminalSize` / `onResult` 注入——尺寸走 ink 的 `useWindowSize`（`useScreenFrame` 在缺省时兜底 80×24 并带上 `alive` / teardown），结果走 `useApp().exit`；测试用 `waitUntilExit()` 接结果（按单元册约定不用 `vi.mock`）。
- **终端回话**：OSC 11 背景查询的应答会被终端当输入塞回来——`TerminalReplyFilter` 装在 `stdin.read` 上，把应答滤出、其余照常转发；主题探测（80ms 超时）与输入都走它。鼠标滚轮解析 SGR 序列；括号粘贴由 `PasteAssembler` 跨块组装。
- **覆盖层**：`useChatOverlays` 是一个栈（picker / form / detail），命令的 `pick`、宿主的表单、`/help` 与 `/error` 的详情都走它；栈顶存在时主按键表（`useChatKeymap`）让位。
- **主题**：根级 `theme.ts` 一份不可变冻结快照（`theme` / `syntax` 为 live binding，换主题整体替换而不是原地改）；`applyThemePreference` 重生成快照并递增 revision，surface / surfaceRaised 由背景色的亮度坡道推出；`themeSignature()` 进消息行缓存签名，换主题经 `refreshTheme` 全量重画；测试用 `resetTheme()` 隔离。
- **显示档位**：`useViewMode` 以 `viewModeRef` 为唯一值来源（`view_mode` 从 ref 读取，状态计数触发重绘），`/brief` 切换后写回宿主设置，退出值带当前档位。

## 五、输入模型

`useInputEditing` 管草稿：撤销栈（100 步）、kill ring（5 段）、暂存（Ctrl+S）、历史（本会话用户消息，带附件恢复）、按词与跨行移动；进 draft 的文本一律把 CR 归一成 LF。按键主表在 `screens/chat/use-chat-keymap.ts` 的 `useChatKeymap`：先分派特殊键（粘贴 → 滚动键 → Ctrl/Shift+Enter 换行 → Ctrl+C / Ctrl+D / Ctrl+X / Ctrl+G / Ctrl+O → Undo），再按 Ctrl 字符表分派（r / l / u / k / w / y / s / v / a / e / j / p / n），之后是 Super+V、Ctrl/Super+Backspace/Delete、Enter（菜单选中项补全后提交）/ Tab / 方向 / Home / End / Esc（中断 / 关补全 / 清图 / 清输入）/ Backspace / Delete 与可打印字符；钩子化的判定在 `common-keys.ts`（滚轮 / 翻页 / 清通知 / 清全部通知 / 开图 / Ctrl+D 双击退出，窗口 800ms）。按键调试：`AIZ_DEBUG_KEYS=1` 时逐键追加到 `<数据根>/v2/logs/cli/keys.log`。

## 六、命令与配置中心

- **registry**：`CommandMeta`（name、aliases、四个文案键、group、`blocksInput`、`needsIdle`、`sessionless`）；公开入口是 `matchCommandHints(keyword, modules)` 与 `getCommandHelp(modules)`，按宿主握手的服务名过滤可见命令（`mcp`、`handoff` 两张有模块依赖）；内部 `getCommandHints` 不再导出；`runCommand` 从注册表元数据读 `sessionless`（会话不在也能用）与 `needsIdle`（忙闲读 `state`，不读 status）再调 `HANDLERS` 表，命令实现里不再单独维护 SESSIONLESS 名单。
- **命令实现**（`commands/{context,session,model,host,ui}.ts`）：33 个处理器按域分在 `session.ts` / `model.ts` / `host.ts` / `ui.ts`，各文件用自己的 `xxxCommands` 表（`satisfies Partial<Record<CommandName, CommandHandler>>`）登记；`handlers.ts` 只汇总成 `HANDLERS` 并做 `runCommand` 分发。命令实现只依赖 `ChatCommandHost`（由 `CommandSessionHost` / `CommandUiHost` / `CommandFlowHost` / `CommandHostFacts` 四组组合：会话与 client、通知 / pick / 向导 / 界面能力、退出流转、宿主事实与测试注入；宿主本地/远端只看 `hostMode`，没有单独的 `localHost` 字段），测试按组构造注入；命令层不再静态依赖 `src/tui/`（主题与历史共用事实在根级 `theme.ts` / `chat-history.ts`）。退出值 `CommandExitValue` 交回 Chat 循环（`load` 换会话 / `restart` 就地重开 / `backToConnect` 回连接屏 / `reconnectHost` 交上层重连）。`cmdModel` / `cmdThink` / `cmdUpgrade` 各自把选择与落地拆成内部子步骤。
- **升级目标**：`cmdUpgrade` 与诊断屏的 `upgradeLocalHost` 共用 `local-host-control.resolveHostUpdate`（查 dist-tags → 取最新 → 与当前版本比较，返回 failed / newest / available）；两边保留各自「版本未知」文案与停本机 / 等远端回连行为。
- **配置中心**：`WizardStep` 27 种 kind 构成步骤树；`useWizardEngine` 持 config / settings / plugins / servers / agents 快照与一整套 writer（端点与模型的 create / update / delete / reset、agents 的 create / update / delete、`settings.set`、`mcp.servers.update` / `delete`、`userPlugins.setEnabled`、onboarding 的存 Key）；写失败就地报错，成功记进汇总。`normalize` 把指向已删条目的步骤折回上级列表。出厂目录（`factoryDocuments().models`）里的端点与模型只读。关闭时把 summary 交回 `useWizardHost` → 通知栏回显 + `reloadSession`（或无会话时 `restart`）。
- **凭据**：`config-editor.ts` 的 `resolveCredential` 按模型找端点判 Key 在不在；`ensureKey` 打开 Key 编辑步骤并在写完后复查。

## 七、客户端数据与 i18n

- **CLI 自己的文件**（都在 `<数据根>/v2/cli/` 下）：`preferences.json`（语言、主题）、`connection.json`（连接方式与可选令牌）、`last-workspace.json`（按宿主键记 workspace_id）、`last-session.json`（按 workspace_id 记 session_id）。读写走 `local-memory.ts`：坏文件按无记录继续且不覆写原文件。
- **i18n**：原生语言是英语；dotted 键（`session.notVisible`、`cmd.upgrade.remoteHost`…），`t(key, params)` 做 `{name}` 插值，缺 key 时先回落 `en` 词典（两本都缺才返回 key 本身）。`SUPPORTED_LOCALES` 为 `["en", "zh"]`、`DEFAULT_LOCALE` 为 `en`；词典四份（en / zh 主词典 + en / zh 向导词典）在 `i18n/` 合并，中英词条一一对应且占位符一致。与 SDK 的「英文源串当键 + 中文译文表」是两套机制，不强合：CLI 是自家界面，键名要稳。`dict-guard.test.ts` 守「键在中英词典里」「占位符一致」与「词典没有死键」，扫描生产源码里的 `t()` 调用时排除四本词典文件本身；`i18n-guard.test.ts` 守生产源码没有裸中文——硬编码中文清零后基线文件已删，白名单只剩 `hook.ts` 写进用户 shell rc 的两个标记（`# === ai hook (开始) ===` / `# === ai hook (结束) ===`，卸载按字面匹配，不可翻译）。
- **错误文本**：`failure.ts` 只产出结构化事实与掩码后的一句话；具体文案在词典里。

## 八、构建

- **rolldown**（不是 tsc）：单入口 `src/index.ts` → `dist/index.js` + `chunks/`，sourcemap。打包是为了摇树——SDK 的 barrel 挂着 openai 等大依赖；`treeshake.moduleSideEffects: false` 不开摇不动。external：`ink`、`react`（含 jsx-runtime）、`highlight.js`、`lowlight`、`string-width`。
- **构建期 define 注入四个常量**：`__CLI_VERSION__`、`__SDK_VERSION__`、`__CORE_VERSION__`、`__AGENTS_HOST_RANGE__`；`version.ts` 在运行期读不到包文件时兜底。宿主 range 必须是 semver range（npx 只认这个），`link:` 开发依赖取宿主包自己的版本加 `^`。
- **check-imports**：判据落在 dist 的 import 图上（源码 grep 会在实现挪走时假绿）：forbid `@ai-zen/agents-client`、`openai`、`@modelcontextprotocol`、`dayjs`、`ink`、`react`、`./tui/`——运行期依赖不进产物，TUI 只能动态 import。

## 九、测试

- **vitest 单进程不隔离**：`fileParallelism: false`、`isolate: false`、`pool: "forks"`、60 秒超时。共享模块图意味着用例改过的模块级状态（语言、`AI_ZEN_DIR`、`cliEnv()`、主题）必须自己还原——主题统一在 `beforeEach(resetTheme)` 复位；不用 `vi.mock`。
- **规模**：单元册 79 个测试文件（含 `agent-switch` / `app` 等根级用例），e2e 单独一册（`src/__tests__/e2e.test.ts`），共 80 个。用例条数本册未跑不记。
- **test-support/**：`temp-dir.ts`（临时数据根 + `applyCliEnv`）、`entities.ts`（直接写 SQLite 的端点 / 模型种子）、`settings.ts`、`clock.ts`、`ansi.ts`、`ink.ts`、`fake-client.ts` / `fake-connection.ts` / `host-error.ts`（假的宿主连接与错误）、`plugins.ts`。
- **e2e**（`src/__tests__/e2e.test.ts`，单独 `vitest.e2e.config.ts`）：跑真 `dist/index.js`，起真宿主（`@ai-zen/agents-host` 的 `serve`）与 `@ai-zen/fake-llm` 假端点，断言退出码、stdout 的纯净性与 stderr 的中文提示；覆盖 help / version / 符号链接启动 / `-p` / `--save` / 空输入 / `--server-status` / hook 用法 / `--tui` 无 TTY。
- **scripts/**：`dev.mjs`（编 agents host → 编 CLI → 起 / 复用本机宿主 → 跑 dist 的开发循环，可 `r` 重启宿主）、`check-imports.mjs`、`check-publish.mjs`（必须 pnpm 发布；检查依赖字段里的 `link:` / `file:` / 相对路径不外泄）、`scan-secrets.mjs`（pre-commit 密钥扫描，配置在 `.secret-scan.json`）。

## 十、命名与约定

- 字段名一律 snake_case（DTO 来自 SDK 的记录类型）；本地与函数名 camelCase。设置键与宿主同名（`view_mode`、`default_model`…）。
- 退出码三档（0 / 1 / 2）加管道的 130；`t()` 的键 `cmd.<名>.<格>`。
- cli 只做表现层：解析规则、设置默认与 DTO 类型从 sdk / core 引入，不在本仓重写第二份。
