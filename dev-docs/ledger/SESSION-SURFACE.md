# 会话那一面：旧名字 → 今天的落点

这张账是**移植时对着改的那一份**：`reference/cli`（`1b45505`）的 96 个 TUI 文件与 7 个命令文件，向
`session` 要的每一个名字，在 `src/session.ts` 的那一面上落到哪里、依据什么、要不要改调用处。

不是现状文档：它只回答「这一行照抄过来改不改」。名字改过、格子没有、语义变过这三件事逐行写着。

读点是怎么扫出来的：`reference/cli/src/tui/**`、`src/commands/**`、`src/app.ts`、`src/sessions-registry.ts`
里对着 `ChatSessionLike` 的每一次属性读与方法调用（按类型找接收方，不按 `grep session.` 的名字 ——
`src/session.test.ts` 与 `src/session.ts` 那些是文本命中）。`app.ts` 一处都没有。

## 一、读口（都是镜像上的派生，不发过程）

镜像 = `src/server-client/mirror.ts` 的 `SessionMirrorSnapshot`，它的数据全部来自 `session.update`
一条流（加上打开的 `session.open` 那几个格）。人脸那一层是 `ChatSession` 上的 getter。

| 旧（`ChatSessionLike`） | 今天 | 照抄过来改不改 | 依据 / 那一处该怎么办 |
|---|---|---|---|
| `messages: AgentNS.Message[]` | `messages: readonly AgentNS.Message[]` | 改类型（`readonly`），名字不动 | 镜像 `messages`：整条消息按 `id` 覆盖，与 `session.history` 逐条同 id |
| `status: "working" \| "queued" \| "idle" \| null` | **`state: "working" \| "pending" \| "idle" \| null`** | **要改名字，也要改词** | 旧的第三档 `queued` 今天叫 `pending`。`session.status` 今天留给**流上那一片**（`running` / `pending` / `idle` / `unknown`），与旧 `status` 不是一件事 —— 判「能不能改模型」（旧 `handlers.ts` 的 `commandNeedsIdle`）读 `state` |
| `status`（同上那一格） | `status: { state: "running" \| "pending" \| "idle" \| "unknown"; stopReason?; error? } \| null` | 名字在、形状全变了 | `state_update` 那一片。判「这一轮还在跑没有」读 `status.state === "running"`；`unknown` 不是运行态，是「这条路上看不到它了」 |
| `alive` | `alive: boolean \| null` | 不用改 | 镜像 `alive`（行上那一格 + 流收场那一下） |
| `inputPaused` / `outputPaused` | 同名同形 | 不用改 | `_paused` 那一片 + 动作回执折进来的视图 |
| `handoffSince: string \| null` | `handoffSince: number \| null`（毫秒，**这一面自己记的**） | 名字不动，类型改 | 宿主只报「在不在交接」这个布尔；「什么时候开始」本来也是客户端记的（旧 `session.ts` 收到 `session.handoff` 时写一个 ISO 串），今天照旧记，只是换成毫秒。`!== null` 那两处（`chat.tsx:175`、`sessions-registry.ts`）不用改 |
| `handingOff`（旧没有这一格，只有 `handoffSince`） | `handingOff: boolean` | 新增 | 住宿主那一格：`_handoff` 那一片 + 行上那格 |
| `openedMessageId: string \| null` | `openedMessageId: string \| null` | 不用改 | 镜像 `openRequest`（`_request_open` 那一片）。旧名字来自 `agent.request-open` |
| `messages` / `subAgents` / `subAgentMessages(id)` | `subAgents: readonly SubAgentColumn[]`、`subAgentMessages(id)` | 改类型 | 见下两行 |
| —（旧没有这个读口：一片片长的那段字是旧客户端自己攒的） | `streamOf(id): MessageStream`（`{ text, reasoning }`） | 新增 | 直接委派镜像 `SessionMirror.streamOf(id)`：`agent_message_chunk` / `agent_thought_chunk` 拼起来的那一段。**与 `messages` 不是一件事** —— 整条那一格一轮只来几帧（出生、定稿、改判），这一格是一片片长的；速率那一格（`SessionRateSampler`）数的必须是这一格 |
| `subAgents: readonly SubAgentFact[]` | `subAgents: readonly { toolCallId; name: string \| null; done: boolean; messages }[]` | 要改两处 | 旧 `SubAgentFact` 是 `{ toolCallId, name, state: "working" \| "ended" }`。**`state` 那一格没有了**：今天是 `done`（`_subagent` 那一片直接报「这一栏写完了没有」），旧 `subAgentStatusOf` 的 `fact.state === "working"` 那一行改成 `!fact.done`。`name` 今天由镜像从主那一份消息的 `tool_calls[].function.name` 认（认不出是 `null`），旧那一格是拿它当标签，`null` 时界面自己定显示什么 |
| `subAgentMessages(toolCallId)` | 同名同形（`readonly`） | 改类型 | 镜像里那一栏；没有这一栏就是空数组 |
| `inbox: readonly InboxItem[]` | `inbox: readonly InboxItem[]`（形同、两格变了） | 要改两处 | `preview` 由这一层截（宿主带的是正文原样，截断是客户端的事）；`createdAt` 是 epoch 毫秒（旧类型写的是 `string`，实际拿到的也是数）；`source` 缺的时候折成 `{ kind: "user" }`（旧那一处缺的时候填 `{ kind: "system", label: "" }`，那是错的：缺省是**用户本人说的**） |
| `inboxPending: number` | 同名同形 | 不用改 | 就是 `inbox.length`（活的：`_inbox` 整份换，不是行上那个 `queued`） |
| `forms` | `forms: readonly FormRow[]` | 改类型 | 镜像 `forms`（`form.list` + `_form` 那一片）。旧界面从不读它（表单走 `onForm` 回调），今天读它就是面板那一刻该画哪几张 |
| `rateSample` | **不在这面** | 删这一格 | 全程没有读点（旧 `blocks` 里带过它）。速率计是界面那一层的活 |
| `blocks: readonly StatusBlock[]` | **不在这面** | 要改：状态栏那一层自己折 | 它要配置（模型名、思考档、视觉能力）与一条速率计，两样都不在镜像上。折它要的三格（`modelId` / `thinkingLevel` / `state` + 两道闸 + `alive` + `totalTokens` / `lastTokens`）这一面都有 |
| `model: ModelState` | **不在这面** | 要改 | `name` / `vision` / `source` 都要问配置（`config.get` + `config.agents.get`）；这一段自己的事实只有 `modelId` 那一格，在行上。**与旧版不同（有意的改口）**：旧版 `name` / `vision` 只按行上那一格去配置里找，于是「模型来自定义或全局默认」的那一段是空名字、也不报能不能收图；今天按宿主解析模型的次序（行 > 定义绑的 > 全局默认）找 —— 状态栏要显示的是这一轮真会跑的那一台。`source` 也据此分（旧版拿 `modelId !== null` 当前提，「行没覆盖、模型来自定义」那一段被报成 `session`） |
| `thinking: ThinkingState` | **不在这面** | 要改 | `levels` 要模型的声明（配置那一侧），`selected` 就是行上的 `thinkingLevel`（这一面有）。**与旧版不同（有意的改口）**：旧版四档只落三档，行上写着的那一档不在模型档位表里时被画成「手动选的」；今天有 `custom` 那一档（用户手改过、或者模型的档位表换过）。`params` 恒 `{}`，理由见第三节 |
| `view: SessionSnapshot` | `view: SessionView \| null` | 改类型 | 行整份，`null` 是这一行没了（`session.delete` 那一片）。**行上 `state` 那一格不要在流里当「此刻在不在跑」用**：它只在行上真有一格变了时重发（见第三节） |
| `attachmentLimits` | **不在这面** | 删这一格 | 旧那一格恒为 `null`（`RemoteChatSession` 自己就交 `null`），一处都没读。限额由 `asset.upload` 那一侧的报错说（宿主那一句里有「最多 4MB，这一张多少」） |
| `sessionId` | `sessionId: string` | 不用改 | 构造时那一个 |
| `agentId` | `agentId: string \| null` | 改类型（可 `null`） | 行上那一格；行没了就是 `null` |
| `workspaceId` | `workspaceId: string \| null` | 改类型（可 `null`） | 同上 |
| `name` | `name: string \| null` | 改类型（可 `null`） | 同上 |
| `nameSource` | `nameSource: "default" \| "auto" \| "user" \| "handoff" \| null` | 改类型（可 `null`） | 同上 |
| `modelId` | `modelId: string \| null` | 不用改（本来就可 `null`） | 行上那一格。注意 `null` 有两个意思：**行没了**，或者**这一行指不到模型** —— 要分清看 `view` |
| `view.createdAt` / `view.updatedAt` | `createdAt` / `updatedAt`：`number \| null` | 改类型 | `updatedAt` 那一格不跟着 `touch()` 走（见第三节） |
| `view.pinned` | `pinned: boolean \| null` | 改类型 | 行上那一格；`pin()` 的回执也折进来 |
| —（旧没有）| `thinkingLevel: string \| null` | 新增 | 行上那一格，旧 TUI 要走 `thinking.selected` 才读得到 |
| `messages` 里那条回话的用量 | `totalTokens` / `lastTokens`: `number \| null` | 新增，替旧 `blocks.usage` | 都是消息 `usage` 上的派生（`totalTokens` 还把委派那一栏没记在 `subAgentUsage` 上的算进去） |
| `handoffSince`（同上） | `handingOff` | 见上 | — |

