import { afterEach, describe, it, expect, beforeEach } from "vitest";
import {
  COMMAND_GROUPS,
  COMMAND_REGISTRY,
  canonicalCommandName,
  commandBlocksInput,
  commandNeedsIdle,
  findCommand,
  getCommandHelp,
  getCommandHints,
  matchCommandHints,
  parseCommandArgs,
  parseCommandInput,
} from "./registry.js";
import { DEFAULT_LOCALE, setLocale, t } from "../i18n/index.js";

beforeEach(() => setLocale("zh"));
afterEach(() => setLocale(DEFAULT_LOCALE));

describe("会话命令元数据", () => {
  it("展示条目折叠别名（exit/quit 折叠为一条），且 exit 置于末尾", () => {
    const hints = getCommandHints();
    expect([hints[0]!.name, ...hints[0]!.aliases]).toEqual(["new"]);
    expect(hints[hints.length - 1]).toEqual({
      name: "exit",
      aliases: ["quit"],
      label: "/exit /quit",
      description: "退出程序（不关闭宿主）",
    });
  });

  it("忙时禁用的恰好是那五条，会话的新建与切换一个都不禁", () => {
    expect(COMMAND_REGISTRY.filter((command) => command.needsIdle).map((c) => c.name)).toEqual([
      "back",
      "model",
      "think",
      "handoff",
      "migrate",
    ]);
    for (const name of [
      "new",
      "load",
      "sessions",
      "ws",
      "clear",
      "free",
      "low",
      "agent",
      "config",
    ]) {
      expect(commandNeedsIdle(name), `${name} 不该被忙闲拦住`).toBe(false);
    }
    expect(commandNeedsIdle("revert")).toBe(true);
    expect(commandNeedsIdle("effort")).toBe(true);
  });

  it("菜单提示带着「处理中不可用」这一位（与入口那道门同一个判据）", () => {
    const byName = new Map(getCommandHints().map((hint) => [hint.name, hint]));
    expect(byName.get("back")?.needsIdle).toBe(true);
    expect(byName.get("new")?.needsIdle).toBeUndefined();
    expect(byName.get("exit")).toEqual({
      name: "exit",
      aliases: ["quit"],
      label: "/exit /quit",
      description: "退出程序（不关闭宿主）",
    });
  });

  it("每个命令均有非空说明", () => {
    for (const hint of getCommandHints()) {
      expect(hint.description.trim().length).toBeGreaterThan(0);
    }
  });

  it("命令说明跟随界面语言（key 存表、渲染时取词）", () => {
    setLocale("en");
    const exitHint = getCommandHints().at(-1)!;
    expect(exitHint.description).toBe("Quit the CLI (the host keeps running)");
    setLocale("zh");
    expect(getCommandHints().at(-1)!.description).toBe("退出程序（不关闭宿主）");
  });

  it("`/handoff` 与 `/migrate` 的说明各说各的：一个仅生成文档，一个换成新上下文", () => {
    for (const [locale, only, swap] of [
      ["zh", "仅生成", "新上下文"],
      ["en", "only", "new context"],
    ] as const) {
      setLocale(locale);
      const handoff = findCommand("handoff")!;
      const migrate = findCommand("migrate")!;
      expect(t(handoff.descriptionKey)).toContain(only);
      expect(t(migrate.descriptionKey)).toContain(swap);
      expect(t(handoff.descriptionKey)).not.toBe(t(migrate.descriptionKey));
    }
    setLocale("zh");
  });

  it("命令名与别名不重复（主名、别名各归一条）", () => {
    const names = COMMAND_REGISTRY.flatMap((command) => [command.name, ...(command.aliases ?? [])]);
    expect(new Set(names).size).toBe(names.length);
  });

  it("/save 是 /rename 的别名（改名这半还在，「保存会话」那半作废了）", () => {
    expect(canonicalCommandName("save")).toBe("rename");
    const mainNames = COMMAND_REGISTRY.map((command) => command.name);
    expect(mainNames).toContain("rename");
    expect(mainNames).not.toContain("save");
  });

  it("/search 不再注册（一阶段不做搜索）", () => {
    expect(COMMAND_REGISTRY.map((command) => command.name)).not.toContain("search");
    expect(canonicalCommandName("search")).toBeUndefined();
    expect(matchCommandHints("sea")).toEqual([]);
  });

  it("展示条目只带名字、别名、说明，外加「处理中不可用」那一格（只在需要时才出现）", () => {
    for (const hint of getCommandHints()) {
      expect(Object.keys(hint).sort()).toEqual(
        hint.needsIdle === true
          ? ["aliases", "description", "label", "name", "needsIdle"]
          : ["aliases", "description", "label", "name"],
      );
    }
  });

  it("/back 为主名、/revert 为别名（两种写法归一到同一处理器）", () => {
    expect(canonicalCommandName("back")).toBe("back");
    expect(canonicalCommandName("REVERT")).toBe("back");
    expect(findCommand("revert")?.name).toBe("back");
    expect(findCommand("revert")?.aliases).toEqual(["revert"]);
  });

  it("/brief 已注册：菜单里能前缀命中，切档不按忙闲拦", () => {
    expect(getCommandHints().map((hint) => hint.name)).toContain("brief");
    expect(canonicalCommandName("brief")).toBe("brief");
    expect(canonicalCommandName("BRIEF")).toBe("brief");
    expect(findCommand("brief")?.descriptionKey).toBe("cmd.brief.desc");
    expect(commandNeedsIdle("brief")).toBe(false);
    expect(matchCommandHints("bri")).toEqual([
      {
        name: "brief",
        aliases: [],
        label: "/brief",
        description: "切换简洁 / 详细模式",
      },
    ]);
    setLocale("en");
    expect(findCommand("brief")?.descriptionKey).toBe("cmd.brief.desc");
    expect(getCommandHints().find((hint) => hint.name === "brief")?.description).toBe(
      "Toggle brief / detailed mode",
    );
    setLocale("zh");
  });

  it("/free 挨着 /clear（拆成两条主名命令，一条命令一件事）", () => {
    const mainNames = COMMAND_REGISTRY.map((command) => command.name);
    expect(mainNames.indexOf("free")).toBe(mainNames.indexOf("clear") + 1);
    expect(canonicalCommandName("free")).toBe("free");
    expect(canonicalCommandName("FRE")).toBeUndefined();
    expect(findCommand("free")?.aliases).toBeUndefined();
    expect(findCommand("clear")?.descriptionKey).toBe("cmd.clear.desc");
    expect(findCommand("free")?.descriptionKey).toBe("cmd.free.desc");
  });

  it("/low 已注册：菜单里能前缀命中，发的是低优先级、不按忙闲拦", () => {
    expect(getCommandHints().map((hint) => hint.name)).toContain("low");
    expect(canonicalCommandName("low")).toBe("low");
    expect(canonicalCommandName("LOW")).toBe("low");
    expect(findCommand("low")?.descriptionKey).toBe("cmd.low.desc");
    expect(findCommand("low")?.aliases).toBeUndefined();
    expect(commandNeedsIdle("low")).toBe(false);
    expect(commandBlocksInput("low")).toBe(false);
    const mainNames = COMMAND_REGISTRY.map((command) => command.name);
    expect(mainNames.indexOf("low")).toBe(mainNames.indexOf("free") + 1);
    expect(mainNames.indexOf("free")).toBe(mainNames.indexOf("clear") + 1);
    expect(matchCommandHints("low")).toEqual([
      {
        name: "low",
        aliases: [],
        label: "/low",
        description: "以低优先级发送正文",
      },
    ]);
    setLocale("en");
    expect(findCommand("low")?.descriptionKey).toBe("cmd.low.desc");
    expect(getCommandHints().find((hint) => hint.name === "low")?.description).toBe(
      "Send the text as a low-priority message",
    );
    setLocale("zh");
  });

  it("/delete 已注册，且紧挨着 /shutdown（两条都是不可撤销的动作）", () => {
    const mainNames = COMMAND_REGISTRY.map((command) => command.name);
    expect(mainNames.indexOf("delete")).toBe(mainNames.indexOf("shutdown") - 1);
    expect(canonicalCommandName("DELETE")).toBe("delete");
    expect(findCommand("delete")?.descriptionKey).toBe("cmd.delete.desc");
    expect(matchCommandHints("del")).toEqual([
      {
        name: "delete-history",
        aliases: [],
        label: "/delete-history",
        description: "清理过期的历史会话（记录、消息与素材一并删除）",
      },
      {
        name: "delete",
        aliases: [],
        label: "/delete",
        description: "删除当前会话（消息与素材一并删除）",
      },
    ]);
    expect(findCommand("delete")?.aliases).toBeUndefined();
  });
});

