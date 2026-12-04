/**
 * 阶段行的文案 —— 从契约事实现推，不存状态。
 *
 * 契约里没有 `generation` 那样的阶段值：宿主只报忙闲那一格（`working` / `idle`），更细的
 * 「排队 / 在想 / 在拼工具 / 在等工具 / 在出字」由客户端按到达的事件自己推。所以这一层既没有
 * 状态机、也没有可以存下来的 `phase` 字段：它是一次纯函数调用，入参是「忙闲 + 此刻那条消息长
 * 什么样」，出参是一行文案。同一份事实读两次，得到的永远是同一句。
 *
 * 推的依据只有这几样，全在契约里：
 *
 *   1. 忙闲那一格（`SessionState.status`）：不是 `working` 就没在跑，没什么可说的 —— `idle` 是真没活，
 *      `queued` 是「本批收口了、队列里还压着没取走」（那句话归排队区与状态栏的闸门说，不由阶段行说：
 *      它说「这一任此刻在干什么」，而这一格说的是「它已经不在干什么了」）；
 *   2. 最后一条消息的 `role` 与 `status`：AgentDefinition 那条还在 `pending` / `writing`，
 *      就是还没有开始输出；
 *   3. 那条 AgentDefinition 消息的 `reasoning` / `content` / `tool_calls` / `finish_reason`：
 *      思考在前、正文在后、工具调用在中间（core 的一条消息内部顺序恒定）。
 *
 * 外加一个只有工具那一段才需要的事实：工具结果消息（`role: tool`）回来了几条 —— 还有几条没回来
 * 就说明还在等它们。
 *
 * 「排队」不在这条线上：宿主从来不报在排队，那是用户的消息还在 inbox 里、这一任还没取走。但这句
 * 话不该由阶段行来说 —— 屏上那块排队区（`tui/components.tsx` 的 `InboxArea`）已经把队里那几条
 * 逐条回显出来了（「排队中 <原话预览>」，最多三行 + 「还有 N 条」）。同一件事在两处各说一遍，
 * 只是在每一帧多占一行宽度。
 *
 * 于是阶段行只回答「这一任此刻在干什么」：没在跑就不说，在跑就说连接 / 思考 / 工具 / 输出。
 * 队列里的消息还没有被取走时，这一行说的是上一轮的状态（那一轮确实还在跑），排队区说的是仍在
 * 队列里的那几条 —— 两者并读没有歧义。
 *
 * 文案仍然由客户端出（`i18n`）：事实来自宿主，句子来自这里，与命令表同一条规矩。
 */

import { AgentNS } from "@ai-zen/agents-core";
import { t } from "./i18n/index.js";
import type { SessionActivity } from "./session/types.js";

/** 推文案要的输入：全部是现读的事实，没有一份是这里存下来的 */
export interface PhaseFacts {
  /** 忙闲那一格（`session.status`）；`null` = 还没读到 */
  status: SessionActivity | null;
  /** 这段会话的消息（`session.messages`，主线；subagent 的消息不在里面） */
  messages: readonly AgentNS.Message[];
  /**
   * 这一轮请求已经 open（响应头到了）的那条 assistant 消息的 id（`session.openedMessageId`）。
   *
   * 只为把「还在建连」与「服务端已受理、等第一个 token」分开：那两段里 assistant 消息都是空的，
   * 光看消息分不出来。
   */
  openedMessageId: string | null;
  /**
   * 正在交接（`session.handoffSince`）—— 为 `true` 时文案盖过下面所有阶段。
   *
   * 交接期间这一段照旧有自己的忙闲与两道开关（`handoff` 不在四件事里），所以不能把它塞进
   * `status` 那一格：那个字段只有一个值。它是另一件事，单独占一行文案。
   */
  handingOff: boolean;
}

/**
 * 阶段行的文案；`null` = 没在跑（不占行）。
 *
 * 这几句与「连上了 / 在想 / 调工具 / 等工具回来 / 在输出」一一对得上，另加一句更细的「等待首字」
 * （请求已发出、一条字都还没回来 —— 两件事压在同一句里，屏上就分不开「消息还在队列里」与「消息
 * 已送到、服务端还没有输出」）。它们只是这一帧的读数，不是被记住的一格。
 */
