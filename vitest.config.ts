import { defineConfig } from "vitest/config";
import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "src/**/*.test.tsx", "!src/__tests__/e2e.test.ts"],
    // 单进程不隔离（共享模块图）：用例改过的模块级状态（语言、AI_ZEN_DIR 等）必须自己还原，也别用 vi.mock；
    // 改成并行会随机挂在等待上。真的宿主每条要 ~0.6s，超时给得比缺省宽。
    fileParallelism: false,
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
    isolate: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
