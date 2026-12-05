import type { NoticeLevel, NoticeTone, NoticeView } from "./session/types.js";

export function noticeText(notice: NoticeView): string {
  return notice.message;
}

export function noticeTone(level: NoticeLevel): NoticeTone {
  if (level === "warning") return "warn";
  if (level === "error") return "error";
  return "info";
}
