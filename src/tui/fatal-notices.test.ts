import { describe, expect, it, vi } from "vitest";

import { publishFatalNotice, subscribeFatalNotices } from "./fatal-notices.js";

describe("没接住的那一下：界面在就摆进通知栏，界面不在就写 stderr", () => {
  it("有界面听着：原话交给它，不往 stderr 写", () => {
    const seen: string[] = [];
    const wrote = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const stop = subscribeFatalNotices((text) => void seen.push(text));

    publishFatalNotice("✖ 出了点没接住的事：boom");

    expect(seen).toEqual(["✖ 出了点没接住的事：boom"]);
    expect(wrote).not.toHaveBeenCalled();
    stop();
    wrote.mockRestore();
  });

  it("退订之后不再收；没有人听着就落到 stderr，信息不丢", () => {
    const seen: string[] = [];
    const writes: string[] = [];
    const wrote = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      writes.push(String(chunk));
      return true;
    });
    const stop = subscribeFatalNotices((text) => void seen.push(text));
    stop();

    publishFatalNotice("✖ 出了点没接住的事：boom");

    expect(seen).toEqual([]);
    expect(writes.join("")).toContain("出了点没接住的事");
    wrote.mockRestore();
  });
});