describe("命令前缀匹配", () => {
  it("空关键词返回全部命令", () => {
    expect(matchCommandHints("")).toHaveLength(getCommandHints().length);
    expect(matchCommandHints("   ")).toHaveLength(getCommandHints().length);
  });

  it("按前缀过滤并保留说明", () => {
    expect(matchCommandHints("bac")).toEqual([
      {
        name: "back",
        aliases: ["revert"],
        label: "/back /revert",
        description: "撤回上一条消息并重新编辑发送",
        needsIdle: true,
      },
    ]);
    expect(matchCommandHints("rev")).toEqual(matchCommandHints("bac"));
  });

  it("别名同样参与匹配且大小写不敏感", () => {
    expect(matchCommandHints("Q").map((hint) => hint.label)).toEqual(["/exit /quit"]);
    expect(matchCommandHints("QUIT").map((hint) => hint.label)).toEqual(["/exit /quit"]);
  });

  it("无匹配时返回空数组", () => {
    expect(matchCommandHints("zzz")).toEqual([]);
  });

  it("/agent 已注册：能在菜单里前缀匹配到，且说明不是空的", () => {
    expect(matchCommandHints("age")).toEqual([
      {
        name: "agent",
        aliases: [],
        label: "/agent",
        description: "设置默认助手定义（仅影响新会话）",
      },
    ]);
    expect(canonicalCommandName("agent")).toBe("agent");
  });

  it("/pin 能被前缀命中，并带出说明", () => {
    expect(matchCommandHints("pi")).toEqual([
      {
        name: "pin",
        aliases: [],
        label: "/pin",
        description: "置顶或取消置顶当前会话",
      },
    ]);
    expect(canonicalCommandName("PIN")).toBe("pin");
  });

  it("/clear 与 /free 各带各的说明（清屏 / 清收信箱）", () => {
    expect(matchCommandHints("fre")).toEqual([
      { name: "free", aliases: [], label: "/free", description: "清空收件箱" },
    ]);
    const clear = matchCommandHints("clear")[0]!;
    expect(clear.label).toBe("/clear");
    expect(clear.description).not.toBe(matchCommandHints("fre")[0]!.description);
  });
});

