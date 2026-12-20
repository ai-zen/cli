import { describe, expect, it } from "vitest";

import { spawnPlanOf } from "./npm.js";

describe("spawnPlanOf：Windows 上自己拼命令行", () => {
  it("参数含空格就加引号，命令行走 shell", () => {
    const plan = spawnPlanOf(
      "npx",
      ["--yes", "@ai-zen/agents-host@2.0.0-alpha.13", "--prefix", "C:\\Program Files\\nodejs"],
      true,
    );
    expect(plan).toEqual({
      command:
        'npx.cmd --yes @ai-zen/agents-host@2.0.0-alpha.13 --prefix "C:\\Program Files\\nodejs"',
      args: [],
      shell: true,
    });
  });

  it("普通参数原样，空串补一对引号，cmd 特殊字符也包起来", () => {
    expect(spawnPlanOf("npm", ["view", "@ai-zen/cli", "--json"], true).command).toBe(
      "npm.cmd view @ai-zen/cli --json",
    );
    expect(spawnPlanOf("npm", [""], true).command).toBe('npm.cmd ""');
    expect(spawnPlanOf("npm", ["a&b", "c|d", "e>f", "g^h"], true).command).toBe(
      'npm.cmd "a&b" "c|d" "e>f" "g^h"',
    );
  });

  it("参数内嵌引号按反斜杠规则转义，结尾反斜杠翻倍", () => {
    expect(spawnPlanOf("npm", ['say "hi"'], true).command).toBe('npm.cmd "say \\"hi\\""');
    expect(spawnPlanOf("npm", ["C:\\Program Files\\"], true).command).toBe(
      'npm.cmd "C:\\Program Files\\\\"',
    );
  });

  it("非 Windows：命令与参数原样交出去，不开 shell", () => {
    const args = ["view", "@ai-zen/cli", "dist-tags"];
    const plan = spawnPlanOf("npm", args, false);
    expect(plan.command).toBe("npm");
    expect(plan.args).toEqual(args);
    expect(plan.shell).toBe(false);
  });
});