`null` 的两种意思：行还在、只是那一格空（`modelId: null` = 指不到模型），与**行没了**（`session.delete`
之后那一排读口全是 `null`）。那一刻界面本来就要收场。

## 二、动作（一一落到一条过程上）

| 旧调用 | 今天 | 落到哪条过程 | 差异 |
|---|---|---|---|
| `send(text, images, assetIds)` | `send(content, { images?, assetIds?, priority?, source?, idempotencyKey? })` | `asset.upload` × N + `session.push` | 参数从位置进了对象；回执是 `{ sessionId, messageId, warnings }`；**失败不再变成一条通知**（旧那一句自己 `catch` 成 notice，调用方以为发出去了）—— 调用处要 `catch`；不再自动叫醒（旧 `alive !== true` 时先 wake 一次，今天叫醒是 `wake()` 那一手） |
| `abort()` | `abort(): Promise<void>` | `session.cancel` | 旧那一句不 `await`、内部吞掉再报 notice；今天回执是 `Promise`，失败是 `ClientError`，调用处 `void session.abort().catch(…)` |
| `resumeInboxOutput()` | `resumeInboxOutput(): Promise<void>` | `session.continue` | 名字与宿主那一条过程名不同（`continue` 是后端的叫法），语义一样：开输出闸 + 把压着的按原序取走 |
| `pauseInboxOutput()` | `gates({ outputPaused: true })` | `session.gates` | 旧那一格**一处都没读**（清点里那一个 `.pauseInboxOutput` 是 0 次）。两道闸今天一条过程翻 |
| `waitForReply()` | `waitForReply(): Promise<void>` | 无（镜像派生 + `onUpdate` 的通知） | 判据相同：`send` 之后来了新消息、`state !== "working"`、没有还在写的助手消息；每 500ms 重看一眼 |
| `reload()` | `reload()` | `workspace.reload` | **回执不是旧那个 `{ total, refreshed, failed }`**：今天一条只对一个项目，回 `workspaceId` / `cwd` / `live` / `reread`（核心自己那两份）/ `errors`（`stage` 与 `reread` 同一套名字）/ `sources` / `available` / `before`（按权限四维的读数）/ `contents` / `changed` / `changes`。`/reload` 那一句的文案跟着改成只有两件（`cmd.reload.changed` / `.unchanged` 二选一 + `cmd.reload.errors`）：模块自己那几份不在回执里（§9 末句），2026-12-15 删了 `cmd.reload.mcpUnread` 与 `cmd.reload.disconnected` 两条词条 |
| `updateModel(modelId)` | `setModel({ modelId })` | `session.setModel` | 旧那一格传 `null` 会**抛**（旧根本走不通）；今天两格都不给才是入参错，`modelId` 与 `thinkingLevel` 各自可省 |
| `updateThinkingLevel(level)` | `setModel({ thinkingLevel: level })` | 同上 | `null` 有意义（跟随助手定义），所以这一层只在调用方没给时才省掉那一格 |
| `pin(pinned: boolean)` | `pin(pinned?: boolean)` | `session.pin` | 不给就是翻转（宿主那一条的口径）；回执那一行折进镜像 |
| `rename(name)` | `rename(name)` | `session.rename` | 一样；回执那一行折进镜像（旧是重新读一遍整段） |
| `rewind(beforeMessageId)` | `rewind(messageId)` | `session.rewind` | 回执多了 `removed` 与 `assetIds`（素材引用从正文里认出来，今天那一格叫 `{ type: "image", assetId }`） |
| `handoff({ kind?, mode? })` | `handoffStart({ kind?, mode? })` | `handoff.start` | 名字变了（`handoff.start` 那一族里还有 `handoffCancel` / `handoffStatus`）；旧那一句先 wake 一次，今天判据在宿主那侧 |
| `clearInbox()` | `clearInbox(): Promise<number>` | `session.clearInbox` | 一样（回条数）。镜像不在这一层自己清，跟 `_inbox` 那一片 |
| `listWorkspaceFiles(query?)` | 同名同形 | `workspace.files` | **`unavailable` 那一档没有了**：读不到就是 `ClientError`（调用处要 `catch`）；`entries` 只有文件（`kind` 恒为 `"file"`，目录那一档宿主不报）；回的是相对项目目录的路径 |
| `wake()` | `wake(): Promise<void>` | `session.wake` + 重读 + 重挂流 | 旧那一句只发一条 `runtime.agent.wake`；今天顺带把行、消息、排队区读回来并把那一条流重新挂上（不然 `status` 停在 `unknown`） |
| `dispose()` | `dispose()` | 无 | 一样：停流、此后不叫 `onUpdate`。**不**关那一条连接、也**不** `close()` 这一段 |
| `selectWorkspace(id)` | **不在这面** | — | 见第三节 |
| `currentWorkspaceId` | **不在这面** | — | 见第三节 |
| `folder` | **不在这面** | — | 旧值只有 `{ cwd: "", exists: null }`（从来没问过宿主）。项目目录从 `workspace.list` 的那一行取（`cwd` 在那一行上） |
| `api.session.autoTitle`（`/title`） | `retitle()` | `session.retitle` | 回执不是一个形状：`{ name, nameSource }` 或者 `{ name: null, why }`（没起成不是失败，名字原样留着） |
| `api.session.delete`（`/delete`） | `remove()` | `session.delete` | 回执四格（多两格：`inbox` / `sessions`） |
| `api.runtime.agent.kill`（`/kill`） | `close()`（这一段）/ `api["session.close"]`（别的段） | `session.close` | `/kill` 打的是**任意一段**，所以它落不到 `ChatSession` 的方法上：那一条留在命令层 |
| `api.session.open`（`/pin` `/delete` `/kill` 里读一格） | `view` / 快照上的格 | `session.open`（打开那一次） | 那三处只是为了读 `pinned` / `messages.length` / `alive` —— 镜像上都有 |
| `api.session.pin`（`/pin`） | `pin(pinned)` | `session.pin` | 同上 |

