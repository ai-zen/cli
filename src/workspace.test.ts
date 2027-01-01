import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathsFor } from "@ai-zen/agents-sdk";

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
  tildePath,
  useOrRegisterWorkspace,
  workspaceById,
  workspaceHint,
  workspaceHost,
} from "./workspace.js";
import type { WorkspaceHost, WorkspaceSnapshot } from "./workspace.js";

const LOCAL: WorkspaceHost = { local: true, key: "local" };

const REMOTE: WorkspaceHost = { local: false, key: "wss://ai-zen.example.com/ai-zen" };

function view(id: string, cwd: string, exists: boolean | null = true): WorkspaceSnapshot {
  return { id, name: id, folder: { cwd, exists } };
}

function row(id: string, cwd: string) {
  return { id, name: id, cwd, created_at: 0 };
}

function fakeWorkspaceHost(
  handler: (procedure: string, params: unknown) => unknown = () => undefined,
) {
  return fakeHost({ reply: (procedure, params) => handler(procedure, params) });
}

const zen = useTempAiZenDir("aiz-workspace-");

const warnings: string[] = [];
const warn = (line: string) => void warnings.push(line);

beforeEach(() => {
  zen.pin();
  setLocale("zh");
  warnings.length = 0;
  rmSync(join(pathsFor(zen.dir).generationDir, "cli"), { recursive: true, force: true });
});

afterEach(() => setLocale(DEFAULT_LOCALE));

afterAll(() => {
  zen.cleanup();
});

function workspaceMemory(): Record<string, string> {
  try {
    return JSON.parse(
      readFileSync(join(pathsFor(zen.dir).generationDir, "cli", "last-workspace.json"), "utf-8"),
    );
  } catch {
    return {};
  }
}

function sessionMemory(): Record<string, string> {
  try {
    return JSON.parse(
      readFileSync(join(pathsFor(zen.dir).generationDir, "cli", "last-session.json"), "utf-8"),
    );
  } catch {
    return {};
  }
}

describe("useOrRegisterWorkspace：当前目录这条糖", () => {
  it("同一个目录已经登记过就复用它（不再登记一次）", async () => {
    const host = fakeWorkspaceHost((procedure) =>
      procedure === "workspace.list" ? { workspaces: [row("ws-1", "/work/proj")] } : undefined,
    );

    const workspace = await useOrRegisterWorkspace(host.handles, "/work/proj");

    expect(workspace.id).toBe("ws-1");
    expect(host.calls).toEqual([{ procedure: "workspace.list", verb: "query", params: undefined }]);
  });

  it("没登记过就登记它（cwd 原样递上去，不在这里做路径运算）", async () => {
    const host = fakeWorkspaceHost((procedure) =>
      procedure === "workspace.list"
        ? { workspaces: [row("ws-other", "/elsewhere")] }
        : { workspace: row("ws-new", "/srv/repo") },
    );

    const workspace = await useOrRegisterWorkspace(host.handles, "/srv/repo");

    expect(workspace?.id).toBe("ws-new");
    expect(host.procedures()).toEqual(["workspace.list", "workspace.ensure"]);
    expect(host.calls[1]?.params).toEqual({ cwd: "/srv/repo" });
  });

  it("listWorkspaces 原样转出宿主的回执（两行就是两行，折出来的只有那三格）", async () => {
    const host = fakeWorkspaceHost(() => ({ workspaces: [row("ws-1", "/a"), row("ws-2", "/b")] }));

    expect(await listWorkspaces(host.handles)).toEqual([
      view("ws-1", "/a", null),
      { id: "ws-2", name: "ws-2", folder: { cwd: "/b", exists: null } },
    ]);
  });
});

describe("enterWorkspace：启动时进一个项目", () => {
  it("用当前目录，并把它记成「上次进的那个」", async () => {
    const host = fakeWorkspaceHost((procedure) =>
      procedure === "workspace.list"
        ? { workspaces: [] }
        : { workspace: row("ws-new", "/work/proj") },
    );

    const workspace = await enterWorkspace({
      host: host.handles,
      workspaceHost: LOCAL,
      cwd: "/work/proj",
      warn,
    });

    expect(workspace?.id).toBe("ws-new");
    expect(host.procedures()).toEqual(["workspace.list", "workspace.ensure"]);
    expect(workspaceMemory()).toEqual({ local: "ws-new" });
  });

  it("宿主拒了（那不是一个现成的目录）：原话上抛，这一次没有项目可进", async () => {
    const host = fakeWorkspaceHost((procedure) =>
      procedure === "workspace.list"
        ? { workspaces: [] }
        : new Error("交上来的路径不是一个现成的目录"),
    );

    await expect(
      enterWorkspace({ host: host.handles, workspaceHost: LOCAL, cwd: "/nope", warn }),
    ).rejects.toThrow("不是一个现成的目录");
    expect(workspaceMemory()).toEqual({});
  });
});

