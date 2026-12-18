# 还没做的事

每条写清三样：**现在是什么行为、要变成什么行为、怎么算做完了**。写不全就说明还没想清。
做掉之后从这里删掉，不许长期躺着。

跨仓的几条（命令行投递、wss 中转、ACP 对齐、用户级记忆、`mcp__server__method` 别名、用户/项目级插件）
记在 `agents/dev-docs/TODO.md` 的第 4–9 条，不在这里重复一份。

---

## 1. `/low` 命令：发一条低优先级消息

- **现在**：`src/session.ts` 的 `SendOptions.priority` 已经有 `"high" | "low"`（`low` = 等手上这一批跑完再取，
  `high` = 两次请求之间就能被取走，不给是 `high`），`send()` 把它原样交给 `session.push`；但界面与命令面
  没有入口给 `low` —— 从会话屏发出去的每一句都是缺省那一档。
- **要变成**：新增斜杠命令 `/low`，它后面的正文作为**低优先级**消息投出去（`session.send(正文, { priority:
  "low" })` 那一路；与普通发送同一套：素材引用、回执、通知那一层照旧）。`cmd.low.desc` 中英各一条、进
  `src/commands/registry.ts` 与 `src/commands/handlers.ts` 的 `HANDLERS`；**不按忙闲禁用**（排队区就是忙时
  用的）。`/low` 后面没有正文（或只有空白）时给一句提示、**不发任何请求**（不投一条空消息出去，也不能
  悄悄退回普通发送）。
- **算做完**：`/low 内容` → `session.push` 收到 `priority: "low"`、正文就是后面那串；同样文本不走 `/low`
  → `session.push` 不带 `priority`（缺省 high，现有行为一字不改）；空正文那一条只说提示、宿主侧没有任何
  调用；菜单里能看到 `/low` 与它的中英说明（`registry`）；`handlers.test.ts`（或投递那条路的册）与
  `registry.test.ts` 各有用例；全套绿。