## 三、宿主今天没有的格子 / 动作（要不要回宿主侧补）

这一节是这张账最要人看一眼的地方（写下时的判断；后续哪条被宿主补上了，逐行标着）。**没有一个用默认值糊过**：没有的就不在这面上。

| 旧的 | 今天的事实 | 要不要宿主补 |
|---|---|---|
| `status`（`working` / `queued` / `idle`，活的） | 行上那格 `state` **只在行上真有一格变了时重发**（`Sessions.patch` 末尾的 `changedCellsOf`；`touch()` 只推 `updatedAt`，不算变了），`idle` / `pending` 那两下只叫给看整张表的人（`Sessions.noteRuntime` → `session.watch`）。所以这一档在订了这一段的流上只有 `state_update` 那一片 | **宿主已补**（本笔之后的一拍：`state_update` 的取值域加了 `pending`，`running` / `pending` / `idle` 三档都在流上）。`ChatSession.state` 直接听它；只剩一手兜底：内核报 `idle` 而队列里还压着几条时（输出闸从一开始就关着那种）报 `pending` |
| `handoffSince`（什么时候开始的） | 宿主只发 `handingOff` 这个布尔（`_handoff` 那一片），没有时刻 | **不劳宿主补**：这一面自己记（`ChatSession.handoffSince`，假变真那一下盖 `Date.now()`）。旧版也是客户端记的，宿主多一格只是把同一个事实再存一份 |
| `view.updatedAt`（列表排序 / 「最近动过」） | 这一格在 `session.list` 上是准的，在订了这一段的流上是**打开那一刻的旧值**（`touch()` 那一格不触发整行那一片） | 不用补：排序那一处读的是 `session.list` 的行，不是这一面 |
| `selectWorkspace(workspaceId)` | 宿主今天没有「把一段会话挪到另一个项目」的动作（`session` 那一行的 `workspaceId` 建行之后不改） | 不补：旧那一格本来就只是客户端记的「下一段会话开在哪个项目」（`nextWorkspaceId`），它属于开新会话那一层（`session.create({ workspaceId })`），不属于这一段 |
| `currentWorkspaceId` | 同上：它是 `nextWorkspaceId ?? 行上的 workspaceId`，不是会话自己的事实 | 不补，理由同上 |
| `folder.cwd` / `folder.exists`（这一段挂的那个目录） | 行上没有 cwd（`workspaceId` 才有）；目录在 `workspace.list` 的那一行上 | 不补：项目域那一行就是它的来源 |
| `status` 里的 `queued` 这一档名 | 内核今天叫 `pending`（`AgentNS.AgentState`） | 不是缺格，是改了名 |