describe("last-workspace.json：一格一份记忆", () => {
  it("记着的是上一次写进去的那一个", async () => {
    await rememberWorkspace(LOCAL, "ws-local", warn);

    expect(workspaceMemory()).toEqual({ local: "ws-local" });
    expect(await recallWorkspace(LOCAL, warn)).toBe("ws-local");
  });

  it("传了 env 就按那一份数据根读写，不经过全局 cliEnv", async () => {
    const other = { aiZenDir: join(zen.dir, "other-root") };
    rmSync(pathsFor(other.aiZenDir).generationDir, { recursive: true, force: true });

    await rememberWorkspace(LOCAL, "ws-other", warn, other);

    expect(await recallWorkspace(LOCAL, warn, other)).toBe("ws-other");
    expect(await recallWorkspace(LOCAL, warn)).toBeNull();
    expect(
      readFileSync(
        join(pathsFor(other.aiZenDir).generationDir, "cli", "last-workspace.json"),
        "utf-8",
      ),
    ).toContain("ws-other");
  });

  it("别的键原样留着（老文件里按宿主分开记的那几格不许被覆盖掉）", async () => {
    const path = join(pathsFor(zen.dir).generationDir, "cli", "last-workspace.json");
    mkdirSync(join(pathsFor(zen.dir).generationDir, "cli"), { recursive: true });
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
    const path = join(pathsFor(zen.dir).generationDir, "cli", "last-workspace.json");
    mkdirSync(join(pathsFor(zen.dir).generationDir, "cli"), { recursive: true });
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
  const memoryPath = (name: "last-workspace.json" | "last-session.json") => {
    mkdirSync(join(pathsFor(zen.dir).generationDir, "cli"), { recursive: true });
    return join(pathsFor(zen.dir).generationDir, "cli", name);
  };

  it("报一句，并按「没记过」继续（多选一次项目，而不是拦住启动）", async () => {
    const path = memoryPath("last-workspace.json");
    writeFileSync(path, JSON.stringify({ local: "ws-local" }), "utf-8");
    chmodSync(path, 0o200);

    expect(await recallWorkspace(LOCAL, warn)).toBeNull();
    expect(warnings.join("\n")).toContain(path);

    chmodSync(path, 0o600);
  });

  it("绝对不写回：那份没读到的文件里，别的项目记着的那一段原样留着", async () => {
    const path = memoryPath("last-session.json");
    writeFileSync(path, JSON.stringify({ "ws-other": "sess-keep" }), "utf-8");
    chmodSync(path, 0o200);

    await rememberSession("ws-1", "sess-new", warn);

    chmodSync(path, 0o600);
    expect(JSON.parse(readFileSync(path, "utf-8"))).toEqual({ "ws-other": "sess-keep" });
    expect(warnings.join("\n")).toContain(path);
  });

  it("写不进去时说一句（那半句后果由写的那一处给）", async () => {
    const dir = join(pathsFor(zen.dir).generationDir, "cli");
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o500);

    await rememberWorkspace(LOCAL, "ws-local", warn);

    chmodSync(dir, 0o700);
    expect(warnings.join("\n")).toContain("last-workspace.json");
    expect(warnings.join("\n")).toContain("重新选择工作区");
  });

  it("不是「键 → 值」的表（数组 / 标量）与坏 JSON 同一个结局：报一句 + 不写回", async () => {
    const path = memoryPath("last-workspace.json");

    for (const content of ["{ 坏掉的 JSON", "[]", '"text"', "42"]) {
      writeFileSync(path, content, "utf-8");

      expect(await recallWorkspace(LOCAL, warn)).toBeNull();
      expect(warnings.join("\n")).toContain(path);

      await rememberWorkspace(LOCAL, "ws-local", warn);
      expect(readFileSync(path, "utf-8")).toBe(content);
    }
  });
});

describe("远端那一台：只认记着的那一个", () => {
  const listWith = (rows: Array<{ id: string; cwd: string }>) =>
    fakeWorkspaceHost((procedure) =>
      procedure === "workspace.list"
        ? { workspaces: rows.map((row) => ({ ...row, name: row.id, created_at: 0 })) }
        : undefined,
    );

  it("记着的那个还在：直接进它，一条 `workspace.ensure` 都不发", async () => {
    await rememberWorkspace(REMOTE, "ws-remote", warn);
    const host = listWith([{ id: "ws-remote", cwd: "/srv/repo" }]);

    const workspace = await enterWorkspace({
      host: host.handles,
      workspaceHost: REMOTE,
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
    expect(workspaceHint(view("ws-1", "/work/proj", false))).toBe("/work/proj（目录不存在）");
  });
});

describe("tildePath：家目录下的路径缩成 ~", () => {
  it("家目录本身与它下面的路径都换掉前缀", () => {
    expect(tildePath("/home/u", "/home/u")).toBe("~");
    expect(tildePath("/home/u/projects/a", "/home/u")).toBe("~/projects/a");
  });

  it("前缀像但不是子目录的、家目录外的原样不动", () => {
    expect(tildePath("/home/u2/projects", "/home/u")).toBe("/home/u2/projects");
    expect(tildePath("/srv/repo", "/home/u")).toBe("/srv/repo");
  });

  it("家目录带尾斜杠照样认；根目录做家目录时不乱缩", () => {
    expect(tildePath("/home/u/projects/a", "/home/u/")).toBe("~/projects/a");
    expect(tildePath("/srv/repo", "/")).toBe("/srv/repo");
  });
});
