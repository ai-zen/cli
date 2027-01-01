import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { render, waitUntilRenderFlush } from "../../test-support/ink.js";

import { DEFAULT_LOCALE, setLocale } from "../../i18n/index.js";
import { fakeHost } from "../../test-support/fake-connection.js";
import { WorkspacePickScreen, type WorkspacePickResult } from "./workspace-pick.js";
import { until } from "../../test-support/clock.js";

beforeEach(() => setLocale("zh"));
afterEach(() => setLocale(DEFAULT_LOCALE));

const ENTER = "\r";
const ESC = "\u001b";

function hostWith(
  handler: (procedure: string, params: unknown) => unknown,
): ReturnType<typeof fakeHost> {
  return fakeHost({ reply: (procedure, params) => handler(procedure, params) });
}

const row = (id: string, cwd: string) => ({ id, name: id, cwd, created_at: 0 });

function mountScreen(connection: ReturnType<typeof hostWith>) {
  const results: WorkspacePickResult[] = [];
  const view = render(<WorkspacePickScreen connection={connection.handles} />);
  void view.waitUntilExit().then((result) => {
    results.push(result as WorkspacePickResult);
  });
  return { view, results, frame: () => view.lastFrame() ?? "", stdin: view.stdin };
}

describe("有项目：列出来让人挑", () => {
  it("列出宿主那一侧的项目，回车就是它（一条 `workspace.ensure` 都不发）", async () => {
    const host = hostWith((procedure) =>
      procedure === "workspace.list"
        ? { workspaces: [row("ws-1", "/srv/a"), row("ws-2", "/srv/b")] }
        : undefined,
    );
    const screen = mountScreen(host);

    await until(() => screen.frame().includes("ws-1"), "清单上屏");
    expect(screen.frame()).toContain("/srv/a");
    expect(screen.frame()).toContain("另一台机器");
    expect(screen.frame()).toContain("新建工作区");

    await waitUntilRenderFlush();
    screen.stdin.write("\u001b[B");
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await until(() => screen.results.length > 0, "选完的结局");

    expect(screen.results).toEqual([
      {
        kind: "chosen",
        workspace: { id: "ws-2", name: "ws-2", folder: { cwd: "/srv/b", exists: null } },
      },
    ]);
    expect(host.procedures()).toEqual(["workspace.list"]);
    screen.view.unmount();
  });

  it("「新建项目…」要一个宿主上的路径：原样递上去（不在这里做路径运算）", async () => {
    const host = hostWith((procedure) =>
      procedure === "workspace.list"
        ? { workspaces: [row("ws-1", "/srv/a")] }
        : { workspace: row("ws-new", "/srv/c") },
    );
    const screen = mountScreen(host);

    await until(() => screen.frame().includes("ws-1"), "清单上屏");
    await waitUntilRenderFlush();
    screen.stdin.write("\u001b[B");
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("工作区目录"), "填路径那一屏");
    screen.stdin.write("/srv/c");
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await until(() => screen.results.length > 0, "登记完的结局");

    expect(screen.results[0]).toMatchObject({ kind: "chosen" });
    expect(host.calls.at(-1)).toEqual({
      procedure: "workspace.ensure",
      verb: "mutate",
      params: { cwd: "/srv/c" },
    });
    screen.view.unmount();
  });

  it("路径空着：说清要填宿主上的路径，不发任何过程", async () => {
    const host = hostWith((procedure) =>
      procedure === "workspace.list" ? { workspaces: [] } : undefined,
    );
    const screen = mountScreen(host);

    await until(() => screen.frame().includes("工作区目录"), "一个项目都没有 → 直接填路径");
    await waitUntilRenderFlush();
    screen.stdin.write(ENTER);
    await waitUntilRenderFlush();

    expect(screen.frame()).toContain("请填写宿主上的路径");
    expect(host.procedures()).toEqual(["workspace.list"]);
    screen.view.unmount();
  });
});

describe("读不到清单：那是另一件事", () => {
  it("连不上那一台：摆出原话（不说成「一个项目都没有」）", async () => {
    const host = hostWith(() => new Error("到宿主的连接没了"));
    const screen = mountScreen(host);

    await until(() => screen.frame().includes("到宿主的连接没了"), "失败原因上屏");
    expect(screen.frame()).not.toContain("请填写宿主上的路径");
    screen.view.unmount();
  });

  it("Esc 就是退出，`kind: exit`（不是失败）", async () => {
    const host = hostWith((procedure) =>
      procedure === "workspace.list" ? { workspaces: [row("ws-1", "/srv/a")] } : undefined,
    );
    const screen = mountScreen(host);

    await until(() => screen.frame().includes("ws-1"), "清单上屏");
    await waitUntilRenderFlush();
    screen.stdin.write(ESC);
    await until(() => screen.results.length > 0, "Esc 被处理成「退出」");

    expect(screen.results).toEqual([{ kind: "exit" }]);
    screen.view.unmount();
  });
});