**一条判过不补的**（2026-12-15 改口：原先记成「要补，这一轮不补」）：

| 旧的 | 今天的事实 | 要不要宿主补 |
|---|---|---|
| 「这一段自己的模型参数」（`ThinkingState.params`，旧界面拿它显示这一段带着哪些参数） | 宿主没有读口：会话行上没有 `modelParams`，`session.setModel` 只收 `modelId` / `thinkingLevel` 两格。旧版 `/think -a` 走的是**助手定义**上的 `modelParams`（那一条今天还在：`reasoning-effort.ts` 的 `agentThinkingOf` / `modelParamsWithLevel`，命令层照旧走 `agentDefinition.update`），但那说的是定义、不是这一段 | **无需求，保持空**（不是欠账，不补）：判据是「有没有用看需求」—— PRD 全册零命中：`grep -rn "modelParams\|这一段自己的\|每一段的参数" agents/dev-docs/prd/*.md` 空。这一格是旧版界面上有的一格，PRD 没有要求它，所以不该补。今天的形状是 `sessionStatusOf` 的 `thinkingOf` 四处分支都填 `params: {}`（恒空对象），也不拿定义上那份冒充这一段的 |

## 四、这一面不收的五样：各自归谁

这五样在旧 `ChatSessionLike` 上有、这一面上没有。每一行都是决定，不是待办堆着：

