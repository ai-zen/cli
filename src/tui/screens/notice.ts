import { t } from "../../i18n/index.js";
import type { NoticeOrigin, NoticeTone } from "../../session/types.js";
import { wrapText } from "../text.js";

export type { NoticeTone };

export type { NoticeOrigin };

export interface Notice {
  text: string;
  tone: NoticeTone;
  origin: NoticeOrigin;
  seq: number;
}

export type NoticeListener = (notices: readonly Notice[]) => void;

export const MAX_NOTICE_HISTORY = 4;

export const MAX_NOTICE_LINES = 8;

export interface NoticeLine {
  text: string;
  tone: NoticeTone;
}

export class NoticeChannel {
  private seq = 0;
  private queue: Notice[] = [];
  private readonly listeners = new Set<NoticeListener>();

  get notices(): readonly Notice[] {
    return [...this.queue];
  }

  push(text: string, tone: NoticeTone = "info", origin: NoticeOrigin = "app"): void {
    if (!text) return;
    const notice: Notice = { text, tone, origin, seq: ++this.seq };
    this.queue = [...this.queue, notice].slice(-MAX_NOTICE_HISTORY);
    this.broadcast();
  }

  clear(): void {
    if (this.queue.length === 0) return;
    this.queue = [];
    this.broadcast();
  }

  subscribe(listener: NoticeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private broadcast(): void {
    for (const listener of this.listeners) listener(this.queue);
  }
}

function noticeBlockLines(notice: Notice, width: number): NoticeLine[] {
  const wrapped = wrapText(notice.text, width);
  const capped = wrapped.slice(0, MAX_NOTICE_LINES);
  if (capped.length > 0 && wrapped.length > capped.length) {
    capped[capped.length - 1] = `${capped[capped.length - 1]}…`;
  }
  return capped.map((text) => ({ text, tone: notice.tone }));
}

export function noticeLines(notices: readonly Notice[], columns: number): NoticeLine[] {
  const width = Math.max(4, columns - 3);
  const blocks: NoticeLine[][] = [];
  for (const notice of notices) {
    if (!notice.text) continue;
    blocks.push(noticeBlockLines(notice, width));
  }

  let start = 0;
  let total = blocks.reduce((sum, block) => sum + block.length, 0);
  while (total > MAX_NOTICE_LINES && start < blocks.length - 1) {
    total -= blocks[start]!.length;
    start += 1;
  }
  return blocks.slice(start).flat();
}

export interface NoticeBarContent {
  lines: NoticeLine[];
  hint: string | null;
  height: number;
}

export function noticeBarContent(notices: readonly Notice[], columns: number): NoticeBarContent {
  const lines = noticeLines(notices, columns);
  if (lines.length === 0) return { lines, hint: null, height: 0 };
  return { lines, hint: t("notice.deleteAllHint"), height: lines.length + 1 };
}
