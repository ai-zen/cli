# 还没做的事

每条写清三样：**现在是什么行为、要变成什么行为、怎么算做完了**。写不全就说明还没想清。
做掉之后从这里删掉，不许长期躺着。

跨仓的几条（命令行投递、wss 中转、ACP 对齐、用户级记忆、`mcp__server__method` 别名、用户/项目级插件）
记在 `agents/dev-docs/TODO.md` 的第 4–9 条，不在这里重复一份。

---

## 1. 状态栏的阶段那一格不再报工具名

- **现在**：`src/session-phase.ts` 的 `phaseLine()` 在「模型发了工具调用、还没等到结果」那一档走
  `phase.toolCallingWith`，把工具名折进状态栏那一格 —— 屏上是「调用工具 read_file…」；
  `phase.toolWaitingWith` 那一档同理（「等待 read_file 返回…」）。工具名在消息那一栏里本来就有。
- **要变成**：只说「正在调用工具」，不报具体是哪一件 —— 阶段那一格说的是「这一刻在干什么」，
  不是「调了什么」。
- **算做完**：状态栏的阶段格在工具调用 / 等工具返回那两档只剩 `phase.toolCalling` / `phase.toolWaiting`；
  `phase.toolCallingWith` 与 `phase.toolWaitingWith` 两条词条（zh / en）、`phaseLine()` 里按工具数个数的
  那两处分支、`src/session-phase.test.ts` 与 `src/tui/components-and-layout.test.tsx` 里带工具名的断言
  一并删掉；全套绿。

## 2. TUI 的简洁模式 / 详细模式

- **现在**：只有一种（详细）：思考那一段整段展开（`src/tui/screens/messages-view.ts` 的
  `contentLines("reasoning", …)`），工具调用一次一块（`src/tui/screens/lines.ts` 的 `toolSpans`：
  `⚙ 名字` ＋ 参数），几次就是几块。
- **要变成**：多一档「简洁」，与「详细」可切换；**怎么给还没定**（按键还是 `/` 命令、要不要落进
  `settings.json` 持久化 —— 开工前先问仓主）。简洁档：
  - 思考与工具调用**在同一行回显**，只画最后那一件动作与最后一段思考；
  - 一轮收口（思考与工具都结束）之后折叠成一行：「思考 N 秒 · 调用 M 个工具」；
  - 详细档维持今天的画法，一字不改。
- **算做完**：同一条消息在两档下各有用例（简洁＝一行回显、收口后一行摘要；详细＝今天的输出不变）；
  切档当场换屏（不重开会话）；全套绿。

## 3. 输入框的虚拟光标：不出省略号、改用背景色

- **现在**：`src/tui/screens/input-row.tsx` 的 `CursorInputRow` 三段（光标前 / 光标那一格 / 光标后）
  都是 `wrap="truncate"`：一行放不下时 ink 在末尾补 `…`，光标落在被截断那一侧时**光标前一个字符就
  成了 `…`**。光标那一格本身靠 `inverse` 反显画出来。
- **要变成**：输入框那一行**全程不出现省略号**（折行与窗口是 `layoutInput` / `inputWindow` 的事，不拿
  ink 的截断兜底）；虚拟光标改用字符**背景色**（`backgroundColor`）画，不再用反显。
- **算做完**：草稿超过一行、光标停在行尾与行中各截一次屏，屏上无 `…`、光标那一格是背景色块；
  长草稿滚动与 `src/tui/screens/input-row.test.tsx` 的用例跟着钉住；全套绿。