| 旧的 | 归谁 | 为什么不是这一面 |
|---|---|---|
| `blocks: StatusBlock[]` | `status-blocks.ts`（工包 B）+ 状态栏那一层拼 | 五块里 `identity` 那一块要 `model` / `thinking`（两样都是配置）；在这一面拼就得把 `config.get` 与 `config.agents.get` 挂进 `open()`、再在 `reload()` 之后刷一遍 —— 那是第二份配置，而这一面的铁律是「读口只读镜像」。这一面已经交出了它要的每一格：`state` / 两道闸 / `alive` / `totalTokens` / `lastTokens` |
| `model: ModelState` | `config-editor` / `reasoning-effort`（工包 B） | `name` / `vision` 就在配置的模型行上（`ConfigModel.vision`，不用再算 `declarationOf`）；`source` 要 `config.agents.get` 拿定义上的 `modelId`。这一面只给行上那一格 `modelId` |
| `thinking: ThinkingState` | 同上 | `levels` 在配置的模型行上（`ConfigModel.reasoningLevels`）；`selected` 就是行上的 `thinkingLevel`（这一面有）。`not_adjustable` / `following_default` 那几档是配置×行两边的合成 |
| `rateSample: RateSample` | `session-rate.ts`（工包 B） | 它是一条**计量器**（拿两条流算速度），不是哪一格快照；两路增量这一面都有：`messages`（整条，收口那一手按 `usage` 定准这一轮用了多少）与 `streamOf(id)`（片上拼起来的那一段，实时速率按它的增量数） |
| `handoffSince` | **这一面（已经收了）** | 见上表：客户端记的时刻，宿主只有布尔 |

工包 E 那四个「必须先回答」里剩下的三个，答案就落在这一节：`blocks` 由状态栏那一层拼（B 搬 `status-blocks.ts`
之后）；子代理的名字已经在 `SubAgentColumn.name`（不用 TUI 再查 `tool_calls`）；假用户消息的图片段按
`{ type: "image", assetId }` 写（`rewind` 的 `assetIds` 也是按这一格折的）。

## 五、正文形状那一处（不属于这一面，但照抄会踩）

旧 TUI 有四处按 `__asset_id` 这一把**本地键**读正文里那张图（`{ type: "image_url", image_url: { url: "" },
__asset_id }`）：

- `tui/screens/message-images.ts`（`openableImages`）
- `tui/chat-history.ts`（`userDrafts`）
- `commands/handlers.ts`（`referencedAssetCount`）
- `session.ts` 的 `withRestoredAssets` / `assetIdsOfContent`

