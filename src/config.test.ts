/**
 * `config.ts` 里这一包自己写的那两处：把 `config.get` 交回的 `config` 格读成 {@link ConfigDocument}，
 * 以及「这条模型收不收图」。
 *
 * 断的是两条口径：最外层读不懂就抛（不糊一份空配置上去），条目里缺的格就是 `undefined`（不替用户
 * 编默认值 —— 那些补法在宿主那一侧的 `Config.ts`，写两份就迟早对不上）。
 *
 * 偏好那一半不在这份文档里（`settings.get` 交回的是另一张表，折法在 `src/settings.ts`）：所以这一册
 * 只读三份清单，也不定「偏好缺了算不算缺」那一条。
 */

import { describe, expect, it } from "vitest";
import { acceptsImages, declarationOf, parseConfigDocument } from "./config.js";

describe("parseConfigDocument", () => {
  it("读得出一整份清单：三个列表各归各位", () => {
    const config = parseConfigDocument({
      endpoints: [{ id: "ep", name: "主端点", baseUrl: "https://x.test", apiKey: "sk-1" }],
      models: [{ id: "m1", name: "模型一", endpointId: "ep", vision: true }],
      imageModels: [{ id: "img-1", modelName: "img" }],
      // 文档里还带着偏好（旧宿主那一份会把设置摊回文档形状）：这一层不读它们，也不报错
      defaultModel: "m1",
      defaultAgent: "default",
      autoTitle: false,
      maxToolOutput: 16384,
    });

    expect(config.endpoints.map((endpoint) => endpoint.id)).toEqual(["ep"]);
    expect(config.models.map((model) => model.id)).toEqual(["m1"]);
    expect(config.imageModels.map((model) => model.id)).toEqual(["img-1"]);
    // 偏好不在这份清单里：那一半的来路只有一处（`settings.ts` 的 `preferencesOf`）
    expect(Object.keys(config).sort()).toEqual(["endpoints", "imageModels", "models"]);
  });

  it("缺 `id` 的条目跳过、列表不是数组当空表（与宿主读那两份名单时的取舍相同）", () => {
    const config = parseConfigDocument({
      models: [{ name: "没有 id 的那一条" }, { id: "m1" }, "不是对象的那一条"],
      endpoints: { 写成了对象: true },
    });

    expect(config.models.map((model) => model.id)).toEqual(["m1"]);
    expect(config.endpoints).toEqual([]);
    expect(config.imageModels).toEqual([]);
  });

  it("最外层不是一份「键 → 值」的表：向上抛，不糊一份空配置", () => {
    expect(() => parseConfigDocument("{}")).toThrow(/不是一份配置文档/);
    expect(() => parseConfigDocument(null)).toThrow(/不是一份配置文档/);
    expect(() => parseConfigDocument([{ id: "m1" }])).toThrow(/不是一份配置文档/);
  });

  it("条目里没写的那几格就是 undefined（不替用户补默认值）", () => {
    const config = parseConfigDocument({ models: [{ id: "m1" }], endpoints: [], imageModels: [] });

    expect(config.models[0]?.name).toBeUndefined();
    expect(config.models[0]?.vision).toBeUndefined();
  });
});

describe("declarationOf / acceptsImages（能不能收图）", () => {
  it("写了 `vision: true` 才算能收图", () => {
    expect(acceptsImages(declarationOf({ id: "m1", vision: true }))).toBe(true);
  });

  it("没写 `vision`、或者写成别的值：不算能收图（判据就是 `=== true`）", () => {
    expect(acceptsImages(declarationOf({ id: "m1" }))).toBe(false);
    expect(acceptsImages(declarationOf({ id: "m1", vision: false }))).toBe(false);
  });

  it("就算能收图，`text` 那一格也一直在（模型至少收文字）", () => {
    expect(declarationOf({ id: "m1", vision: true }).input).toEqual(["text", "image"]);
    expect(declarationOf({ id: "m1" }).input).toEqual(["text"]);
  });
});
