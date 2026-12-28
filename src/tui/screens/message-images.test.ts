import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentNS } from "@ai-zen/agents-core";
import { DEFAULT_LOCALE, setLocale } from "../../i18n/index.js";
import {
  imagePlaceholderLines,
  openableImageHint,
  openableImageLabel,
  openableImages,
} from "./message-images.js";

beforeEach(() => {
  setLocale("zh");
});
afterEach(() => {
  setLocale(DEFAULT_LOCALE);
});

const assetPart = (asset_id: string, extra: Record<string, unknown> = {}) => ({
  type: "image" as const,
  asset_id,
  ...extra,
});

const userMessage = (id: string, content: unknown): AgentNS.Message =>
  ({
    id,
    created_at: 1,
    role: AgentNS.Role.User,
    content,
  }) as AgentNS.Message;

describe("imagePlaceholderLines（占位那块说得出的事实）", () => {
  it("有尺寸与文件名：各占一行，且写明这是第几张", () => {
    const lines = imagePlaceholderLines(
      assetPart("a-1", { width: 1024, height: 768, label: "cat.png" }),
      2,
    );
    expect(lines[0]).toContain("图片 2");
    expect(lines).toContain("尺寸：1024 × 768");
    expect(lines).toContain("文件名：cat.png");
  });

  it("只有素材 id：尺寸那行写「未知」，没有文件名那行", () => {
    const lines = imagePlaceholderLines(assetPart("a-1"), 1);
    expect(lines).toContain("尺寸：未知");
    expect(lines.some((line) => line.includes("文件名"))).toBe(false);
  });

  it("段上那一句只说素材在宿主（字节不展开），不看具体哪一张", () => {
    const lines = imagePlaceholderLines(assetPart("a-1"), 1);
    expect(lines[0]).toContain("图片 1");
    expect(lines[0]).toContain("素材位于宿主");
  });
});

describe("openableImages（哪几张打得开）", () => {
  it("只挑带素材 id 的那几张，按出现顺序，并标出是第几条消息的第几张", () => {
    const messages = [
      userMessage("u-1", [
        { type: "text", text: "看图" },
        assetPart("a-1"),
        assetPart("a-2", { width: 10, height: 20, label: "two.png" }),
      ]),
      userMessage("u-2", "纯文字"),
      userMessage("u-3", [assetPart("a-1")]),
    ];

    const images = openableImages(messages);

    expect(images.map((image) => image.asset_id)).toEqual(["a-1", "a-2", "a-1"]);
    expect(images.map((image) => [image.messageIndex, image.imageIndex])).toEqual([
      [0, 0],
      [0, 1],
      [2, 0],
    ]);
    expect(openableImageLabel(images[1]!)).toBe("第 1 条消息 · 第 2 张");
  });

  it("选择器那一行的提示：有尺寸与文件名就给，没有就说未知", () => {
    const [withFacts, withoutFacts] = openableImages([
      userMessage("u-1", [
        assetPart("a-1", { width: 640, height: 480, label: "one.png" }),
        assetPart("a-2"),
      ]),
    ]);
    expect(openableImageHint(withFacts!)).toBe("640 × 480 · one.png");
    expect(openableImageHint(withoutFacts!)).toBe("未知");
  });

  it("一张带素材的都没有：空数组（不弹一个点了会失败的选择器）", () => {
    expect(openableImages([userMessage("u-1", [{ type: "text", text: "纯文字" }])])).toEqual([]);
    expect(openableImages([userMessage("u-2", "纯文字")])).toEqual([]);
  });
});

describe("imagePlaceholderLines（英文词典也有这几条）", () => {
  it("切到英文：尺寸与文件名照样分开写", () => {
    setLocale("en");
    try {
      const lines = imagePlaceholderLines(
        assetPart("a-1", { width: 8, height: 9, label: "x.png" }),
        1,
      );
      expect(lines).toContain("Size: 8 × 9");
      expect(lines).toContain("File name: x.png");
    } finally {
      setLocale(DEFAULT_LOCALE);
    }
  });
});
