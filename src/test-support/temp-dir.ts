import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyCliEnv, resolveCliEnv } from "../env.js";

interface TempAiZenDir {
  dir: string;
  pin: () => void;
  cleanup: () => void;
}

export function useTempAiZenDir(prefix = "aizen-test-"): TempAiZenDir {
  const previous = process.env.AI_ZEN_DIR;
  const dir = mkdtempSync(join(tmpdir(), prefix));

  const pin = () => {
    process.env.AI_ZEN_DIR = dir;
    applyCliEnv(resolveCliEnv({ env: process.env }));
  };
  pin();

  return {
    dir,
    pin,
    cleanup() {
      if (previous === undefined) delete process.env.AI_ZEN_DIR;
      else process.env.AI_ZEN_DIR = previous;
      // 还原后必须重新钉根：否则进程里留下的路径仍指向即将被删的临时根
      applyCliEnv(resolveCliEnv({ env: process.env }));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
