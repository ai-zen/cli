import { describe, expect, it } from "vitest";
import { preferencesOf, readConfig, readViewMode, type ConfigClient } from "./settings.js";
import { appliedRows, settingRows } from "./test-support/settings.js";

const ROWS = settingRows();

describe("preferencesOf：settings.get 那张表 → 十二格", () => {
  it("读得出一整份十二格：每一格取的是那一行的 value", () => {
    const rows = settingRows({
      language: "zh",
      auto_title: false,
      max_tool_output: 4096,
      aborted_strategy: "drop",
      default_agent: "writer",
      default_model: "m1",
      default_image_model: "img-1",
      default_migration_model: "m2",
      naming_model: "m3",
      view_mode: "brief",
      bell_on_idle: false,
    });

    expect(preferencesOf(rows)).toEqual({
      language: "zh",
      auto_title: false,
      max_tool_output: 4096,
      aborted_strategy: "drop",
      default_agent: "writer",
      default_model: "m1",
      default_image_model: "img-1",
      default_migration_model: "m2",
      naming_model: "m3",
      view_mode: "brief",
      bell_on_idle: false,
    });
  });

  it("取的是 value、不是 default（default 是另一档也照 value 读）", () => {
    const rows = ROWS.map((row) => ({ ...row, default: row.key === "language" ? "zh" : false }));

    expect(preferencesOf(rows).language).toBe("en");
    expect(preferencesOf(rows).auto_title).toBe(true);
  });

  it("五格默认项的「没指」是 null（正常状态，不是缺格）", () => {
    const prefs = preferencesOf(settingRows({ default_agent: null }));

    expect(prefs.default_model).toBeNull();
    expect(prefs.default_image_model).toBeNull();
    expect(prefs.default_migration_model).toBeNull();
    expect(prefs.naming_model).toBeNull();
    expect(prefs.default_agent).toBeNull();
  });

  it("空串按「没指」读（与宿主那一侧同一句判据）", () => {
    expect(preferencesOf(settingRows({ default_model: "" })).default_model).toBeNull();
  });

  it("宿主交回的表里缺了哪一格：那一格用缺省值，并点名说一句", () => {
    const rows = settingRows().filter((row) => row.key !== "max_tool_output");
    const warned: string[] = [];

    const prefs = preferencesOf(rows, (line) => void warned.push(line));

    expect(prefs.max_tool_output).toBe(32768);
    expect(warned.join("\n")).toContain("max_tool_output");
  });

  it("某一格的值不是它该有的那种：缺省值顶上，点名说一句，不抛", () => {
    const wrongType = settingRows().map((row) =>
      row.key === "auto_title" ? { ...row, value: "true" } : row,
    );
    const warned: string[] = [];

    expect(preferencesOf(wrongType, (line) => void warned.push(line)).auto_title).toBe(true);
    expect(warned.join("\n")).toContain("auto_title");
  });

  it("view_mode 那一格：缺行按 detailed；类型不对或值不在 detailed / brief 里也用 detailed，不抛", () => {
    const oldHost = settingRows().filter((row) => row.key !== "view_mode");
    expect(preferencesOf(oldHost).view_mode).toBe("detailed");
    const wrongType = settingRows().map((row) =>
      row.key === "view_mode" ? { ...row, value: 1 } : row,
    );
    expect(preferencesOf(wrongType).view_mode).toBe("detailed");
    expect(preferencesOf(settingRows({ view_mode: "nope" })).view_mode).toBe("detailed");
  });

  it("bell_on_idle 那一格：缺行按 true；值不是布尔也按 true，不抛", () => {
    const oldHost = settingRows().filter((row) => row.key !== "bell_on_idle");
    expect(preferencesOf(oldHost).bell_on_idle).toBe(true);
    expect(preferencesOf(settingRows({ bell_on_idle: false })).bell_on_idle).toBe(false);
    const wrongType = settingRows().map((row) =>
      row.key === "bell_on_idle" ? { ...row, value: 1 } : row,
    );
    expect(preferencesOf(wrongType).bell_on_idle).toBe(true);
  });

  it("宿主一行设置都没给（空表）：十二格全是缺省值，不抛", () => {
    const warned: string[] = [];

    const prefs = preferencesOf([], (line) => void warned.push(line));

    expect(prefs).toMatchObject({
      auto_title: true,
      max_tool_output: 32768,
      aborted_strategy: "keep",
      default_agent: null,
      default_model: null,
      view_mode: "detailed",
      bell_on_idle: true,
    });
    expect(warned.length).toBeGreaterThan(0);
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
              return { endpoints: [{ id: "ep", base_url: "https://x.test", api_key: "sk-1" }] };
            },
          },
        },
        text_models: {
          list: {
            query: async () => {
              asked.push("models.text_models.list");
              return { text_models: [{ id: "m1" }] };
            },
          },
        },
        image_models: {
          list: {
            query: async () => {
              asked.push("models.image_models.list");
              return { image_models: [] };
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
    const { client, asked } = fakeClient(settingRows({ language: "zh", default_model: "m1" }));

    const config = await readConfig(client);

    expect(asked.sort()).toEqual([
      "models.endpoints.list",
      "models.image_models.list",
      "models.text_models.list",
      "settings.get",
    ]);
    expect(config.models.map((model) => model.id)).toEqual(["m1"]);
    expect(config.endpoints.map((endpoint) => endpoint.id)).toEqual(["ep"]);
    expect(config.language).toBe("zh");
    expect(config.default_model).toBe("m1");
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

  it("清单那三条回来了、设置一行都没有：清单照用，偏好全是缺省（不把整份读搞失败）", async () => {
    const { client } = fakeClient();
    const half: ConfigClient = {
      ...client,
      settings: {
        get: {
          query: async () => ({ settings: [] as never[] }),
        },
      },
    };

    const config = await readConfig(half);

    expect(config.models.map((model) => model.id)).toEqual(["m1"]);
    expect(config.max_tool_output).toBe(32768);
    expect(config.view_mode).toBe("detailed");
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
            return { settings: settingRows({ view_mode: "brief" }) };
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
            settings: settingRows().filter((row) => row.key !== "view_mode"),
          }),
        },
      },
    };
    expect(await readViewMode(oldHost, (line) => warnings.push(line))).toBe("detailed");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("view_mode");

    const badValue = {
      settings: {
        get: {
          query: async () => ({ settings: settingRows({ view_mode: "nope" }) }),
        },
      },
    };
    expect(await readViewMode(badValue, (line) => warnings.push(line))).toBe("detailed");
    expect(warnings.join("\n")).toContain("view_mode");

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
    expect(next.find((row) => row.key === "auto_title")).toEqual(
      ROWS.find((row) => row.key === "auto_title"),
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
