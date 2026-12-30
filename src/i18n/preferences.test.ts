import { describe, it, expect, afterEach, afterAll, beforeEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_LOCALE, getLocale, setLocale } from "./index.js";
import {
  initLocale,
  initPreferences,
  persistLocale,
  persistTheme,
  readPreferences,
  syncLocaleToHost,
  writePreferences,
} from "./preferences.js";

const tempDirs: string[] = [];

function tmpPrefs(): string {
  const dir = mkdtempSync(join(tmpdir(), "aiz-prefs-"));
  tempDirs.push(dir);
  return join(dir, "preferences.json");
}

afterEach(() => setLocale(DEFAULT_LOCALE));

const warnings: string[] = [];

const logger = (line: string): void => void warnings.push(line);

beforeEach(() => {
  warnings.length = 0;
});

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

describe("readPreferences", () => {
  it("文件不存在 → 空偏好（第一次启动）", async () => {
    expect(await readPreferences(logger, tmpPrefs())).toEqual({});
  });

  it("损坏的 JSON → 空偏好，不抛错", async () => {
    const file = tmpPrefs();
    writeFileSync(file, "{ not json");
    expect(await readPreferences(logger, file)).toEqual({});
  });

  it("非法 language 值被忽略（当作没设置）", async () => {
    const file = tmpPrefs();
    writeFileSync(file, JSON.stringify({ language: "fr" }));
    expect(await readPreferences(logger, file)).toEqual({});
  });

  it("合法值原样读出", async () => {
    const file = tmpPrefs();
    writeFileSync(file, JSON.stringify({ language: "zh" }));
    expect(await readPreferences(logger, file)).toEqual({ language: "zh" });
  });

  it("合法 theme 原样读出；非法 theme 当作没设置", async () => {
    const file = tmpPrefs();
    writeFileSync(file, JSON.stringify({ language: "zh", theme: "light" }));
    expect(await readPreferences(logger, file)).toEqual({ language: "zh", theme: "light" });

    const bad = tmpPrefs();
    writeFileSync(bad, JSON.stringify({ language: "en", theme: "solarized" }));
    expect(await readPreferences(logger, bad)).toEqual({ language: "en" });
  });
});

describe("writePreferences / persistLocale", () => {
  it("写入后可读回，且文件是合法 JSON", async () => {
    const file = tmpPrefs();
    await writePreferences({ language: "en" }, logger, file);
    expect(JSON.parse(readFileSync(file, "utf-8"))).toEqual({ language: "en" });
    expect(await readPreferences(logger, file)).toEqual({ language: "en" });
  });

  it("persistLocale 同时改内存并落盘", async () => {
    const file = tmpPrefs();
    await persistLocale("zh", logger, file);
    expect(getLocale()).toBe("zh");
    expect(await readPreferences(logger, file)).toEqual({ language: "zh" });
  });

  it("父目录不存在时自动创建", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aiz-prefs-"));
    const file = join(dir, "nested", "deep", "preferences.json");
    await writePreferences({ language: "zh" }, logger, file);
    expect(await readPreferences(logger, file)).toEqual({ language: "zh" });
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("initLocale", () => {
  it("有偏好时用偏好，不改写文件", async () => {
    const file = tmpPrefs();
    writeFileSync(file, JSON.stringify({ language: "zh" }));
    expect(await initLocale(logger, file)).toBe("zh");
    expect(getLocale()).toBe("zh");
    expect(await readPreferences(logger, file)).toEqual({ language: "zh" });
  });

  it("无偏好时按系统语言识别，并把结果落盘（只识别一次）", async () => {
    const file = tmpPrefs();
    const locale = await initLocale(logger, file);
    expect(await readPreferences(logger, file)).toEqual({ language: locale });
    expect(getLocale()).toBe(locale);
  });
});

describe("主题偏好", () => {
  it("persistTheme 写入 theme 且保留已有 language；persistLocale 也保留 theme", async () => {
    const file = tmpPrefs();
    await writePreferences({ language: "zh" }, logger, file);

    await persistTheme("light", logger, file);
    expect(await readPreferences(logger, file)).toEqual({ language: "zh", theme: "light" });

    await persistLocale("en", logger, file);
    expect(await readPreferences(logger, file)).toEqual({ language: "en", theme: "light" });
  });

  it("initPreferences：没写 theme 时默认 auto，写了就按文件", async () => {
    const fresh = tmpPrefs();
    expect((await initPreferences(logger, fresh)).theme).toBe("auto");

    const file = tmpPrefs();
    writeFileSync(file, JSON.stringify({ language: "zh", theme: "dark" }));
    expect(await initPreferences(logger, file)).toEqual({ language: "zh", theme: "dark" });
  });
});

describe("偏好文件读不出来 / 写不进去", () => {
  it("损坏的 JSON：报一句，按「没设置」继续，且那份文件一个字节都没动", async () => {
    const file = tmpPrefs();
    writeFileSync(file, "{ not json", "utf-8");

    const locale = await initLocale(logger, file);

    expect(warnings.join("\n")).toContain(file);
    expect(readFileSync(file, "utf-8")).toBe("{ not json");
    expect(getLocale()).toBe(locale);
  });

  it("写不进去时报一句（不然重启后语言变回去，用户以为是自己记错了）", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aiz-prefs-"));
    tempDirs.push(dir);
    const blocker = join(dir, "blocker");
    writeFileSync(blocker, "x", "utf-8");

    await persistLocale("zh", logger, join(blocker, "preferences.json"));

    expect(warnings.join("\n")).toContain("preferences.json");
  });
});

describe("syncLocaleToHost（连上之后，把本机语言同步给宿主）", () => {
  function hostOf(language: string | undefined) {
    const written: string[] = [];
    return {
      written,
      source: {
        read: async () => language,
        write: async (locale: string) => void written.push(locale),
      },
    };
  }

  it("宿主与界面不同：把本机语言写过去（方向只有客户端 → 宿主）", async () => {
    setLocale("zh");
    const host = hostOf("en");

    await syncLocaleToHost(host.source, logger);

    expect(host.written).toEqual(["zh"]);
    expect(getLocale()).toBe("zh");
  });

  it("宿主没有这一格：也写过去（老配置里没有 language 的正常路径）", async () => {
    setLocale("zh");
    const host = hostOf(undefined);

    await syncLocaleToHost(host.source, logger);

    expect(host.written).toEqual(["zh"]);
  });

  it("已经一致：一次写都不发", async () => {
    setLocale("en");
    const host = hostOf("en");

    await syncLocaleToHost(host.source, logger);

    expect(host.written).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("读不到宿主那一格：报一句，什么都不写，界面照旧", async () => {
    setLocale("zh");
    await syncLocaleToHost(
      {
        read: async () => {
          throw new Error("连不上");
        },
        write: async () => {},
      },
      logger,
    );

    expect(getLocale()).toBe("zh");
    expect(warnings.join("\n")).toContain("连不上");
  });

  it("写不进去：报一句；界面语言不受影响", async () => {
    setLocale("zh");
    await syncLocaleToHost(
      {
        read: async () => "en",
        write: async () => {
          throw new Error("写不进去");
        },
      },
      logger,
    );

    expect(getLocale()).toBe("zh");
    expect(warnings.join("\n")).toContain("写不进去");
  });
});
