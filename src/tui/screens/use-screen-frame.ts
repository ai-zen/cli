import { useApp, useWindowSize } from "ink";
import { useEffect, useRef, type MutableRefObject } from "react";
import { DEFAULT_TERMINAL_COLUMNS, DEFAULT_TERMINAL_ROWS } from "../layout-constants.js";

export function useAlive(onTeardown?: () => void): MutableRefObject<boolean> {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      onTeardown?.();
    };
  }, []);
  return alive;
}

interface ScreenFrame {
  columns: number;
  rows: number;
  exit: ReturnType<typeof useApp>["exit"];
  alive: MutableRefObject<boolean>;
}

export function useScreenFrame(onTeardown?: () => void): ScreenFrame {
  const windowSize = useWindowSize();
  const { exit } = useApp();
  const alive = useAlive(onTeardown);
  return {
    columns: windowSize.columns ?? DEFAULT_TERMINAL_COLUMNS,
    rows: windowSize.rows ?? DEFAULT_TERMINAL_ROWS,
    exit,
    alive,
  };
}
