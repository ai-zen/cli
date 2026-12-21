import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathsFor } from "@ai-zen/agents-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  connectionFile,
  readConnection,
  resolveConnectPlan,
  saveConnection,
} from "./connect-plan.js";
import type { CliEnv } from "./env.js";

let env: CliEnv;
const dirs: string[] = [];
const warnings: string[] = [];
const warn = (line: string) => void warnings.push(line);

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), "aiz-plan-"));
  dirs.push(dir);
  env = { aiZenDir: dir };
  warnings.length = 0;
});

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function write(patch: Record<string, string>): void {
  mkdirSync(join(pathsFor(env.aiZenDir).generationDir, "cli"), { recursive: true });
  writeFileSync(connectionFile(env), JSON.stringify(patch), "utf-8");
}

function memory(): Record<string, string> {
  return JSON.parse(readFileSync(connectionFile(env), "utf-8"));
}

describe("读记住的那一台", () => {
  it("没记过：`null`（不报一句，也不是异常）", async () => {
    expect(await readConnection(env, warn)).toBeNull();
    expect(warnings).toEqual([]);
  });

  it("记着远端那一台 + 令牌：地址归一化，令牌跟着回来", async () => {
    write({
      mode: "remote",
      url: "https://ai-zen.example.com/ai-zen",
      rememberToken: "yes",
      token: "tok-1",
    });

    expect(await readConnection(env, warn)).toEqual({
      mode: "remote",
      url: "wss://ai-zen.example.com/ai-zen",
      rememberToken: true,
      token: "tok-1",
    });
  });

  it("说了「不记」：那一串令牌不回来（文件里有也不认）", async () => {
    write({
      mode: "remote",
      url: "wss://ai-zen.example.com",
      rememberToken: "no",
      token: "tok-old",
    });

    const stored = await readConnection(env, warn);
    expect(stored).toEqual({
      mode: "remote",
      url: "wss://ai-zen.example.com",
      rememberToken: false,
    });
  });

  it("记着本机：`{ mode: local }`", async () => {
    write({ mode: "local" });
    expect(await readConnection(env, warn)).toEqual({ mode: "local" });
  });

  it("认不出来（坏 JSON / 远端却没地址 / 地址读不出形状）：按没记过，并报一句", async () => {
    for (const content of [
      "{ 坏掉的 JSON",
      JSON.stringify({ mode: "remote" }),
      JSON.stringify({ mode: "remote", url: "ftp://x" }),
      JSON.stringify({ mode: "别的" }),
    ]) {
      warnings.length = 0;
      mkdirSync(join(pathsFor(env.aiZenDir).generationDir, "cli"), { recursive: true });
      writeFileSync(connectionFile(env), content, "utf-8");

      expect(await readConnection(env, warn), content).toBeNull();
      expect(warnings.join("\n"), content).toContain(connectionFile(env));
    }
  });
});

describe("写回那一份", () => {
  it("本机：远端那几格一并抹掉（不留下上一次那一台的地址与令牌）", async () => {
    write({
      mode: "remote",
      url: "wss://ai-zen.example.com",
      rememberToken: "yes",
      token: "tok-1",
    });

    await saveConnection(env, { mode: "local" }, false, warn);

    expect(memory()).toEqual({ mode: "local" });
  });

  it("远端 + 记住：地址、旗标与令牌都写下去", async () => {
    await saveConnection(
      env,
      { mode: "remote", url: "wss://ai-zen.example.com", token: "tok-1" },
      true,
      warn,
    );

    expect(memory()).toEqual({
      mode: "remote",
      url: "wss://ai-zen.example.com",
      rememberToken: "yes",
      token: "tok-1",
    });
  });

  it("远端 + 不记：记着的那一串令牌从文件里删掉（不是只把旗标改成 no）", async () => {
    write({
      mode: "remote",
      url: "wss://ai-zen.example.com",
      rememberToken: "yes",
      token: "tok-1",
    });

    await saveConnection(
      env,
      { mode: "remote", url: "wss://ai-zen.example.com", token: "tok-2" },
      false,
      warn,
    );

    const written = memory();
    expect(written["token"]).toBeUndefined();
    expect(written["rememberToken"]).toBe("no");
    expect(written["url"]).toBe("wss://ai-zen.example.com");
  });

  it("别的键原样留着（这份文件里还记着别的事时不许被覆盖掉）", async () => {
    write({ mode: "local", 别的客户端记的: "留着" });

    await saveConnection(env, { mode: "local" }, false, warn);

    expect(memory()).toEqual({ mode: "local", 别的客户端记的: "留着" });
  });

  it("文件读不出来就不写回（写下去等于拿一张空表覆盖它）", async () => {
    mkdirSync(join(pathsFor(env.aiZenDir).generationDir, "cli"), { recursive: true });
    writeFileSync(connectionFile(env), "{ 坏掉的 JSON", "utf-8");

    await saveConnection(env, { mode: "local" }, false, warn);

    expect(readFileSync(connectionFile(env), "utf-8")).toBe("{ 坏掉的 JSON");
    expect(warnings.join("\n")).toContain("connection.json");
  });
});

describe("这一趟连哪儿：显式 > 记住的 > 本机", () => {
  it("什么都没给、也没记过：本机", async () => {
    expect(await resolveConnectPlan(env, warn)).toEqual({ mode: "local" });
  });

  it("记住的是远端：那一台 + 记住的令牌", async () => {
    write({
      mode: "remote",
      url: "wss://ai-zen.example.com",
      rememberToken: "yes",
      token: "tok-1",
    });

    expect(await resolveConnectPlan(env, warn)).toEqual({
      mode: "remote",
      url: "wss://ai-zen.example.com",
      token: "tok-1",
    });
  });

  it("记住的是本机：就是本机（记住的 `local` 与「没记过」在这一层是同一件事）", async () => {
    write({ mode: "local" });
    expect(await resolveConnectPlan(env, warn)).toEqual({ mode: "local" });
  });

  it("`--server` 压过记住的那一台；令牌取 `AI_ZEN_SERVER_TOKEN`", async () => {
    write({
      mode: "remote",
      url: "wss://remembered.example.com",
      rememberToken: "yes",
      token: "tok-old",
    });

    expect(
      await resolveConnectPlan(
        { ...env, serverUrl: "wss://explicit.example.com", serverToken: "tok-env" },
        warn,
      ),
    ).toEqual({ mode: "remote", url: "wss://explicit.example.com", token: "tok-env" });
  });

  it("`--server` 给了却没给令牌：令牌那一格就是空（回环地址会回落到本机那一串，判据在 `openHost`）", async () => {
    expect(await resolveConnectPlan({ ...env, serverUrl: "127.0.0.1:8790" }, warn)).toEqual({
      mode: "remote",
      url: "ws://127.0.0.1:8790",
    });
  });
});
