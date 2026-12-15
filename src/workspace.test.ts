/**
 * `workspace.ts` 用例：进哪个项目，加上两份「上次用到哪」的记忆。
 *
 * 这一层要钉的是三件事，每一件都曾经是一个真实的错：
 *
 *   1. 本机这一台用当前目录（登记过就复用、没就登记），`cwd` 原样递上去 —— 在客户端做路径运算，
 *      同一个目录就会变成两个项目；
 *   2. 记忆文件里**别的键原样留着**（合并写回），读不出来就不写回 —— 写下去等于拿 `{}` 覆盖它；
 *   3. 读坏了按「没记过」继续（多选一次项目 / 开一段新的），但**不一声不吭**：那种缺陷不会红。
 *
 * 不用真宿主：这一层只把宿主的回执折成界面那几格、把一格写到盘上，起宿主只会把时间花在别人的用例上。
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathsFor } from "@ai-zen/agents-sdk/host";

import { DEFAULT_LOCALE, setLocale } from "./i18n/index.js";
import { useTempAiZenDir } from "./test-support/temp-dir.js";
import { fakeHost } from "./test-support/fake-connection.js";
import {
  enterWorkspace,
  listWorkspaces,
  recallSession,
  recallWorkspace,
  rememberSession,
  rememberWorkspace,
  useOrRegisterWorkspace,
  workspaceById,
  workspaceHint,
  workspaceHost,
} from "./workspace.js";
import type { WorkspaceHost, WorkspaceSnapshot } from "./workspace.js";

/** 本机那一台的格子（`local` 那个键是旧版留下的名字，老文件里记着的就是它） */
const LOCAL: WorkspaceHost = { local: true, key: "local" };

/** 一台远端宿主的那两格（键是它归一化过的地址） */
const REMOTE: WorkspaceHost = { local: false, key: "wss://ai-zen.example.com/ai-zen" };

/** 一个项目的样子（这一层折出来的那几格） */
function view(id: string, cwd: string, exists: boolean | null = true): WorkspaceSnapshot {
  return { id, name: id, folder: { cwd, exists } };
}

/** 宿主 `workspace.list` 那一行（`cwd` 是它那台机器上的路径） */
function row(id: string, cwd: string) {
  return { id, name: id, cwd, createdAt: 0 };
}

/** 一台只认 `workspace.*` 的假宿主 */
function fakeWorkspaceHost(
  handler: (procedure: string, params: unknown) => unknown = () => undefined,
) {
  return fakeHost({ reply: (procedure, params) => handler(procedure, params) });
}

const zen = useTempAiZenDir("aiz-workspace-");

/** 这一层报出去的话（记忆那几件事的日志出口 —— 从参数上递，不是进程级的全局日志器） */
const warnings: string[] = [];
const warn = (line: string) => void warnings.push(line);

beforeEach(() => {
  zen.pin();
  setLocale("zh");
  warnings.length = 0;
  // 两份记忆都是落盘的：每条用例从「本机什么都没记过」开始
  rmSync(pathsFor(zen.dir).cliDir, { recursive: true, force: true });
});

/**
 * 语言是模块级状态，而这一册跑在 `isolate: false` 的单进程里：锁了不还原，就把中文塞给下一个跑到的
 * 文件，之后断言「英文默认档」的那几个会随机变红。
 */
afterEach(() => setLocale(DEFAULT_LOCALE));

afterAll(() => {
  zen.cleanup();
});

/** 上次进的那个项目（`<aiZenDir>/cli/last-workspace.json`） */
function workspaceMemory(): Record<string, string> {
  try {
    return JSON.parse(readFileSync(join(pathsFor(zen.dir).cliDir, "last-workspace.json"), "utf-8"));
  } catch {
    return {};
  }
}

/** 上次打开的那一段（`<aiZenDir>/cli/last-session.json`） */
function sessionMemory(): Record<string, string> {
  try {
    return JSON.parse(readFileSync(join(pathsFor(zen.dir).cliDir, "last-session.json"), "utf-8"));
  } catch {
    return {};
  }
}