describe("命令名解析与元数据", () => {
  it("canonicalCommandName 把别名归一到主名（大小写不敏感）", () => {
    expect(canonicalCommandName("think")).toBe("think");
    expect(canonicalCommandName("EFFORT")).toBe("think");
    expect(canonicalCommandName("quit")).toBe("exit");
    expect(canonicalCommandName("nope")).toBeUndefined();
  });

  it("parseCommandInput 拆出命令名与参数；只打一个 `/` 也算命令", () => {
    expect(parseCommandInput("/migrate")).toEqual({ name: "migrate", args: [] });
    expect(parseCommandInput("  /MIGRATE  self ")).toEqual({ name: "migrate", args: ["self"] });
    expect(parseCommandInput("/")).toEqual({ name: "", args: [] });
    expect(parseCommandInput("hello")).toBeNull();
    expect(parseCommandInput("")).toBeNull();
  });

  it("parseCommandArgs 与 parseCommandInput 的 args 同源（同一把尺子）", () => {
    for (const raw of ["/migrate", "/migrate self", "  /MIGRATE  self ", "/handoff", "/"]) {
      expect(parseCommandArgs(raw)).toEqual(parseCommandInput(raw)?.args ?? []);
    }
    expect(parseCommandArgs("/migrate summary extra")).toEqual(["summary", "extra"]);
  });

  it("blocksInput 只有「会调用模型」的命令为真（别名同样生效）", () => {
    expect(commandBlocksInput("migrate")).toBe(true);
    expect(commandBlocksInput("handoff")).toBe(true);
    expect(commandBlocksInput("MIGRATE")).toBe(true);
    expect(commandBlocksInput("help")).toBe(false);
    expect(commandBlocksInput("think")).toBe(false);
    expect(commandBlocksInput("nope")).toBe(false);
  });

  it("每个命令的主名都能在表里查到自己的元数据", () => {
    for (const command of COMMAND_REGISTRY) {
      expect(findCommand(command.name)?.name).toBe(command.name);
      for (const alias of command.aliases ?? []) {
        expect(findCommand(alias)?.name).toBe(command.name);
      }
    }
  });
});

