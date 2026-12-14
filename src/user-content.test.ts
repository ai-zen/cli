/**
 * 「用户输入 + 粘贴的图片」→ 一次投递的 `content`。
 *
 * 四件事要钉住：
 *   1. 没有图片时只交文字（`content` 就是那一串，不包成一段 `text`）；
 *   2. 图片变成的是带 `assetId` 的本机素材段（Asset 怎么变成厂商要的形状由宿主按实发模型决定，
 *      客户端只说「用了哪几张」）；
 *   3. 一张都没上去时文字照发，失败原因逐张原样进 `warnings`（不假成功，也不静默丢消息）；
 *   4. 上传成功那一刻，Asset 行里的事实（宽高、文件名）留在本机，而段上不多一个字。
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AssetRow } from "@ai-zen/agents-sdk";
import {
  buildMessageInput,
  contentOfInput,
  forgetAssetFacts,
  localAssetFactsOf,
} from "./user-content.js";
import type { UploadFile, UploadOutcome } from "./session.js";
import type { ClipboardImage } from "./clipboard.js";

// 本机那份 Asset 事实是进程级状态：每一份用例从「刚启动」开始，也不把状态留给下一份用例
beforeEach(() => forgetAssetFacts());

const image: ClipboardImage = { base64: Buffer.from("ABC").toString("base64"), mime: "image/png" };

/** 宿主回的素材行（`asset.upload` 的出参；`id` 就是内容段上那个 `assetId`） */
function assetRow(id: string, name: string | null = "pasted-1.png"): AssetRow {
  return {
    id,
    sha256: `sha-${id}`,
    mime: "image/png",
    name,
    size: 3,
    createdAt: 1,
    width: 1,
    height: 1,
  };
}

/** 假的上传：按调用次数返回预置结果（真实现是 `ChatSession.upload`，落在 `asset.upload` 上） */
function fakeUpload(results: UploadOutcome[]) {
  return vi.fn(async (_files: readonly UploadFile[]) => {
    const next = results.shift();
    if (!next) throw new Error("unexpected call");
    return next;
  });
}

describe("contentOfInput", () => {
  it("只有文字时给字符串（最常见的那一种，不包成一段 `text`）", () => {
    expect(contentOfInput({ content: "你好" })).toBe("你好");
  });

  it("有素材时给段数组：文字在最前，之后每张一段（带 `assetId`）", () => {
    expect(contentOfInput({ content: "看", assetIds: ["a-1"] })).toEqual([
      { type: "text", text: "看" },
      { type: "image", assetId: "a-1" },
    ]);
  });
});

describe("buildMessageInput", () => {
  it("没有图片：只交文字，也不碰上传", async () => {
    const upload = fakeUpload([]);
    const result = await buildMessageInput({ text: "你好", upload });

    expect(result).toEqual({ input: "你好", warnings: [] });
    expect(upload).not.toHaveBeenCalled();
  });

  it("有图片：交的是带 `assetId` 的素材段（怎么变成厂商形状由宿主决定）", async () => {
    const upload = fakeUpload([{ assets: [assetRow("a-1")], warnings: [] }]);
    const result = await buildMessageInput({ text: "看这张图", images: [image], upload });

    expect(result).toEqual({
      input: [
        { type: "text", text: "看这张图" },
        { type: "image", assetId: "a-1" },
      ],
      warnings: [],
    });
    // 不落盘：交上去的是内存里的字节 + 带扩展名的文件名
    const file = upload.mock.calls[0]![0][0]!;
    expect(Buffer.from(file.bytes)).toEqual(Buffer.from("ABC"));
    expect(file.mime).toBe("image/png");
    expect(file.name).toBe("pasted-1.png");
  });

  it("jpeg 文件名后缀跟着 mime 走", async () => {
    const upload = fakeUpload([{ assets: [assetRow("a-1")], warnings: [] }]);
    await buildMessageInput({ text: "x", images: [{ ...image, mime: "image/jpeg" }], upload });
    expect(upload.mock.calls[0]![0][0]!.name).toBe("pasted-1.jpeg");
  });

  it("部分失败：成功的那几张照发，失败原因原样进 warnings（句子由上传那一层拼）", async () => {
    const upload = fakeUpload([
      {
        assets: [assetRow("a-1", "pasted-1.png")],
        warnings: ["pasted-2.png：内联体积超限"],
      },
    ]);
    const result = await buildMessageInput({ text: "两张", images: [image, image], upload });

    expect(result.input).toEqual([
      { type: "text", text: "两张" },
      { type: "image", assetId: "a-1" },
    ]);
    expect(result.warnings).toEqual(["pasted-2.png：内联体积超限"]);
  });

  it("全部失败：退回纯文本（不静默丢消息）", async () => {
    const upload = fakeUpload([{ assets: [], warnings: ["pasted-1.png：服务端拒了"] }]);
    const result = await buildMessageInput({ text: "只有文字", images: [image], upload });

    expect(result.input).toBe("只有文字");
    expect(result.warnings).toEqual(["pasted-1.png：服务端拒了"]);
  });

  it("上传成功那一刻：素材行的事实留在本机，消息段里多一个字都没有", async () => {
    const upload = fakeUpload([
      {
        assets: [
          {
            id: "f-1",
            sha256: "sha-f-1",
            mime: "image/png",
            name: "shot.png",
            size: 3,
            createdAt: 1,
            width: 1280,
            height: 720,
          },
        ],
        warnings: [],
      },
    ]);
    const result = await buildMessageInput({ text: "看图", images: [image], upload });

    // 段：文字 + 一段带素材 id 的图片 —— 落库那份就是发给厂商那份，宽高与文件名不进段
    expect(result.input).toEqual([
      { type: "text", text: "看图" },
      { type: "image", assetId: "f-1" },
    ]);
    // 本机：宿主那一行里的事实原样记下（占位与 Ctrl+O 的列表从这里读）
    expect(localAssetFactsOf("f-1")).toEqual({ width: 1280, height: 720, name: "shot.png" });
  });

  it("宿主没量出宽高也是事实：记下空的那两格，不编一个尺寸", async () => {
    const upload = fakeUpload([
      {
        assets: [
          { id: "f-2", sha256: "sha-f-2", mime: "image/webp", name: null, size: 3, createdAt: 1 },
        ],
        warnings: [],
      },
    ]);
    await buildMessageInput({ text: "x", images: [image], upload });

    expect(localAssetFactsOf("f-2")).toEqual({
      width: undefined,
      height: undefined,
      name: undefined,
    });
  });
});