今天那一格是内核的 `AssetImageSection`：`{ type: "image", assetId, mimeType? }`（旧的 `image_url` 是**出网
那一刻**的形状，历史与线上都不带它）。四处都要按新那一格读；`rewind` 的 `assetIds` 已经在 `session.rewind`
那一处折好了，命令层不必自己再解一遍。

## 六、旧清单里带进来的假阳性（今天没有读点的）

`start` / `reset` / `revert` / `removed` / `json` / `id`（那几处是 `async function start`、`config.models.reset`、
`config.imageModels.reset`、`removed.sessionId`、`JSON.parse`）—— 一个都不是对 `session` 的读点，这一面不为
它们留位置。`list` / `open` 那两格的高计数也一样：绝大多数是 `sessions.list()`（多段会话那个 registry）
与 `api.session.list` / `api.session.open` 这两个过程名，不是这一段会话的属性。

## 七、多会话与「上次打开的是哪一段」（工包 C 交出来的那一面）

上面那六节说的是**一段**会话那一面。这一节是它外面那一层：`sessions-registry.ts`（好几段会话的登记）、
`workspace.ts` 里的 `last-session.json`、`pending-notices.ts`。三条决定写在这里，工包 E / F 照它写。

### 7.1 那一包要先回答的三件事

| 问的 | 答案 | 依据 |
|---|---|---|
| `ChatSession` 要不要把 `snapshot` 之外的镜像口子露出来（R13：`subAgentMessages`） | **不露，也没有要露的**：`subAgentMessages(toolCallId)` 与 `snapshot` 都已经在 `ChatSession` 上（`session.ts` 的 `subAgentMessages` 那个方法）。这一包读完 `list()` 那一行要的每一格在 getter 上（`state` / `messages` / `openedMessageId` / `handingOff` / `inboxPending` / `createdAt` / `name` / `alive`），要「一整份时刻」的调用方读 `snapshot`。再露一个 `mirror` 本体等于给同一件事第二条读法 | `sessions-registry.ts` 的 `list()` 逐格读的就是那几个 getter；`ChatSession` 的文件头第一句「读一格就是读一次内存」 |
| `ChatSession` 上还缺哪些方法 | **一条都不缺**：`rename` / `pin` / `clearInbox` / `wake` / `reload` / `listWorkspaceFiles` / `retitle` / `rewind` / `setModel` / `gates` / `resumeInboxOutput` / `handoffStart` / `answerForm` / `remove` / `cost` / `close` / `abort` / `dispose` 逐条核过都在。**新开一段不在这一面上**（`session.create` 由登记表直接发：那会儿还没有一段会话可挂）；`selectWorkspace` / `currentWorkspaceId` 也不在（见 7.3） | `sessions-registry.ts` 的 `newSegment()` / `selectWorkspace()` |
| `last-session.json` 放谁那儿 | **放这一包**，落在 `workspace.ts`（`recallSession(workspaceId, warn)` / `rememberSession(workspaceId, sessionId, warn)`），与 `last-workspace.json` 共用同一份「键 → 值」读写（读不了就不写回那一条只看一处）。「不记」的那一格是登记表入参上的 `remember: false` —— `--save` 那一趟由 `stdio`（A2）传它，行为账 10.8 是客户端自己不写那一份文件 | `workspace.ts` 的 `rememberValue`；`sessions-registry.ts` 的 `createEntry` |

### 7.2 登记表这一面的公开形状（E / F 照它写）

```ts
export type SessionSink = (snapshot: SessionMirrorSnapshot) => void;   // = ChatSession.open 的第三个参数

export interface LiveSession {
  readonly sessionId: string;
  readonly name: string | null;
  readonly state: SessionState | null;   // working / pending / idle；null = 没活物或这一行没了
  readonly alive: boolean | null;
  readonly phaseText: string | null;     // phaseLine 的六阶段
  readonly inboxPending: number;
  readonly createdAt: number | null;     // epoch 毫秒（旧版这一格是 ISO 串）
}

export interface EnterSessionRequest {
  readonly sessionId?: string;      // 按 id 打开
  readonly workspaceId?: string;    // 没有 sessionId 时：在哪个项目里开新的
  readonly agentId?: string;        // 新那一段用哪个助手；不给由宿主取 config.defaultAgent
  readonly resume?: boolean;        // 先试「这个项目上次打开的那一段」
  readonly remember?: boolean;      // false = 不挪 last-session.json（--save 那一趟）
}

export interface SessionHub {            // 屏那一侧只用这六个
  enter(request: EnterSessionRequest, sink: SessionSink): Promise<ChatSession>;
  detach(sink: SessionSink): void;
  newSegment(): Promise<string>;
  list(): readonly LiveSession[];
  drop(sessionId: string): void;
  selectWorkspace(workspaceId: string): void;   // `/ws` 换项目：下一段新会话开在它里面（这一段自己不动）
}
// SessionRegistry 另有：open(request)（启动期先开好、没有听众）、currentWorkspaceId、disposeAll()
// 第六格 `selectWorkspace` 本来就在实现类上；屏不自己记这一格，也不另立一个局部接口去多要它
// （那样同一件事就有两处形状）。
```