export function phaseLine(facts: PhaseFacts): string | null {
  // 交接优先，而且不看忙闲：交接期间这一段可能在写文档（忙），也可能在等它们收口（闲），
  // 但界面该说的是同一句 —— 「正在交接」。
  if (facts.handingOff) return t("phase.handoff");
  // 只有 `working` 才是一段正在进行的活：`idle` 与 `queued` 都没有「此刻在干什么」可报
  //（后者要说的那句是「还有几条没被取走」，那是排队区与状态栏闸门的事）。
  if (facts.status !== "working") return null;
  const messages = facts.messages;
  const last = messages[messages.length - 1];

  // 状态是忙，但消息还没有到达：这一段仍在装配，或者还没有取到消息
  if (!last) return t("phase.connecting");

  if (last.role === AgentNS.Role.Tool) {
    // 一条工具结果已经回来：其余工具仍在运行（并行时把各自的名字都列出来）
    const names = outstandingToolNames(messages);
    return names.length === 0
      ? t("phase.toolWaiting")
      : t("phase.toolWaitingWith", { name: names.join(t("common.listSeparator")) });
  }

  // 用户的消息刚落、AgentDefinition 那条还没出现
  if (last.role !== AgentNS.Role.Assistant) return t("phase.connecting");

  const calls = last.tool_calls ?? [];
  if (calls.length > 0) {
    // `finish_reason === tool_calls` 才是「参数拼完了、这些工具在跑」；
    // 之前是「还在拼参数」（名字通常已经到了）
    if (last.finish_reason === AgentNS.FinishReason.ToolCalls) {
      const names = toolNamesOf(calls);
      return names.length === 0
        ? t("phase.toolWaiting")
        : t("phase.toolWaitingWith", { name: names.join(t("common.listSeparator")) });
    }
    const names = toolNamesOf(calls);
    return names.length === 1
      ? t("phase.toolCallingWith", { name: names[0]! })
      : t("phase.toolCalling");
  }

  if (hasText(last.content)) return t("phase.streaming");
  if ((last.reasoning?.text ?? "").length > 0) return t("phase.thinking");
  // 还没有 open = 请求还没被服务端受理（建连 / 装配那一段）；open 之后才是「等第一个 token」
  // （服务端排队、推理模型冷启动都算这一段）。
  return last.id !== undefined && last.id === facts.openedMessageId
    ? t("phase.waitingFirstToken")
    : t("phase.connecting");
}

/** 一条消息的内容段里有没有正文（字符串或段数组两种形状） */
function hasText(content: AgentNS.MessageContent | undefined): boolean {
  if (content === undefined) return false;
  if (typeof content === "string") return content.length > 0;
  return content.some((section) => section.type !== "text" || section.text.length > 0);
}

/** 一组工具调用里出现过的工具名（去重、保持顺序；没名字的忽略） */
function toolNamesOf(calls: readonly AgentNS.ToolCall[]): string[] {
  const names: string[] = [];
  for (const call of calls) {
    const name = call.function?.name;
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * 最近一次工具调用里还没有结果的那几个的名字。
 *
 * 判据只有一处：最后一条带 `tool_calls` 的 AgentDefinition 消息之后，哪些 `role: tool` 消息已经
 * 把结果带回来了（按 `tool_call_id` 对）。这是在读消息本身，不是另记一份「在跑的工具」—— 那份
 * 清单没有第二个事实来源，记下来就必然与消息分叉。
 */
function outstandingToolNames(messages: readonly AgentNS.Message[]): string[] {
  let index = messages.length - 1;
  while (index >= 0 && (messages[index]!.tool_calls ?? []).length === 0) index -= 1;
  if (index < 0) return [];
  const calls = messages[index]!.tool_calls ?? [];
  const done = new Set<string>();
  for (const message of messages.slice(index + 1)) {
    if (message.role !== AgentNS.Role.Tool) continue;
    if (message.tool_call_id) done.add(message.tool_call_id);
  }
  const remaining = calls.filter((call) => call.id === undefined || !done.has(call.id));
  return toolNamesOf(remaining);
}
