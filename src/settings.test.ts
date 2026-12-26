import { describe, expect, it } from "vitest";
import { preferencesOf, readConfig, readViewMode, type ConfigClient } from "./settings.js";
import { appliedRows, settingRows } from "./test-support/settings.js";

const ROWS = settingRows();

describe("preferencesOf：settings.get 那张表 → 十二格", () => {
  it("读得出一整份十二格：每一格取的是那一行的 value", () => {
    const rows = settingRows({
      language: "zh",
      autoTitle: false,
      maxToolOutput: 4096,
      abortedStrategy: "drop",
      defaultAgent: "writer",
      defaultModel: "m1",
      defaultImageModel: "img-1",
      defaultMigrationModel: "m2",
      namingModel: "m3",
      viewMode: "brief",
      bellOnIdle: false,
    });

    expect(preferencesOf(rows)).toEqual({
      language: "zh",
      autoTitle: false,
      maxToolOutput: 4096,
      abortedStrategy: "drop",
      defaultAgent: "writer",
      defaultModel: "m1",
      defaultImageModel: "img-1",
      defaultMigrationModel: "m2",
      namingModel: "m3",
      viewMode: "brief",
      bellOnIdle: false,
    });
  });

  it("取的是 value、不是 default（default 是另一档也照 value 读）", () => {
    const rows = ROWS.map((row) => ({ ...row, default: row.key === "language" ? "zh" : false }));

    expect(preferencesOf(rows).language).toBe("en");
    expect(preferencesOf(rows).autoTitle).toBe(true);
  });

  it("五格默认项的「没指」是 null（正常状态，不是缺格）", () => {
    const prefs = preferencesOf(settingRows({ defaultAgent: null }));

    expect(prefs.defaultModel).toBeNull();
    expect(prefs.defaultImageModel).toBeNull();
    expect(prefs.defaultMigrationModel).toBeNull();
    expect(prefs.namingModel).toBeNull();
    expect(prefs.defaultAgent).toBeNull();
  });

  it("空串按「没指」读（与宿主那一侧同一句判据）", () => {
    expect(preferencesOf(settingRows({ defaultModel: "" })).defaultModel).toBeNull();
  });

  it("宿主交回的表里缺了哪一格：点名是哪一格，不兜一个默认", () => {
    const rows = settingRows().filter((row) => row.key !== "maxToolOutput");

    expect(() => preferencesOf(rows)).toThrow(/maxToolOutput/);
  });

  it("某一格的值不是它该有的那种：点名是哪一格，不当场取默认", () => {
    const wrongType = settingRows().map((row) =>
      row.key === "autoTitle" ? { ...row, value: "true" } : row,
    );

    expect(() => preferencesOf(wrongType)).toThrow(/autoTitle/);
  });

  it("viewMode 那一格：旧宿主没这一行按 detailed 读；类型不对或值不在 detailed / brief 里仍点名抛", () => {
    const oldHost = settingRows().filter((row) => row.key !== "viewMode");
    expect(preferencesOf(oldHost).viewMode).toBe("detailed");
    const wrongType = settingRows().map((row) =>
      row.key === "viewMode" ? { ...row, value: 1 } : row,
    );
    expect(() => preferencesOf(wrongType)).toThrow(/viewMode/);
    expect(() => preferencesOf(settingRows({ viewMode: "nope" }))).toThrow(/viewMode/);
  });

  it("bellOnIdle 那一格：旧宿主没这一行按 true 读；值不是布尔仍点名抛", () => {
    const oldHost = settingRows().filter((row) => row.key !== "bellOnIdle");
    expect(preferencesOf(oldHost).bellOnIdle).toBe(true);
    expect(preferencesOf(settingRows({ bellOnIdle: false })).bellOnIdle).toBe(false);
    const wrongType = settingRows().map((row) =>
      row.key === "bellOnIdle" ? { ...row, value: 1 } : row,
    );
    expect(() => preferencesOf(wrongType)).toThrow(/bellOnIdle/);
  });
});