`LiveSession.state` 那一格是**这一版最容易画错的地方**：`state_update` 的 `unknown` 在 `ChatSession.state`
里已经落成 `null`（`alive !== true`）。凡是按「忙 / 待处理 / 闲」三档画的，`null` 不许进 `else` 画成「闲」——
那是「这条路上看不到它了」。`sessions-registry.test.ts` 里专有一条钉着它。

### 7.3 与旧版不一样的地方（逐条，判据在各文件的文件头）

| 旧的 | 今天 | 为什么 |
|---|---|---|
| 连接上那一条**全局事件流**（`session.removed`、`expectOwnRemoval`） | 没有这条流。「这一段被删掉了」= 这一段的流最后一片 `_session { session: null }`；登记表按片摘登记，`expectOwnRemoval` 作废 | 一段会话一条 `session.update`（`agents/packages/sdk/src/session/updates.ts` 的 `_session` 那一格）；本进程自己删与别处删在这一层是同一件事：行没了 |
| 表单在登记表里作答（每条会话持一个 `onForm` 槽位） | 表在镜像里（`chat.forms`），答走 `chat.answerForm(formId, answer)` | 表单不再走回调（`_form` 那一片整份换） |
| 通知由登记表攒（`Channel.notices` + `MAX_BACKGROUND_NOTICES = 20`） | 通知在镜像里（`chat.notices`）；`enter` 那一刻把一份当前快照交给屏，后台那些就都在里面了 | 同上，`_notice` 那一片按 id 覆盖 |
| `newSegment()` 先问 `config.get` 取 `defaultAgent`、问不到就退回当前那一段的助手并说一句 | `session.create({ workspaceId })`，助手由宿主定（`Sessions.agentOf`） | 宿主把 `agentId` 放宽成可选并**一处**决定（`session/Sessions.ts` 那一大段注释：两个客户端各写一份迟早不一致）。「没有默认助手」在宿主那一侧退回占位 id 并记一行，建会话不再失败 |
| `selectWorkspace` / `currentWorkspaceId` 在会话上 | 在**登记表**上（开新会话那一层） | `session` 那一行的 `workspaceId` 建行之后不改；它是「下一段开在哪个项目」 |
| `LiveSession.status`（`working` / `queued` / `idle`） | `state`（`working` / `pending` / `idle`），值照 `ChatSession.state` | 谱系同 第一节：`queued` 改叫 `pending` |
| `rememberSession` 在 `session.ts` 里 | 在 `workspace.ts` 里（与 `last-workspace.json` 同一处读法） | 两份记忆是同一件事的两种写法，见 `workspace.ts` 文件头 |

### 7.4 已裁的两条（照判词写）

1. ~~**`WorkspacePickScreen` 不补触发点。**~~ **已改口（2026-12-15）**：那一条的前提是「远端那条面整块
   没有」，而远端这一轮通了（见 7.5），那一屏也就有了来路 —— 现在它是 `tui/screens/workspace-pick.tsx`，
   摆出来的判据是「远端那一台 + 从没在这台记过项目（或者记着的那个已经不在了）」，由 `workspace.ts` 的
   `enterWorkspace` 回 `null` 触发（`tui/index.tsx` 的 `pickWorkspace`）。**本机那一台仍然不弹**（旧版本机
   也不弹，这一点没变）：它拿当前目录换项目，`enterWorkspace` 在这一支上仍恒有一个结果，换不出就是
   `workspace.ensure` 那一句原话上抛。
2. **合帧归屏，不归会话面。** 旧 `ChatSessionNotifier.onChange(immediate)` 那一格今天没有
   （`ChatSession.open` 只给 `(snapshot) => void`），**这是判词不是缺口**：`ChatSession` 交给界面的是
   「事实」（每来一片就交一份快照），60ms 缓冲是对渲染节流的意见、不是对会话状态的意见 —— 由屏那一层
   自己决定什么时候上屏。`ChatSession` 不加 immediate 位，E 那边照这一句写。

