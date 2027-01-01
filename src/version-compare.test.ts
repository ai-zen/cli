import { describe, expect, it } from "vitest";
import { compareVersions, pickNewest } from "./version-compare.js";

describe("compareVersions", () => {
  it("核心段按数值比，不是字典序", () => {
    expect(compareVersions("0.9.0", "1.0.0-alpha.23")).toBeLessThan(0);
    expect(compareVersions("1.10.0", "1.9.0")).toBeGreaterThan(0);
  });

  it("预发布版小于同号正式版", () => {
    expect(compareVersions("1.0.0-alpha.23", "1.0.0")).toBeLessThan(0);
    expect(compareVersions("1.0.0", "1.0.0-alpha.23")).toBeGreaterThan(0);
  });

  it("预发布标识：数字比数值、数字小于非数字、标识少的更小", () => {
    expect(compareVersions("1.0.0-alpha.9", "1.0.0-alpha.23")).toBeLessThan(0);
    expect(compareVersions("1.0.0-alpha", "1.0.0-alpha.1")).toBeLessThan(0);
    expect(compareVersions("1.0.0-1", "1.0.0-alpha")).toBeLessThan(0);
    expect(compareVersions("1.0.0-alpha", "1.0.0-beta")).toBeLessThan(0);
  });

  it("相同（含构建元数据差异）返回 0", () => {
    expect(compareVersions("1.0.0-alpha.23", "1.0.0-alpha.23")).toBe(0);
    expect(compareVersions("1.0.0+a", "1.0.0+b")).toBe(0);
  });

  it("忽略 v 前缀与构建元数据", () => {
    expect(compareVersions("v1.2.3+build.7", "1.2.3")).toBe(0);
    expect(compareVersions("1.2.3-alpha+exp.sha.5114f85", "1.2.3-alpha")).toBe(0);
  });

  it("畸形输入返回 null（不抛错）", () => {
    expect(compareVersions("1.0.0", "nope")).toBeNull();
    expect(compareVersions("", "1.2.3")).toBeNull();
    expect(compareVersions("1.x.3", "1.2.3")).toBeNull();
  });
});

describe("pickNewest", () => {
  it("alpha 比 latest 新时选 alpha（发布常态）", () => {
    expect(pickNewest(["0.9.0", "1.0.0-alpha.23"])).toBe("1.0.0-alpha.23");
  });

  it("正式版追上之后反过来选正式版", () => {
    expect(pickNewest(["1.0.0", "1.0.0-alpha.23"])).toBe("1.0.0");
    expect(pickNewest(["9.9.9", "1.0.0-alpha.23"])).toBe("9.9.9");
  });

  it("全部 tag 指向同一个版本时选那一个（不因为「都一样」返回空）", () => {
    expect(pickNewest(["1.2.3", "1.2.3", "1.2.3"])).toBe("1.2.3");
  });

  it("畸形版本串跳过，剩下的照挑（不抛错）", () => {
    expect(pickNewest(["nope", "1.0.0", "1.x.0", ""])).toBe("1.0.0");
  });

  it("一条都不合法 / 一条都没有：返回 undefined（调用方报「查不到」）", () => {
    expect(pickNewest(["nope", "latest"])).toBeUndefined();
    expect(pickNewest([])).toBeUndefined();
  });
});