describe("按宿主的模块快照露入口", () => {
  const names = (modules?: readonly string[]) => getCommandHints(modules).map((hint) => hint.name);

  it("不给快照（旧调用方、或还没拿到快照）就是全露 —— 不当成空数组", () => {
    const all = getCommandHints();
    expect(names(undefined).length).toBe(all.length);
    expect(names(undefined)).toEqual(names());
    for (const name of ["mcp", "handoff", "migrate", "upgrade"]) {
      expect(names(undefined)).toContain(name);
    }
  });

  it('给了快照就按它筛：`modules: ["mcp"]` 时 /mcp 在、/handoff 不在', () => {
    const visible = names(["mcp"]);
    expect(visible).toContain("mcp");
    expect(visible).not.toContain("handoff");
    expect(visible).not.toContain("migrate");
  });

  it("空快照（宿主上一颗模块都没装）：归模块的都不在；升级与关闭宿主不看宿主的自述", () => {
    const visible = names([]);
    for (const name of ["mcp", "handoff", "migrate"]) {
      expect(visible, `/${name} 归模块，宿主没装那一颗就不该露`).not.toContain(name);
    }
    for (const name of ["help", "new", "exit", "config", "reload", "upgrade", "shutdown"]) {
      expect(visible, `/${name} 是客户端自己的，不该跟着快照走`).toContain(name);
    }
  });

  it("前缀匹配过的是同一道筛（菜单里搜得到的那些也按快照）", () => {
    const withMcp = matchCommandHints("h", ["mcp"]).map((hint) => hint.name);
    expect(withMcp).toEqual(["help"]);
    expect(matchCommandHints("h", ["handoff"]).map((hint) => hint.name)).toEqual([
      "handoff",
      "help",
    ]);
    expect(matchCommandHints("", ["mcp"]).map((hint) => hint.name)).toEqual(names(["mcp"]));
  });

  it("名字解析一道都不筛（宿主没装那一颗时手敲 /handoff 仍认得出来）", () => {
    expect(canonicalCommandName("handoff")).toBe("handoff");
    expect(findCommand("mcp")?.name).toBe("mcp");
    expect(commandNeedsIdle("handoff")).toBe(true);
  });
});

describe("getCommandHelp：/help 用的完整条目", () => {
  it("每条都有分组，分组属于固定的四组，四组顺序固定", () => {
    const help = getCommandHelp();
    expect(new Set(help.map((entry) => entry.group))).toEqual(new Set(COMMAND_GROUPS));
    expect(COMMAND_GROUPS).toEqual(["session", "control", "config", "other"]);
    for (const entry of help) expect(entry.groupLabel.trim().length).toBeGreaterThan(0);
  });

  it("带参数的命令都写了用法，写了用法的命令都写了详细说明（中英都要）", () => {
    for (const locale of ["zh", "en"] as const) {
      setLocale(locale);
      for (const entry of getCommandHelp()) {
        if (entry.usage === undefined) continue;
        expect(entry.usage.trim().length, `${locale} ${entry.label} 的用法`).toBeGreaterThan(0);
        expect(entry.help?.trim().length ?? 0, `${locale} ${entry.label} 的说明`).toBeGreaterThan(
          0,
        );
      }
    }
    setLocale("zh");
  });

  it("用法与说明里的命令名仍是带斜杠的写法", () => {
    const help = new Map(getCommandHelp().map((entry) => [entry.name, entry]));
    expect(help.get("model")?.usage).toContain("模型 id");
    expect(help.get("model")?.help).toContain("模型 id");
    expect(help.get("help")?.help).toContain("/help model");
    expect(help.get("exit")?.usage).toBeUndefined();
  });

  it("归属：handoff 归运行控制，model 归配置与模型，kill 归会话", () => {
    const groups = new Map(getCommandHelp().map((entry) => [entry.name, entry.group]));
    expect(groups.get("handoff")).toBe("control");
    expect(groups.get("model")).toBe("config");
    expect(groups.get("kill")).toBe("session");
    expect(groups.get("version")).toBe("other");
  });
});
