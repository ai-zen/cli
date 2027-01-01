import { AgentNS } from "@ai-zen/agents-core";
import type { CommandHint } from "../../../commands/registry.js";
import { phaseLine, type PhaseFacts } from "../../../session-phase.js";
import { t } from "../../../i18n/index.js";
import type { SessionState } from "../../../session.js";
import type { MessageStream, SessionMirrorSnapshot } from "../../../server-client/index.js";
import type { NoticeView } from "../../../types/index.js";
import { chatInputWidth, inputWindow } from "../input.js";
import { displayWidth, graphemes, layoutInput } from "../../text.js";
import {
  messageToLines,
  transcriptLines,
  type MessageViewMode,
  type ReasoningClock,
} from "../messages-view.js";
import { welcomeLines } from "../welcome.js";
import type { Notice } from "../notice.js";
import type { PendingAssistant, PendingUser } from "./types.js";

export function resolveSubmitText(input: string, hints: CommandHint[], menuIndex: number): string {
  const slash = input.startsWith("/") && !input.includes("\n") && !input.includes(" ");
  if (!slash || hints.length === 0) return input;
  const index = Math.max(0, Math.min(menuIndex, hints.length - 1));
  const picked = hints[index]?.name;
  return picked ? `/${picked}` : input;
}

export function workingSpinnerLabel(facts: PhaseFacts | null, command: string | null): string {
  const phase = facts ? phaseLine(facts) : null;
  if (phase) return phase;
  return command ? t("cmd.running", { name: command }) : t("phase.working");
}

// 旋转器单独按 80ms 刷；消息流批处理帧是 60ms（frame-buffer.ts STREAM_FRAME_MS）
export const ANIMATION_TICK_MS = 80;
export const RATE_TICK_MS = 250;
export const MENTION_POLL_ATTEMPTS = 20;
export const MENTION_POLL_INTERVAL_MS = 500;

// 跨步的变化（新消息 / 忙闲 / 交接 / 排队与表单条数）当场画，不等 60ms 批：压着会看着像按了没反应
export function stepOf(
  previous: SessionMirrorSnapshot | null,
  next: SessionMirrorSnapshot,
): boolean {
  if (previous === null) return true;
  if (previous.session === null || next.session === null) return true;
  if (previous.session.id !== next.session.id) return true;
  if (previous.messages.length !== next.messages.length) return true;
  if (previous.status?.state !== next.status?.state) return true;
  if (previous.handing_off !== next.handing_off) return true;
  if (previous.alive !== next.alive) return true;
  if (previous.input_paused !== next.input_paused) return true;
  if (previous.output_paused !== next.output_paused) return true;
  if (previous.inbox.length !== next.inbox.length) return true;
  if (previous.forms.length !== next.forms.length) return true;
  if (previous.async_tasks.length !== next.async_tasks.length) return true;
  return previous.notices.length !== next.notices.length;
}

export function toneOfNotice(level: NoticeView["level"]): Notice["tone"] {
  return level === "error" ? "error" : level === "warning" ? "warn" : "info";
}