describe("readConfig：三条清单各问一条、偏好问 settings.get，拼一份", () => {
  function fakeClient(rows = ROWS): { client: ConfigClient; asked: string[] } {
    const asked: string[] = [];
    const client: ConfigClient = {
      models: {
        endpoints: {
          list: {
            query: async () => {
              asked.push("models.endpoints.list");
              return { endpoints: [{ id: "ep", baseUrl: "https://x.test", apiKey: "sk-1" }] };
            },
          },
        },
        textModels: {
          list: {
            query: async () => {
              asked.push("models.textModels.list");
              return { textModels: [{ id: "m1" }] };
            },
          },
        },
        imageModels: {
          list: {
            query: async () => {
              asked.push("models.imageModels.list");
              return { imageModels: [] };
            },
          },
        },
      },
      settings: {
        get: {
          query: async () => {
            asked.push("settings.get");
            return { settings: rows };
          },
        },
      },
    };
    return { client, asked };
  }

  it("三条清单各问一条、偏好问 settings 那条，拼出来的一份既有清单又有偏好", async () => {
    const { client, asked } = fakeClient(settingRows({ language: "zh", defaultModel: "m1" }));

    const config = await readConfig(client);

    expect(asked.sort()).toEqual([
      "models.endpoints.list",
      "models.imageModels.list",
      "models.textModels.list",
      "settings.get",
    ]);
    expect(config.models.map((model) => model.id)).toEqual(["m1"]);
    expect(config.endpoints.map((endpoint) => endpoint.id)).toEqual(["ep"]);
    expect(config.language).toBe("zh");
    expect(config.defaultModel).toBe("m1");
  });

  it("两条都失败时那一次读就失败：不交一份半份配置出去", async () => {
    const { client } = fakeClient();
    const failing: ConfigClient = {
      ...client,
      settings: {
        get: {
          query: async () => {
            throw new Error("宿主没有这一条过程");
          },
        },
      },
    };

    await expect(readConfig(failing)).rejects.toThrow(/宿主没有这一条过程/);
  });

  it("清单那三条回来了、偏好那条没回来：整份读失败（不拿一份只有清单的半份顶上）", async () => {
    const { client } = fakeClient();
    const half: ConfigClient = {
      ...client,
      settings: {
        get: {
          query: async () => ({ settings: [] as never[] }),
        },
      },
    };

    await expect(readConfig(half)).rejects.toThrow(/language/);
  });
});

describe("readViewMode：启动时读宿主那一格，读不到落回 detailed", () => {
  it("读到 brief / detailed 就照它打开", async () => {
    const asked: string[] = [];
    const client = {
      settings: {
        get: {
          query: async () => {
            asked.push("settings.get");
            return { settings: settingRows({ viewMode: "brief" }) };
          },
        },
      },
    };
    expect(await readViewMode(client, () => {})).toBe("brief");
    expect(asked).toEqual(["settings.get"]);
  });

  it("宿主旧了没这一格：静默按 detailed（不抛也不记话）；值非法 / 请求失败：记一句并落回 detailed", async () => {
    const warnings: string[] = [];
    const oldHost = {
      settings: {
        get: {
          query: async () => ({
            settings: settingRows().filter((row) => row.key !== "viewMode"),
          }),
        },
      },
    };
    expect(await readViewMode(oldHost, (line) => warnings.push(line))).toBe("detailed");
    expect(warnings).toEqual([]);

    const badValue = {
      settings: {
        get: {
          query: async () => ({ settings: settingRows({ viewMode: "nope" }) }),
        },
      },
    };
    expect(await readViewMode(badValue, (line) => warnings.push(line))).toBe("detailed");
    expect(warnings.join("\n")).toContain("viewMode");

    warnings.length = 0;
    const failing = {
      settings: {
        get: {
          query: async () => {
            throw new Error("宿主没答这一条");
          },
        },
      },
    };
    expect(await readViewMode(failing, (line) => warnings.push(line))).toBe("detailed");
    expect(warnings.join("\n")).toContain("宿主没答这一条");
  });
});

describe("一格的写与恢复默认（台面那一份 helper）", () => {
  it("写一格：只有那一行的 value 变，default 与别的行不动", () => {
    const next = appliedRows(ROWS, "language", "zh");

    expect(next.find((row) => row.key === "language")).toMatchObject({
      key: "language",
      value: "zh",
      default: "en",
    });
    expect(next.find((row) => row.key === "autoTitle")).toEqual(
      ROWS.find((row) => row.key === "autoTitle"),
    );
  });

  it("给 null = 恢复默认：那一行回到它的 default（不是写一个默认值进去）", () => {
    const written = appliedRows(ROWS, "language", "zh");
    const reset = appliedRows(written, "language", null);

    expect(reset.find((row) => row.key === "language")?.value).toBe(
      ROWS.find((row) => row.key === "language")?.default,
    );
  });
});
