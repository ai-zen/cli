import { RLine } from "./lines.js";
import { inputLines, INPUT_MAX_ROWS } from "./input.js";
import { usableFrameRows } from "../text.js";

export const STATUS_BAR_LINES = 2;
export function pickerLines(itemCount: number): number {
  return 7 + itemCount;
}

export function pickerCapacity(terminalRows: number): number {
  return Math.max(1, usableFrameRows(terminalRows) - (pickerLines(0) + STATUS_BAR_LINES));
}

export const AGENT_TABS_LINES = 1;

export interface ChatLayoutInput {
  columns: number;
  rows: number;
  transcript: RLine[];
  input: string;
  hintCount: number;
  noticeCount?: number;
  attachmentLines?: number;
  phaseLines?: number;
  inboxLines?: number;
  agentTabLines?: number;
  overlay: "none" | "picker" | "form" | "detail";
  pickerItems: number;
  formRows?: number;
  detailRows?: number;
  viewTop?: number | null;
  statusBarLines?: number;
  anchor?: "bottom" | "center";
}

export interface ChatLayout {
  lines: RLine[];
  bottomLines: number;
  totalLines: number;
  hintRows: number;
  budget: number;
  viewTop: number;
  scrolled: boolean;
}

export function clampViewTop(totalLines: number, budget: number, nextTop: number): number | null {
  const maxTop = Math.max(0, totalLines - budget);
  const clamped = Math.max(0, Math.min(maxTop, nextTop));
  return clamped >= maxTop ? null : clamped;
}

export function computeChatLayout(input: ChatLayoutInput): ChatLayout {
  const transcript = input.transcript;

  const inputHeight = Math.min(inputLines(input.input, input.columns).length, INPUT_MAX_ROWS);
  const overlayHeight =
    input.overlay === "picker"
      ? pickerLines(input.pickerItems)
      : input.overlay === "form"
        ? pickerLines(input.formRows ?? 0)
        : input.overlay === "detail"
          ? pickerLines(input.detailRows ?? 0)
          : 0;
  const noticeCount = input.noticeCount ?? 0;
  const attachmentLines = input.attachmentLines ?? 0;
  const phaseLines = input.phaseLines ?? 0;
  const inboxLines = input.inboxLines ?? 0;
  const agentTabLines = input.agentTabLines ?? 0;
  const statusBarLines = Math.max(1, input.statusBarLines ?? STATUS_BAR_LINES);
  const fixedBottom =
    agentTabLines +
    noticeCount +
    attachmentLines +
    phaseLines +
    inboxLines +
    1 +
    inputHeight +
    statusBarLines;
  const hintRows =
    input.overlay === "none"
      ? Math.min(Math.max(0, input.hintCount), Math.max(0, input.rows - fixedBottom))
      : 0;
  const bottomLines =
    input.overlay === "none" ? fixedBottom + hintRows : overlayHeight + statusBarLines;

  const budget = Math.max(0, input.rows - bottomLines);
  const totalLines = transcript.length;
  const maxTop = Math.max(0, totalLines - budget);
  const top = input.viewTop == null ? maxTop : Math.min(Math.max(0, input.viewTop), maxTop);
  const viewLines = transcript.slice(top, top + budget);
  const slack = Math.max(0, budget - viewLines.length);
  const padTop = input.anchor === "center" ? Math.floor(slack / 2) : slack;
  const padBottom = slack - padTop;
  const lines: RLine[] = [
    ...Array.from({ length: padTop }, (_, i) => ({
      key: `pad-${i}`,
      kind: "gap" as const,
      text: " ",
    })),
    ...viewLines,
    ...Array.from({ length: padBottom }, (_, i) => ({
      key: `tail-${i}`,
      kind: "gap" as const,
      text: " ",
    })),
  ];
  return { lines, bottomLines, totalLines, budget, viewTop: top, scrolled: top < maxTop, hintRows };
}
