# 还没做的事

每条写清三样：**现在是什么行为、要变成什么行为、怎么算做完了**。写不全就说明还没想清。
做掉之后从这里删掉，不许长期躺着。

跨仓的几条（命令行投递、wss 中转、ACP 对齐、用户级记忆、`mcp__server__method` 别名、用户/项目级插件）
记在 `agents/dev-docs/TODO.md` 的第 4–9 条，不在这里重复一份。

---

## 1. 会话切换弹窗默认选中当前那一段

- **现在**：`/sessions`、`/load`（含 `--all`）的会话选择器走 `pick(title, items)`（`src/commands/handlers.ts` 的
  `cmdSessions` / `cmdLoad`）→ `PickerOverlay`（`src/tui/screens/overlays.tsx`）→ `SelectList`
  （`src/tui/components.tsx`）。`SelectList` 有 `initialIndex`，但 `PickerOverlay` 不传它，缺省 `0`：
  弹窗每次停在列表**第一行**，光标不在当前会话（那行标着「（当前）」）上，要按好几下 ↑↓ 才到它。
- **要变成**：这两个选择器打开时默认就选中**当前这一段会话**那一行（回车即落在自己身上）；当前会话不在
  这个列表里（跨项目没搜到、它被删了）时退回第一行。给 `pick` / `SelectItem` / `PickerOverlay` 那条路
  加一格「默认选中哪个 value」（或由调用方给 `initialIndex`）—— 别的用 `pick` 的弹窗（`/ws`、`/model`、
  `/agent`、`/think` …）不传就还是第 0 行，行为不变。
- **算做完**：`/sessions` 与 `/sessions --all` 打开时光标就在当前会话那一行、回车选中它；当前会话不在
  列表时退回第一行；`overlays.test.tsx`（`PickerOverlay` 的 `initialIndex`）与 `handlers.test.ts`
  （`/sessions` 打开时的默认项）各有用例；`/ws` / `/model` 等其它选择器输出不变；全套绿。