export function buildTranscript(options: {
  messages: readonly AgentNS.Message[];
  transcriptFrom: number;
  cols: number;
  streamOf: (id: string) => MessageStream;
  view_mode: MessageViewMode;
  working: boolean;
  generating: boolean;
  reasoningClock: ReasoningClock;
  opened_message_id: string | null;
  aborted_strategy: string;
  pendingUser: PendingUser | null;
  pendingAssistant: PendingAssistant | null;
  hasNewAssistant: boolean;
  handing_off: boolean;
  state: SessionState | null;
}) {
  const {
    messages,
    transcriptFrom,
    cols,
    streamOf,
    view_mode,
    working,
    generating,
    reasoningClock,
    opened_message_id,
    aborted_strategy,
    pendingUser,
    pendingAssistant,
    hasNewAssistant,
    handing_off,
    state,
  } = options;
  const userCount = messages.filter((m) => m.role === AgentNS.Role.User).length;
  const showPending = pendingUser != null && userCount <= pendingUser.base;
  const showPendingAssistant =
    pendingAssistant != null &&
    !hasNewAssistant &&
    !handing_off &&
    !(pendingAssistant.armed && (state === "idle" || state === null));
  const transcriptStart = transcriptFrom > messages.length ? 0 : transcriptFrom;
  reasoningClock.observe(messages, streamOf, generating, Date.now());
  const transcript = transcriptLines([...messages.slice(transcriptStart)], cols, streamOf, {
    mode: view_mode,
    working,
    reasoningSecondsOf: (id) => reasoningClock.secondsOf(id),
    opened_message_id,
    aborted_strategy,
  });
  const showWelcome = !showPending && !showPendingAssistant && transcript.length === 0;
  if (showWelcome) transcript.unshift(...welcomeLines({ columns: cols }));
  if (showPending) {
    const images = pendingUser!.images ?? [];
    transcript.push(
      ...messageToLines(
        {
          id: "__pending_user",
          created_at: Date.now(),
          role: AgentNS.Role.User,
          content:
            images.length > 0
              ? [
                  { type: "text" as const, text: pendingUser!.text },
                  ...images.map(() => ({ type: "asset" as const, asset_id: "" })),
                ]
              : pendingUser!.text,
        },
        cols,
      ),
    );
  }
  if (showPendingAssistant) {
    transcript.push(
      ...messageToLines(
        {
          id: "__pending_assistant",
          created_at: Date.now(),
          role: AgentNS.Role.Assistant,
          status: AgentNS.MessageStatus.Pending,
        },
        cols,
        undefined,
        { mode: view_mode, opened_message_id },
      ),
    );
  }
  return { transcript, showWelcome };
}

interface InputRowView {
  readonly text: string;
  readonly cursor: boolean;
  readonly before?: string;
  readonly at?: string;
  readonly after?: string;
}

export function buildInputRows(input: string, cursor: number, columns: number) {
  const isPlaceholder = input.length === 0;
  const inputWidth = chatInputWidth(columns);
  const inputLayout = layoutInput(
    isPlaceholder ? t("input.placeholder") : input,
    isPlaceholder ? 0 : cursor,
    inputWidth,
  );
  const bodyLines = inputLayout.lines;
  const cursorRowChars = graphemes(bodyLines[inputLayout.cursorRow] ?? "");
  const cursorColInRow = Math.min(inputLayout.cursorCol, cursorRowChars.length);
  const cursorAtEnd = cursorColInRow >= cursorRowChars.length;
  // 光标在行尾且这行已满：光标块放不下，单占一行（不挤掉行首的字）
  const cursorOwnRow =
    !isPlaceholder &&
    cursorAtEnd &&
    displayWidth(bodyLines[inputLayout.cursorRow] ?? "") >= inputWidth;
  const inputRows: InputRowView[] = bodyLines.map((line, index) => {
    if (isPlaceholder || index !== inputLayout.cursorRow || cursorOwnRow) {
      return { text: line, cursor: false };
    }
    return {
      text: line,
      cursor: true,
      before: cursorRowChars.slice(0, cursorColInRow).join(""),
      at: cursorRowChars[cursorColInRow] ?? " ",
      after: cursorRowChars.slice(cursorColInRow + 1).join(""),
    };
  });
  let cursorRowIndex = isPlaceholder
    ? inputLayout.cursorRow
    : inputRows.findIndex((row) => row.cursor);
  if (cursorOwnRow) {
    inputRows.splice(inputLayout.cursorRow + 1, 0, {
      text: "",
      cursor: true,
      before: "",
      at: " ",
      after: "",
    });
    cursorRowIndex = inputLayout.cursorRow + 1;
  }
  const inputWin = inputWindow(inputRows.length, cursorRowIndex);
  const shownRows = inputRows.slice(inputWin.from, inputWin.to);
  const shownCursorIndex = cursorRowIndex - inputWin.from;
  const cursorRow = inputRows[cursorRowIndex];
  const cursorBefore = cursorRow?.before ?? "";
  const cursorAt = cursorRow?.at ?? " ";
  const cursorAfter = cursorRow?.after ?? "";
  const cursorKey = `${shownCursorIndex}\u0000${cursorBefore}\u0000${cursorAt}\u0000${cursorAfter}`;
  return { isPlaceholder, inputWidth, shownRows, shownCursorIndex, cursorKey };
}
