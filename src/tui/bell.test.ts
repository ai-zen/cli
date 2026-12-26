import { describe, expect, it, vi } from "vitest";

import { BELL, BELL_IDLE_MS, ringBell } from "./bell.js";

describe("ringBell：终端才响", () => {
  it("是 TTY → 写一个 BEL（\\u0007）并回 true", () => {
    const write = vi.fn(() => true);

    expect(ringBell({ isTTY: true, write })).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(BELL);
    expect(BELL).toBe("\u0007");
  });

  it("不是 TTY（或没报 isTTY）→ 一个字节都不写", () => {
    const write = vi.fn(() => true);

    expect(ringBell({ isTTY: false, write })).toBe(false);
    expect(ringBell({ write })).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it("判空闲的底是十秒", () => {
    expect(BELL_IDLE_MS).toBe(10_000);
  });
});