describe("useOrRegisterWorkspace：当前目录这条糖", () => {
  it("同一个目录已经登记过就复用它（不再登记一次）", async () => {
    const host = fakeWorkspaceHost((procedure) =>
      procedure === "workspace.list" ? [row("ws-1", "/work/proj")] : undefined,
    );

    const workspace = await useOrRegisterWorkspace(host.handles, "/work/proj");

    expect(workspace.id).toBe("ws-1");
    // `workspace.list` 这一版没有入参（旧的 `includeMissingFolders` 已退场）
    expect(host.calls).toEqual([{ procedure: "workspace.list", verb: "query", params: undefined }]);
  });

  it("没登记过就登记它（cwd 原样递上去，不在这里做路径运算）", async () => {
    const host = fakeWorkspaceHost((procedure) =>
      procedure === "workspace.list"
        ? [row("ws-other", "/elsewhere")]
        : { workspace: row("ws-new", "/srv/repo") },
    );

    const workspace = await useOrRegisterWorkspace(host.handles, "/srv/repo");

    expect(workspace?.id).toBe("ws-new");
    // 旧那一条叫 `workspace.create`，今天叫 `workspace.ensure`（入参同形）
    expect(host.procedures()).toEqual(["workspace.list", "workspace.ensure"]);
    // 宿主上的绝对路径在客户端这台机器上可能压根不存在 —— 一个字符都不许改
    expect(host.calls[1]?.params).toEqual({ cwd: "/srv/repo" });
  });

  it("listWorkspaces 原样转出宿主的回执（两行就是两行，折出来的只有那三格）", async () => {
    const host = fakeWorkspaceHost(() => [row("ws-1", "/a"), row("ws-2", "/b")]);

    expect(await listWorkspaces(host.handles)).toEqual([
      view("ws-1", "/a", null),
      { id: "ws-2", name: "ws-2", folder: { cwd: "/b", exists: null } },
    ]);
  });
});

describe("enterWorkspace：启动时进一个项目", () => {
  it("用当前目录，并把它记成「上次进的那个」", async () => {
    const host = fakeWorkspaceHost((procedure) =>
      procedure === "workspace.list" ? [] : { workspace: row("ws-new", "/work/proj") },
    );

    const workspace = await enterWorkspace({
      host: host.handles,
      workspaceHost: LOCAL,
      cwd: "/work/proj",
      warn,
    });

    expect(workspace?.id).toBe("ws-new");
    expect(host.procedures()).toEqual(["workspace.list", "workspace.ensure"]);
    // 本机那一格照旧版那个键（老文件里记着的就是它）
    expect(workspaceMemory()).toEqual({ local: "ws-new" });
  });

  it("宿主拒了（那不是一个现成的目录）：原话上抛，这一次没有项目可进", async () => {
    const host = fakeWorkspaceHost((procedure) =>
      procedure === "workspace.list" ? [] : new Error("交上来的路径不是一个现成的目录"),
    );

    await expect(
      enterWorkspace({ host: host.handles, workspaceHost: LOCAL, cwd: "/nope", warn }),
    ).rejects.toThrow("不是一个现成的目录");
    // 没进成就不该记下它：记了下次会往一个不存在的项目里开
    expect(workspaceMemory()).toEqual({});
  });
});

describe("last-workspace.json：一格一份记忆", () => {
  it("记着的是上一次写进去的那一个", async () => {
    await rememberWorkspace(LOCAL, "ws-local", warn);

    expect(workspaceMemory()).toEqual({ local: "ws-local" });
    expect(await recallWorkspace(LOCAL, warn)).toBe("ws-local");
  });

  it("别的键原样留着（老文件里按宿主分开记的那几格不许被覆盖掉）", async () => {
    const path = join(pathsFor(zen.dir).cliDir, "last-workspace.json");
    mkdirSync(pathsFor(zen.dir).cliDir, { recursive: true });
    writeFileSync(path, JSON.stringify({ "ws://10.0.0.5:8790": "ws-remote" }), "utf-8");

    await rememberWorkspace(LOCAL, "ws-local", warn);

    expect(workspaceMemory()).toEqual({ "ws://10.0.0.5:8790": "ws-remote", local: "ws-local" });
    expect(await recallWorkspace(LOCAL, warn)).toBe("ws-local");
  });

  it("没记过：`null`（不是异常，也不是空串）", async () => {
    expect(await recallWorkspace(LOCAL, warn)).toBeNull();
    expect(warnings).toEqual([]);
  });

  it("记的不是字符串：按「没记过」处理，下一次进入会写回一条干净的记忆", async () => {
    const path = join(pathsFor(zen.dir).cliDir, "last-workspace.json");
    mkdirSync(pathsFor(zen.dir).cliDir, { recursive: true });
    // 表本身读得出来（只是个值不是字符串）：不归 `broken`，所以照常能合并写回
    writeFileSync(path, JSON.stringify({ local: 42 }), "utf-8");

    expect(await recallWorkspace(LOCAL, warn)).toBeNull();

    await rememberWorkspace(LOCAL, "ws-fresh", warn);
    expect(await recallWorkspace(LOCAL, warn)).toBe("ws-fresh");
  });
});

