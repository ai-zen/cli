import { useCallback, useRef, useState, type RefObject } from "react";
import { WHEEL_STEP } from "../mouse.js";
import { clampViewTop, type ChatLayout } from "./layout.js";

export interface ChatViewport {
  viewTop: number | null;
  layoutRef: RefObject<ChatLayout | null>;
  scrollByPage: (dir: -1 | 1) => void;
  scrollByLine: (dir: -1 | 1) => void;
  scrollByWheel: (dir: -1 | 1) => void;
  scrollToBottom: () => void;
}

export function useChatViewport(): ChatViewport {
  const [viewTop, setViewTop] = useState<number | null>(null);
  const layoutRef = useRef<ChatLayout | null>(null);

  const scrollTo = useCallback((nextTop: number) => {
    const L = layoutRef.current;
    if (!L) return;
    setViewTop(clampViewTop(L.totalLines, L.visibleRows, nextTop));
  }, []);

  const scrollByPage = useCallback(
    (dir: -1 | 1) => {
      const L = layoutRef.current;
      if (!L) return;
      scrollTo(L.viewTop + dir * Math.max(1, L.visibleRows - 1));
    },
    [scrollTo],
  );

  const scrollByLine = useCallback(
    (dir: -1 | 1) => {
      const L = layoutRef.current;
      if (!L) return;
      scrollTo(L.viewTop + dir);
    },
    [scrollTo],
  );

  const scrollByWheel = useCallback(
    (dir: -1 | 1) => {
      const L = layoutRef.current;
      if (!L) return;
      scrollTo(L.viewTop + dir * WHEEL_STEP);
    },
    [scrollTo],
  );

  const scrollToBottom = useCallback(() => setViewTop(null), []);

  return { viewTop, layoutRef, scrollByPage, scrollByLine, scrollByWheel, scrollToBottom };
}
