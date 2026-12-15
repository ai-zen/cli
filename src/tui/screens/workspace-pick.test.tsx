/**
 * 选项目那一屏：只在远端那一台上摆出来（本机那一台用当前目录，见 `workspace.ts`）。
 *
 * 三条要钉的：
 *
 *   1. 有项目就列出来让人挑，回车就是它；「新建项目…」那一项要一个**宿主上的路径**（原样递上去）；
 *   2. 一个项目都没有时直接进填路径那一屏（摆一个只有「新建」一行的列表是让人多按一次 Enter）；
 *   3. 读不到清单不是「一个项目都没有」：那是两件事，各自一句自己的话。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { render } from "ink-testing-library";

import { DEFAULT_LOCALE, setLocale } from "../../i18n/index.js";
import { fakeHost } from "../../test-support/fake-connection.js";
import { WorkspacePickScreen, type WorkspacePickResult } from "./workspace-pick.js";

beforeEach(() => setLocale("zh"));
// 语言是模块级状态（`vitest.config.ts` 的 `isolate: false`）：锁了就要还原
afterEach(() => setLocale(DEFAULT_LOCALE));

/** 让出几拍宏任务：让的是执行顺序，不是时长（敲键之前必须先让一拍） */
const settle = async (turns = 2) => {
  for (let turn = 0; turn < turns; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

/** 等到 `check()` 成立就返回；超时抛错，错误里说清等的是什么 */
const until = async (check: () => boolean, what: string, timeoutMs = 1000) => {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(`等不到：${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

const ENTER = "\r";
const ESC = "\u001b";

/** 一台只认 `workspace.*` 的假宿主（那台机器上的项目清单由用例给） */
function hostWith(
  handler: (procedure: string, params: unknown) => unknown,
): ReturnType<typeof fakeHost> {
  return fakeHost({ reply: (procedure, params) => handler(procedure, params) });
}

const row = (id: string, cwd: string) => ({ id, name: id, cwd, createdAt: 0 });

function mountScreen(connection: ReturnType<typeof hostWith>) {
  const results: WorkspacePickResult[] = [];
  const view = render(
    <WorkspacePickScreen
      connection={connection.handles}
      onResult={(result) => results.push(result)}
    />,
  );
  return { view, results, frame: () => view.lastFrame() ?? "", stdin: view.stdin };
}

describe("有项目：列出来让人挑", () => {
  it("列出宿主那一侧的项目，回车就是它（一条 `workspace.ensure` 都不发）", async () => {
    const host = hostWith((procedure) =>
      procedure === "workspace.list" ? [row("ws-1", "/srv/a"), row("ws-2", "/srv/b")] : undefined,
    );
    const screen = mountScreen(host);

    await until(() => screen.frame().includes("ws-1"), "清单上屏");
    expect(screen.frame()).toContain("/srv/a");
    // 这一屏只在远端那一台上有意义：那句「路径都在那一台机器上」要说在屏上
    expect(screen.frame()).toContain("另一台机器");
    expect(screen.frame()).toContain("新建项目");

    await settle();
    screen.stdin.write("\u001b[B"); // ↓ 到 ws-2
    await settle();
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
        ? [row("ws-1", "/srv/a")]
        : { workspace: row("ws-new", "/srv/c") },
    );
    const screen = mountScreen(host);

    await until(() => screen.frame().includes("ws-1"), "清单上屏");
    await settle();
    screen.stdin.write("\u001b[B"); // ↓ 到「新建项目…」
    await settle();
    screen.stdin.write(ENTER);
    await until(() => screen.frame().includes("项目目录"), "填路径那一屏");
    screen.stdin.write("/srv/c");
    await settle();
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
    const host = hostWith((procedure) => (procedure === "workspace.list" ? [] : undefined));
    const screen = mountScreen(host);

    await until(() => screen.frame().includes("项目目录"), "一个项目都没有 → 直接填路径");
    await settle();
    screen.stdin.write(ENTER);
    await settle();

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
    // 这一屏不该假装能填路径：读不到清单时填了也登记不上
    expect(screen.frame()).not.toContain("请填写宿主上的路径");
    screen.view.unmount();
  });

  it("Esc 就是退出，`kind: exit`（不是失败）", async () => {
    const host = hostWith((procedure) =>
      procedure === "workspace.list" ? [row("ws-1", "/srv/a")] : undefined,
    );
    const screen = mountScreen(host);

    await until(() => screen.frame().includes("ws-1"), "清单上屏");
    await settle();
    screen.stdin.write(ESC);
    await until(() => screen.results.length > 0, "Esc 被处理成「退出」");

    expect(screen.results).toEqual([{ kind: "exit" }]);
    screen.view.unmount();
  });
});