describe("last-session.json：按项目分开记", () => {
  it("两个项目各记各的，互不串味", async () => {
    await rememberSession("ws-1", "sess-a", warn);
    await rememberSession("ws-2", "sess-b", warn);

    // 同一份文件里两个键，一个项目一格
    expect(sessionMemory()).toEqual({ "ws-1": "sess-a", "ws-2": "sess-b" });
    expect(await recallSession("ws-1", warn)).toBe("sess-a");
    expect(await recallSession("ws-2", warn)).toBe("sess-b");
  });

  it("没记过的项目读出来是 `null`（进程新起一次、这个项目还没聊过）", async () => {
    await rememberSession("ws-1", "sess-a", warn);
    expect(await recallSession("ws-2", warn)).toBeNull();
  });

  it("记着的会话 id 挪了位置：别的项目那一格原样留着", async () => {
    await rememberSession("ws-1", "sess-a", warn);
    await rememberSession("ws-1", "sess-b", warn);

    expect(await recallSession("ws-1", warn)).toBe("sess-b");
    expect(sessionMemory()).toEqual({ "ws-1": "sess-b" });
  });
});

describe("两份记忆：读不出来不是「没记过」", () => {
  /** 记忆文件路径（目录先建好） */
  const memoryPath = (name: "last-workspace.json" | "last-session.json") => {
    mkdirSync(pathsFor(zen.dir).cliDir, { recursive: true });
    return join(pathsFor(zen.dir).cliDir, name);
  };

  it("报一句，并按「没记过」继续（多选一次项目，而不是拦住启动）", async () => {
    const path = memoryPath("last-workspace.json");
    writeFileSync(path, JSON.stringify({ local: "ws-local" }), "utf-8");
    // 只给写权限：读必定 EACCES，而「写」本来是能成的
    chmodSync(path, 0o200);

    expect(await recallWorkspace(LOCAL, warn)).toBeNull();
    expect(warnings.join("\n")).toContain(path);

    chmodSync(path, 0o600);
  });

  it("绝对不写回：那份没读到的文件里，别的项目记着的那一段原样留着", async () => {
    const path = memoryPath("last-session.json");
    writeFileSync(path, JSON.stringify({ "ws-other": "sess-keep" }), "utf-8");
    chmodSync(path, 0o200);

    // 读不出来 → 不写。写下去的话，合并的底子是空的，别的项目那一格当场没了
    await rememberSession("ws-1", "sess-new", warn);

    chmodSync(path, 0o600);
    expect(JSON.parse(readFileSync(path, "utf-8"))).toEqual({ "ws-other": "sess-keep" });
    // 也不许一声不吭
    expect(warnings.join("\n")).toContain(path);
  });

  it("写不进去时说一句（那半句后果由写的那一处给）", async () => {
    // `cli/` 只给读+进：读那份不存在的记忆是 ENOENT（正常的第一次用），而写进去是 EACCES
    const dir = pathsFor(zen.dir).cliDir;
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o500);

    await rememberWorkspace(LOCAL, "ws-local", warn);

    chmodSync(dir, 0o700);
    expect(warnings.join("\n")).toContain("last-workspace.json");
    expect(warnings.join("\n")).toContain("重新选一次工作区");
  });

  it("不是「键 → 值」的表（数组 / 标量）与坏 JSON 同一个结局：报一句 + 不写回", async () => {
    const path = memoryPath("last-workspace.json");

    for (const content of ["{ 坏掉的 JSON", "[]", '"text"', "42"]) {
      writeFileSync(path, content, "utf-8");

      // 读不懂它 → 按「没记过」继续，但不许猜
      expect(await recallWorkspace(LOCAL, warn)).toBeNull();
      expect(warnings.join("\n")).toContain(path);

      // 更不许写回：合并的底子只能是一张「键 → 值」的表，把它当空表等于拿 `{}` 覆盖它
      await rememberWorkspace(LOCAL, "ws-local", warn);
      expect(readFileSync(path, "utf-8")).toBe(content);
    }
  });
});

