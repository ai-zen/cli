import { describe, expect, it } from "vitest";
import { acceptsImages, parseConfigDocument } from "./config.js";

describe("parseConfigDocument", () => {
  it("读得出一整份清单：三个列表各归各位", () => {
    const config = parseConfigDocument({
      endpoints: [{ id: "ep", name: "主端点", base_url: "https://x.test", api_key: "sk-1" }],
      models: [{ id: "m1", name: "模型一", endpoint_id: "ep", vision: true }],
      image_models: [{ id: "img-1", model_name: "img" }],
      default_model: "m1",
      default_agent: "default",
      auto_title: false,
      max_tool_output: 16384,
    });

    expect(config.endpoints.map((endpoint) => endpoint.id)).toEqual(["ep"]);
    expect(config.models.map((model) => model.id)).toEqual(["m1"]);
    expect(config.image_models.map((model) => model.id)).toEqual(["img-1"]);
    expect(Object.keys(config).sort()).toEqual(["endpoints", "image_models", "models"]);
  });

  it("缺 `id` 的条目跳过、列表不是数组当空表（与宿主读那两份名单时的取舍相同）", () => {
    const config = parseConfigDocument({
      models: [{ name: "没有 id 的那一条" }, { id: "m1" }, "不是对象的那一条"],
      endpoints: { 写成了对象: true },
    });

    expect(config.models.map((model) => model.id)).toEqual(["m1"]);
    expect(config.endpoints).toEqual([]);
    expect(config.image_models).toEqual([]);
  });

  it("最外层不是一份「键 → 值」的表：向上抛，不糊一份空配置", () => {
    expect(() => parseConfigDocument("{}")).toThrow(/did not return a config document/);
    expect(() => parseConfigDocument(null)).toThrow(/did not return a config document/);
    expect(() => parseConfigDocument([{ id: "m1" }])).toThrow(/did not return a config document/);
  });

  it("条目里没写的那几格就是 undefined（不替用户补默认值）", () => {
    const config = parseConfigDocument({ models: [{ id: "m1" }], endpoints: [], image_models: [] });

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
