import type { Key } from "ink";
import { parseWheel } from "../mouse.js";
import { isTerminalReply } from "../text.js";

export interface ScrollKeyDeps {
  scrollByWheel: (dir: -1 | 1) => void;
  scrollByPage: (dir: -1 | 1) => void;
  scrollByLine: (dir: -1 | 1) => void;
}

export function handleScrollKey(char: string, key: Key, deps: ScrollKeyDeps): boolean {
  const wheel = parseWheel(char);
  if (wheel) {
    deps.scrollByWheel(wheel.direction);
    return true;
  }
  if (isTerminalReply(char)) return true;
  if (key.pageUp) {
    deps.scrollByPage(-1);
    return true;
  }
  if (key.pageDown) {
    deps.scrollByPage(1);
    return true;
  }
  if (char === "b" && key.ctrl) {
    deps.scrollByPage(-1);
    return true;
  }
  if (char === "f" && key.ctrl) {
    deps.scrollByPage(1);
    return true;
  }
  if (key.super && (char === "[" || char === "]")) {
    deps.scrollByPage(char === "[" ? -1 : 1);
    return true;
  }
  if (key.super && (char === ";" || char === "'")) {
    deps.scrollByLine(char === ";" ? -1 : 1);
    return true;
  }
  return false;
}

export interface ClearNoticesDeps {
  clear: () => void;
}

export function handleClearNoticesKey(char: string, key: Key, deps: ClearNoticesDeps): boolean {
  if (!(char === "x" && key.ctrl)) return false;
  deps.clear();
  return true;
}

export interface ClearAllNoticesDeps {
  ask: () => void;
}

export function handleClearAllNoticesKey(
  char: string,
  key: Key,
  deps: ClearAllNoticesDeps,
): boolean {
  if (!(char === "g" && key.ctrl)) return false;
  deps.ask();
  return true;
}

export interface OpenImageDeps {
  open: () => void;
}

export function handleOpenImageKey(char: string, key: Key, deps: OpenImageDeps): boolean {
  if (!(char === "o" && key.ctrl)) return false;
  deps.open();
  return true;
}

export const CTRL_D_WINDOW = 800;

export interface CtrlDExitDeps {
  lastAt: { current: number };
  notify: () => void;
  exit: () => void;
}

export function handleCtrlDExit(
  char: string,
  key: Key,
  deps: CtrlDExitDeps,
  now: number = Date.now(),
): boolean {
  if (!(char === "d" && key.ctrl)) return false;
  if (now - deps.lastAt.current < CTRL_D_WINDOW) {
    deps.exit();
    return true;
  }
  deps.lastAt.current = now;
  deps.notify();
  return true;
}
