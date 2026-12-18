import type { NoticeOrigin, NoticeTone } from "../../types/index.js";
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

/**
 * 通知块里能放文字的列数：整屏减两侧留白 4、左边的色条 1、块内左右内边距 4 —— 与输入块里那一列同宽
 * （输入块的正文也是 `columns - 9`）。
 */
export function noticeTextWidth(columns: number): number {
  return Math.max(4, columns - 9);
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
  const width = noticeTextWidth(columns);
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
  height: number;
}

/**
 * 通知栏里画什么：只有通知正文（折好的那几行），不带任何键位提示。
 *
 * 那几句键（`notice.deleteAllHint`）画在输入块下面那一行键位提示里，不在这里：这一栏是通知正文的地方，
 * 色条上多一格浅色、块内多一句暗字，看起来就像又多出了一条通知 —— 而它说的是键盘，不是通知。
 */
export function noticeBarContent(notices: readonly Notice[], columns: number): NoticeBarContent {
  const lines = noticeLines(notices, columns);
  return { lines, height: lines.length };
}