### 7.5 远端那一面：五样都落了（2026-12-15 那一轮）

`--server` / `AI_ZEN_SERVER_URL` 有了连它的路：本机那一台（发现文件 + `v2/run/token`）与远端那一台
（地址 + 令牌）走**同一条** `openHost`（`server-client/connection.ts`：给 `url` 就按地址连，不发现、
不拉起），`HostHandles.mode` 说这一条是哪一种来路。上一版逐样写着「不给落点、等 `--server` 那一轮」的
那五样，逐样一句今天的事实：

| 那一样 | 旧版在哪 | 今天落在哪儿 |
|---|---|---|
| `workspaceHost` / `WorkspaceHost`（本机还是远端、按地址分开记） | `reference/cli/src/workspace.ts:20-28` | **已落**：`workspace.ts` 的 `workspaceHost(host)` —— 本机那一台与**回环地址**上那一条都算 `local`（键仍是老文件里那个 `local`），别的地址按它归一化过的那一串记（`wss://…`）。`last-workspace.json` 的形状没变（`{ [宿主键]: workspaceId }`），老文件照样读得出来；两台远端宿主各记各的。判据只有 `isLoopbackHost` 一处（`server-address.ts`） |
| `workspaceById` | `reference/cli/src/workspace.ts:36-45` | **已落**：`workspace.ts` 的 `workspaceById`（在 `workspace.list` 里按 id 找，找不到 `null`；**失败不吞成 `null`** —— 连不上那一台与「这个项目不在」是两件事）。远端那一支的 `enterWorkspace` 用它：记着的那一个还在就进它，不在（或从没记过）回 `null` |
| `workspace-pick` 那一屏（选哪个项目） | `reference/cli/src/tui/screens/workspace-pick.tsx` | **已落**：`tui/screens/workspace-pick.tsx`（`WorkspacePickScreen`：`workspace.list` 一屏挑一个，或填一个**宿主上的**路径走 `workspace.ensure`；一个项目都没有时直接进填路径那一屏）。摆出来的判据见 7.4 第 1 条；本机那一台不摆（拿当前目录换项目） |
| `--server` 连接管理（连接屏、连远程那一台） | `reference/cli/src/tui/screens/connect.tsx`、旧 `connection.ts` 的 `readConnectPlan` / `saveConnectPlan` | **已落**：连哪儿的次序在 `connect-plan.ts`（`resolveConnectPlan`：显式地址 > 记住的那一台 > 本机）；连接屏是 `tui/screens/connect.tsx`（本机 / 远端地址 + 令牌 / 记住密码 / 重试 / 退出）；本机那一台的进度屏是 `tui/screens/host-download.tsx`（五档、不报百分比、真原因 + `R` 重试 + Esc 折回连接屏）；这一串次序在 `tui/connection-gate.ts` 的 `settleConnection`。**两边走同一条 `openHost`**，不为远端另写一套连接；**远端连不上绝不悄悄改连本机**（摆连接屏写它为什么连不上） |
| 「记住密码」（远端那一台的凭证存哪儿、怎么读） | 旧 `@ai-zen/agents-client` 的 `settings.ts`（那个包已经不在了） | **已落**：`<数据根>/v2/cli/connection.json`（`connect-plan.ts` 的 `readConnection` / `saveConnection`，读法与前两份记忆同一份 `local-memory.ts`）。记的是 `mode` / 地址 / `rememberToken` / 令牌；**要不要落盘由用户答**（连接屏最后一问，默认高亮「不记」），答「不记」时记着的那一串**从文件里删掉** —— 只改旗标的话明文还躺在那儿。令牌来处三档：`AI_ZEN_SERVER_TOKEN`、记住的那一份、连接屏上填的 |

顺带两件同一轮的事：`recallWorkspace` 今天有人读了（远端那一支的 `enterWorkspace`）—— 上表第一行等的
就是它；本来只写不读的那一格因此闭环。以及**远端那一台没有「替它装包」的路**：`/upgrade` 在按地址连的
那一台上第一道判断就明说做不了（`commands/handlers.ts` 的 `cmdUpgrade` 看 `hostMode`），一个
`host.upgrade` 都不发 —— 发了它只会写下 pin 然后退出，而没人会把它拉起来（PRD 4.5 那一条）。
