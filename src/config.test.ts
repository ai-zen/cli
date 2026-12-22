import { describe, expect, it } from "vitest";
import { acceptsImages, parseConfigDocument } from "./config.js";

describe("parseConfigDocument", () => {
  it("读得出一整份清单：三个列表各归各位", () => {
    const config = parseConfigDocument({
      endpoints: [{ id: "ep", name: "主端点", baseUrl: "https://x.test", apiKey: "sk-1" }],
      models: [{ id: "m1", name: "模型一", endpointId: "ep", vision: true }],
      imageModels: [{ id: "img-1", modelName: "img" }],
      defaultModel: "m1",
      defaultAgent: "default",
      autoTitle: false,
      maxToolOutput: 16384,
    });

    expect(config.endpoints.map((endpoint) => endpoint.id)).toEqual(["ep"]);
    expect(config.models.map((model) => model.id)).toEqual(["m1"]);
    expect(config.imageModels.map((model) => model.id)).toEqual(["img-1"]);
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
    expect(() => parseConfigDocument("{}")).toThrow(/did not return a config document/);
    expect(() => parseConfigDocument(null)).toThrow(/did not return a config document/);
    expect(() => parseConfigDocument([{ id: "m1" }])).toThrow(/did not return a config document/);
  });

  it("条目里没写的那几格就是 undefined（不替用户补默认值）", () => {
    const config = parseConfigDocument({ models: [{ id: "m1" }], endpoints: [], imageModels: [] });

    expect(config.models[0]?.name).toBeUndefined();
    expect(config.models[0]?.vision).toBeUndefined();
  });
});

describe("acceptsImages（能不能收图）", () => {
  it("写了 `vision: true` 才算能收图", () => {
    expect(acceptsImages({ id: "m1", vision: true })).toBe(true);
  });

  it("没写 `vision`、或者写成别的值：不算能收图（判据就是 `=== true`）", () => {
    expect(acceptsImages({ id: "m1" })).toBe(false);
    expect(acceptsImages({ id: "m1", vision: false })).toBe(false);
  });
});
