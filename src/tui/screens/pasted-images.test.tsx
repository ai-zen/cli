import { afterEach, describe, expect, it } from "vitest";
import { render } from "../../test-support/ink.js";
import { PastedImagesBar } from "../components.js";
import { DEFAULT_LOCALE, setLocale } from "../../i18n/index.js";

afterEach(() => setLocale(DEFAULT_LOCALE));

const lines = (frame: string) => frame.split("\n").filter((line) => line.trim().length > 0);

describe("PastedImagesBar", () => {
  it("恒为一行（超宽由 truncate 兜底，不许折行把输入框顶出屏幕）", () => {
    setLocale("zh");
    const { lastFrame, unmount } = render(<PastedImagesBar count={2} />);
    const frame = lastFrame() ?? "";
    expect(lines(frame)).toHaveLength(1);
    expect(frame).toContain("已附加 2 张图片");
    unmount();
  });
});