/**
 * 远端那一台：项目不在本机的当前目录里。
 *
 * 三条路：记着的那一个还在（直接进它）／从没记过（`null`，交回界面摆选择那一屏）／记着的那个已经
 * 不在了（也是 `null`，同一个处置）。**绝不拿本进程的当前目录顶上** —— 那是这台机器上的路径。
 */
describe("远端那一台：只认记着的那一个", () => {
  const listWith = (rows: Array<{ id: string; cwd: string }>) =>
    fakeWorkspaceHost((procedure) =>
      procedure === "workspace.list"
        ? rows.map((row) => ({ ...row, name: row.id, createdAt: 0 }))
        : undefined,
    );

  it("记着的那个还在：直接进它，一条 `workspace.ensure` 都不发", async () => {
    await rememberWorkspace(REMOTE, "ws-remote", warn);
    const host = listWith([{ id: "ws-remote", cwd: "/srv/repo" }]);

    const workspace = await enterWorkspace({
      host: host.handles,
      workspaceHost: REMOTE,
      // 本机的当前目录在远端那台机器上多半不存在：这一格在远端那一路压根不该被用到
      cwd: "/Users/me/local-project",
      warn,
    });

    expect(workspace?.id).toBe("ws-remote");
    expect(host.procedures()).toEqual(["workspace.list"]);
  });

  it("从没记过：`null`（界面据此摆出选择那一屏），也不替它登记本机的当前目录", async () => {
    const host = listWith([{ id: "ws-remote", cwd: "/srv/repo" }]);

    const workspace = await enterWorkspace({
      host: host.handles,
      workspaceHost: REMOTE,
      cwd: "/Users/me/local-project",
      warn,
    });

    expect(workspace).toBeNull();
    expect(host.procedures()).toEqual([]);
    expect(workspaceMemory()).toEqual({});
  });

  it("记着的那个已经不在了：也是 `null`（同一个处置：让人重选一个）", async () => {
    await rememberWorkspace(REMOTE, "ws-gone", warn);
    const host = listWith([{ id: "ws-remote", cwd: "/srv/repo" }]);

    expect(
      await enterWorkspace({ host: host.handles, workspaceHost: REMOTE, cwd: "/x", warn }),
    ).toBeNull();
  });

  it("workspaceById：按 id 找得到就是它，找不到是 `null`（失败不吞成 `null`）", async () => {
    const host = listWith([{ id: "ws-1", cwd: "/srv/a" }]);

    expect((await workspaceById(host.handles, "ws-1"))?.folder.cwd).toBe("/srv/a");
    expect(await workspaceById(host.handles, "ws-nope")).toBeNull();

    const broken = fakeWorkspaceHost(() => new Error("宿主不在了"));
    await expect(workspaceById(broken.handles, "ws-1")).rejects.toThrow("宿主不在了");
  });

  it("两台远端宿主各记各的：一台记着的那个不会串到另一台上", async () => {
    const other: WorkspaceHost = { local: false, key: "wss://other.example.com" };
    await rememberWorkspace(REMOTE, "ws-a", warn);
    await rememberWorkspace(other, "ws-b", warn);

    expect(workspaceMemory()).toEqual({
      [REMOTE.key]: "ws-a",
      [other.key]: "ws-b",
    });
    expect(await recallWorkspace(REMOTE, warn)).toBe("ws-a");
    expect(await recallWorkspace(other, warn)).toBe("ws-b");
  });
});

describe("workspaceHost：哪一台算本机", () => {
  it("本机那一台（发现文件）与回环地址上那一条都算本机：键是那个老名字", () => {
    expect(workspaceHost({ mode: "local", url: "ws://127.0.0.1:8790" })).toEqual(LOCAL);
    expect(workspaceHost({ mode: "remote", url: "ws://127.0.0.1:8790" })).toEqual(LOCAL);
    expect(workspaceHost({ mode: "remote", url: "ws://localhost:9999" })).toEqual(LOCAL);
  });

  it("别的地址算远端：键就是那一串（归一化过的 `ws://…`）", () => {
    expect(workspaceHost({ mode: "remote", url: "wss://ai-zen.example.com/ai-zen" })).toEqual({
      local: false,
      key: "wss://ai-zen.example.com/ai-zen",
    });
  });
});

describe("workspaceHint：只在宿主给的事实上排版", () => {
  it("目录还在就只给路径，不在就补一句", () => {
    expect(workspaceHint(view("ws-1", "/work/proj"))).toBe("/work/proj");
    expect(workspaceHint(view("ws-1", "/work/proj", false))).toBe("/work/proj（目录已不在）");
  });
});
