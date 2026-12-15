/**
 * `CliApp` —— 路由、退出码，以及「哪条路径拿到了哪份事实」。
 *
 * 参数面这件事，验起来有两层：真进程跑一遍（`src/__tests__/e2e.test.ts`，它验的是 `dist/index.js` 这个
 * 产物装出来能不能跑），以及这一册用假件把每个格子钉住（注入 argv / env / tty / 出口 / 四条重路径，
 * 于是不必起进程也不必抢终端）。
 *
 * 没有日志那一册：旧版这一层造一个日志实例、再把它转成本地通知，那两份建在已经删掉的
 * `@ai-zen/agents-logger` 上，行为账里也没有对应的行（见 `app.ts` 的头一段）。所以这里断的只有
 * 「哪条路径拿到了哪份事实」与「退出码是什么」。
 */

import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathsFor } from "@ai-zen/agents-sdk/host";
import { CliApp, type CliAppDeps } from "./app.js";
import { applyCliEnv, cliEnv, resolveCliEnv, type CliEnv } from "./env.js";
import { DEFAULT_LOCALE, setLocale } from "./i18n/index.js";
import { readHostStatus, type HostStatus } from "./host-status.js";
import { isLoopbackHost } from "./server-address.js";
import type { RunTuiOptions } from "./tui/index.js";
import type { StdioDeps } from "./stdio.js";

/**
 * 语言是模块级状态，而这一册共享一张模块图（`vitest.config.ts` 的 `isolate: false`）：下面那条断的是
 * 一句英文（`env.badServerUrl` 那句成品句），跑在谁留下的中文档里它就是另一种句子。所以每个用例前
 * 先钉回默认那一档，跑完还原，不把自己这一档塞给下一个文件。
 */
beforeEach(() => setLocale(DEFAULT_LOCALE));
afterEach(() => setLocale(DEFAULT_LOCALE));

/** 一个假件装配好的根 + 它走过的痕迹 */
interface Harness {
  app: CliApp;
  out: () => string;
  err: () => string;
  /** 每条重路径收到的入参（按调用顺序） */
  calls: {
    stdio: { instruction: string; deps: StdioDeps }[];
    tui: RunTuiOptions[];
    status: CliEnv[];
    hooks: string[];
    locale: number;
  };
}

/**
 * 造一个根，四条重路径全换成假件。
 *
 * 默认 tty 是「两个都 TTY」（最接近人在终端里敲 `ai`），env 里给一个明确的配置根 —— 让它跟真实进程里
 * 的 `.ai-zen` 扯不上关系，断言里出现的路径全都能一眼对上。
 */
function makeApp(argv: string[], overrides: CliAppDeps = {}): Harness {
  const out: string[] = [];
  const err: string[] = [];
  const calls: Harness["calls"] = { stdio: [], tui: [], status: [], hooks: [], locale: 0 };

  const app = new CliApp({
    argv,
    env: { AI_ZEN_DIR: "/tmp/aiz-app-test" },
    tty: { stdinIsTTY: true, stdoutIsTTY: true },
    writeOut: (text) => void out.push(text),
    writeErr: (text) => void err.push(text),
    runStdio: async (instruction, deps) => {
      calls.stdio.push({ instruction, deps });
      return 0;
    },
    runTui: async (options) => {
      calls.tui.push(options);
      return 0;
    },
    readStatus: async (env): Promise<HostStatus> => {
      calls.status.push(env);
      return { running: false, reason: "no host file" };
    },
    installHook: async () => void calls.hooks.push("install"),
    uninstallHook: async () => void calls.hooks.push("uninstall"),
    initLocale: async () => {
      calls.locale += 1;
      return "en";
    },
    version: "9.9.9-test",
    ...overrides,
  });

  return { app, out: () => out.join(""), err: () => err.join(""), calls };
}

afterAll(() => {
  // `isolate: false`：模块图是共享的，别把用例里钉下的假根留给后面的文件
  applyCliEnv(resolveCliEnv({ env: process.env }));
});

describe("CliApp 构造：本进程的事实只有一个主人", () => {
  it("构造就把事实钉进 env.ts —— `cliEnv()` 之后拿到的就是这一份", () => {
    const { app } = makeApp([], {
      env: { AI_ZEN_DIR: "/tmp/aiz-pinned", AI_ZEN_SERVER_TOKEN: " s3cret " },
    });

    expect(cliEnv()).toBe(app.env);
    expect(app.env.aiZenDir).toBe("/tmp/aiz-pinned");
    expect(app.env.serverToken).toBe("s3cret");
  });

  it("`dataRoot` 钉的是 `CliEnv` 那一格，不是另存一份", () => {
    const { app } = makeApp([], { dataRoot: "/tmp/aiz-from-dep" });
    expect(app.env.aiZenDir).toBe("/tmp/aiz-from-dep");
    expect(cliEnv().aiZenDir).toBe("/tmp/aiz-from-dep");
  });

  it("`--server` 从 argv 落到 env 上（只在这三条会连服务端的路径上）", () => {
    const { app } = makeApp(["--server", "wss://example.com/ai-zen", "你好"]);
    expect(app.env.serverUrl).toBe("wss://example.com/ai-zen");
  });

  it("AI_ZEN_SERVER_URL 只在路由**不带** `--server` 时才赢", () => {
    const { app } = makeApp(["你好"], {
      env: { AI_ZEN_DIR: "/tmp/aiz-app-test", AI_ZEN_SERVER_URL: "wss://from-env.example.com" },
    });
    expect(app.env.serverUrl).toBe("wss://from-env.example.com");
  });
});

describe("退出码与出口", () => {
  it("--version → 一行版本、退出码 0，且**不**初始化语言（没有文案要翻译）", async () => {
    const { app, out, err, calls } = makeApp(["--version"]);
    expect(await app.run()).toBe(0);
    expect(out()).toBe("9.9.9-test\n");
    expect(err()).toBe("");
    expect(calls.locale).toBe(0);
  });

  it("--help → 先初始化语言再打印（帮助是用户可见的终端文案）", async () => {
    const { app, out, err, calls } = makeApp(["--help"]);
    expect(await app.run()).toBe(0);
    expect(out().length).toBeGreaterThan(0);
    expect(out()).toContain("9.9.9-test");
    expect(err()).toBe("");
    expect(calls.locale).toBe(1);
  });

  it("--help 把 `-p` 那一格列出来（新版的参数面点名指令用的就是它）", async () => {
    const { app, out } = makeApp(["--help"]);
    await app.run();
    expect(out()).toContain("-p");
    expect(out()).toContain("--print");
  });

  it("--tui 但终端不是 TTY → 退出码 2，绝不降级成管道模式", async () => {
    const { app, out, err, calls } = makeApp(["--tui"], {
      tty: { stdinIsTTY: false, stdoutIsTTY: false },
    });
    expect(await app.run()).toBe(2);
    expect(err()).toContain("--tui requires an interactive terminal");
    expect(out()).toBe("");
    expect(calls.tui).toHaveLength(0);
  });
});

describe("server-status：把这一次的事实递下去，退出码按「在不在跑」", () => {
  it("在跑 → 0，不在跑 → 1（脚本据此判断），并且递下去的就是这一个进程的事实", async () => {
    const { app, calls } = makeApp(["--server-status"], {
      env: {
        AI_ZEN_DIR: "/tmp/aiz-status",
        AI_ZEN_SERVER_URL: "wss://example.com/ai-zen",
        AI_ZEN_SERVER_TOKEN: "tok",
      },
    });
    expect(await app.run()).toBe(1);
    expect(calls.status).toHaveLength(1);
    // 同一份 `CliEnv`，不是拆成几个值再拼一遍：地址与凭证必须同源
    expect(calls.status[0]).toBe(app.env);
    expect(calls.status[0]).toMatchObject({
      aiZenDir: "/tmp/aiz-status",
      serverUrl: "wss://example.com/ai-zen",
      serverToken: "tok",
    });

    const running = makeApp(["--server-status"], {
      readStatus: async (): Promise<HostStatus> => ({
        running: true,
        endpoint: "ws://127.0.0.1:8790",
        // 宿主那一帧自报的三层版本：`/version` 要的四格里有三格来自它
        host: { version: "0.1.0-alpha.0", sdk: "0.2.0-alpha.1", core: "0.3.0-alpha.2" },
      }),
    });
    expect(await running.app.run()).toBe(0);
  });

  /**
   * 输出是 JSON，而且这一层**不**重新拼那一份（`reason` 的措辞由 `host-status.ts` 按当前语言给）。
   *
   * 先认语言：`reason` 是人读的句子（走词典），与帮助那一支同一档；`--version` 不认（那一行没有文案）。
   */
  it("输出是 JSON（这一层不重新拼那一份）", async () => {
    const { app, out, calls } = makeApp(["--server-status"]);
    await app.run();
    expect(JSON.parse(out())).toEqual({ running: false, reason: "no host file" });
    expect(calls.locale).toBe(1);
  });
});

describe("hook 子动作", () => {
  it("install / uninstall → 真的调了，退出码 0", async () => {
    const install = makeApp(["hook", "install"]);
    expect(await install.app.run()).toBe(0);
    expect(install.calls.hooks).toEqual(["install"]);

    const uninstall = makeApp(["hook", "uninstall"]);
    expect(await uninstall.app.run()).toBe(0);
    expect(uninstall.calls.hooks).toEqual(["uninstall"]);
  });

  it("只想看用法 → 打印用法、退出码 0，什么都不装", async () => {
    const { app, out, calls } = makeApp(["hook"]);
    expect(await app.run()).toBe(0);
    expect(out().length).toBeGreaterThan(0);
    expect(calls.hooks).toEqual([]);
  });

  it("认不出的子动作 → 两句（错在哪 + 怎么用）、退出码 1，什么都不装", async () => {
    const { app, err, calls } = makeApp(["hook", "boom"]);
    expect(await app.run()).toBe(1);
    expect(err().split("\n").filter(Boolean).length).toBe(2);
    expect(calls.hooks).toEqual([]);
  });
});

describe("stdio：把指令与这一次的事实一起递下去，退出码原样返回", () => {
  it("指令由位置参数拼成；退出码来自 stdio 自己", async () => {
    const { app, calls } = makeApp(["解释一下", "这段代码"], {
      runStdio: async (instruction, deps) => {
        calls.stdio.push({ instruction, deps });
        return 7; // 随便一个非 0：证明是「原样返回」而不是被映射成 0/1
      },
    });
    expect(await app.run()).toBe(7);
    expect(calls.stdio).toHaveLength(1);
    expect(calls.stdio[0]!.instruction).toBe("解释一下 这段代码");
  });

  it("`-p` 那一格就是指令（新版参数面点名它的方式，与位置参数落到同一格）", async () => {
    const { app, calls } = makeApp(["-p", "看看这个"]);
    await app.run();
    expect(calls.stdio[0]!.instruction).toBe("看看这个");
  });

  it("递下去的数据根就是这一趟的 `aiZenDir`：不可能是第二个真相", async () => {
    const { app, calls } = makeApp(["你好"], { dataRoot: "/tmp/aiz-stdio-root" });
    await app.run();
    expect(calls.stdio[0]!.deps.dataRoot).toBe(app.env.aiZenDir);
    expect(app.env.aiZenDir).toBe("/tmp/aiz-stdio-root");
  });

  it("两个出口也一起递下去：stdio 那一档说在哪儿由这一次的根决定", async () => {
    const { app, calls } = makeApp(["你好"]);
    await app.run();
    expect(calls.stdio[0]!.deps.writeOut).toBeTypeOf("function");
    expect(calls.stdio[0]!.deps.writeErr).toBeTypeOf("function");
  });

  it("递下去的 `writeErr` 会给一行补上换行：那一档交上来的是行，这一层这个写口接的是整句", async () => {
    const { app, err } = makeApp(["你好"], {
      runStdio: async (_instruction, deps) => {
        deps.writeErr?.("第一行");
        deps.writeErr?.("第二行");
        return 0;
      },
    });
    await app.run();
    // 不补的话两行会粘成一行（`Saved session: …` 与紧跟的那句失败原因就是这么粘起来的）
    expect(err()).toBe("第一行\n第二行\n");
  });

  it("不带参数而在管道里（stdin 不是终端）→ 走 stdio，指令是空串（正文来自管道）", async () => {
    const { app, calls } = makeApp([], { tty: { stdinIsTTY: false, stdoutIsTTY: true } });
    expect(await app.run()).toBe(0);
    expect(calls.tui).toHaveLength(0);
    expect(calls.stdio[0]!.instruction).toBe("");
  });

  it("--save 落到 stdio 的入参上（存档那一趟的实现住在 stdio.ts：行为账 10.7）", async () => {
    const { app, calls } = makeApp(["--save", "留一份"]);
    expect(await app.run()).toBe(0);
    expect(calls.stdio[0]!.instruction).toBe("留一份");
    expect(calls.stdio[0]!.deps.save).toBe(true);
  });

  it("不给 --save：那一格是 `false`（默认不落盘，行为账 10.6）", async () => {
    const { app, calls } = makeApp(["留一份"]);
    await app.run();
    expect(calls.stdio[0]!.deps.save).toBe(false);
  });
});

describe("tui：把首条消息与这一次的事实一起递下去", () => {
  it("无参数且两个 TTY → 进界面那一档，退出码 0", async () => {
    const { app, calls } = makeApp([]);
    expect(await app.run()).toBe(0);
    expect(calls.tui).toHaveLength(1);
    expect(calls.tui[0]!.env).toBe(app.env);
    expect(calls.tui[0]!.initialPrompt).toBeUndefined();
  });

  it('--tui --new -- "$@"（shell 钩子那条）→ 首条消息 + 要求新会话', async () => {
    const { app, calls } = makeApp(["--tui", "--new", "git psu"]);
    await app.run();
    expect(calls.tui[0]!.initialPrompt).toBe("git psu");
    expect(calls.tui[0]!.newSession).toBe(true);
  });

  /**
   * 连不上宿主（或起不来）时 `runTui` 回 1，这一层把它**原样**交出去。
   *
   * 旧版这一支硬写 `return 0`：`runTui` 交不回任何东西，于是「连不上宿主」只在 stderr 上写一句就
   * 结束，脚本看不出失败。这一条钉的就是那一个码不被这一层换成 0，也不被重新判一次。
   */
  it("`runTui` 回 1 → 进程退出码 1（这一层不把它换成 0）", async () => {
    const { app } = makeApp([], { runTui: async () => 1 });
    expect(await app.run()).toBe(1);
  });
});

describe("显式地址拼错：在启动早期说一句对症的话（D12）", () => {
  it("stdio 路径上地址不合法 → 退出码 2、**不**连也不跑，错误里带原值", async () => {
    // `ftp:` 不是宿主认的四种 scheme（ws / wss / http / https），也不存在补全规则。
    // 判据与措辞都是连接层那一句 `parseAddress` 的（地址形状只有一个实现处）。
    const { app, err, out, calls } = makeApp(["--server", "ftp://example.com/ai-zen", "你好"]);
    expect(await app.run()).toBe(2);
    expect(err()).toContain("ftp://example.com/ai-zen");
    expect(err()).toContain("Not a valid host address");
    expect(out()).toBe("");
    expect(calls.stdio).toHaveLength(0);
  });

  it("裸 host:port 是合法地址（没写 scheme 按 ws:// 算，终端里最自然的写法）", async () => {
    const { app, err, calls } = makeApp(["--server", "example.com:8790", "你好"]);
    expect(await app.run()).toBe(0);
    expect(err()).toBe("");
    expect(calls.stdio).toHaveLength(1);
  });

  it("`--server` 给了却没值 → 一句「需要一个地址」，不是「空串不合法」", async () => {
    const { app, err, calls } = makeApp(["--server"]);
    expect(await app.run()).toBe(2);
    expect(err()).toBe("ai: --server 需要一个地址（例：--server wss://example.com/ai-zen）\n");
    expect(calls.stdio).toHaveLength(0);
  });

  it("--help 不被一个与本命令无关的坏地址拖住（`AI_ZEN_SERVER_URL` 写错时帮助仍须能出来）", async () => {
    const { app, out, err } = makeApp(["--help"], {
      env: { AI_ZEN_DIR: "/tmp/aiz-app-test", AI_ZEN_SERVER_URL: "ftp://example.com/ai-zen" },
    });
    expect(await app.run()).toBe(0);
    expect(out()).toContain("9.9.9-test");
    expect(err()).toBe("");
  });
});

/**
 * 这一条不是路由，是「根真的写到了 `env.ts` 里」的那个副作用 —— 上面每条用例都建了根，
 * 所以这里顺便钉一句：`cliEnv()` 与 `app.env` 是同一个对象（别处读到的根不会漂）。
 */
describe("根与 env.ts 的接缝", () => {
  it("两次建根 → 后一次是当前值（一个进程只该建一次，建两次就是后一次赢）", () => {
    makeApp([], { env: { AI_ZEN_DIR: "/tmp/aiz-first" } });
    const second = makeApp([], { env: { AI_ZEN_DIR: "/tmp/aiz-second" } });
    expect(cliEnv().aiZenDir).toBe("/tmp/aiz-second");
    expect(cliEnv()).toBe<CliEnv>(second.app.env);
  });
});

/** 本文件那一组用例建出来的临时数据根（`afterAll` 统一删） */
const tempRoots: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "aiz-app-status-"));
  tempRoots.push(root);
  return root;
}

afterAll(() => {
  for (const root of tempRoots) rmSync(root, { recursive: true, force: true });
  tempRoots.length = 0;
});

describe("readHostStatus：只问在不在，不拉起宿主", () => {
  /**
   * 那三句 `reason` 走词典（键即中文原文）：这一层逐字比的就是中文那一句，而文件顶层把语言钉回了
   * 默认那一档（英文）—— 不在这一组里换成中文，下面几条断的就成了英文句。跑完由文件顶层的
   * `afterEach` 还原。
   */
  beforeEach(() => setLocale("zh"));

  it("这个数据根上没有发现文件 → 不在跑，原因里带上那一份文件的路径", async () => {
    const root = tempRoot();
    const status = await readHostStatus({ aiZenDir: root });
    expect(status).toEqual({
      running: false,
      reason: `没有发现文件：${pathsFor(root).hostFile}`,
    });
  });

  it("有发现文件却读不到令牌 → 明说读不到令牌，不拿空串去连", async () => {
    const root = tempRoot();
    await mkdir(dirname(pathsFor(root).hostFile), { recursive: true });
    await writeFile(
      pathsFor(root).hostFile,
      JSON.stringify({
        pid: process.pid,
        url: "ws://127.0.0.1:1",
        version: "0.0.0",
        dataRoot: root,
        startedAt: "2026-12-14T00:00:00.000Z",
      }),
      "utf-8",
    );

    const status = await readHostStatus({ aiZenDir: root });
    expect(status.running).toBe(false);
    expect(status.running === false ? status.reason : "").toContain("读不到本机令牌");
  });

  it("`--server` 指到非回环地址而没给令牌 → 说的是「要设环境变量」，不是「令牌不对」", async () => {
    const root = tempRoot();
    const status = await readHostStatus({
      aiZenDir: root,
      serverUrl: "wss://example.com/ai-zen",
    });

    expect(status.running).toBe(false);
    const reason = status.running === false ? status.reason : "";
    // 两件事两句话：远端那一台要的是「你没带令牌」，本机那一台读不到令牌说的是「这台机器还没交付过」
    expect(reason).toContain("AI_ZEN_SERVER_TOKEN");
    expect(reason).not.toContain("读不到本机令牌");
  });

  /**
   * 那三句是词条：语言切成英文，同一处来路交回英文那一句。
   *
   * 为什么要单独断一条：键就是中文原文，中文那一档里「命中词条」与「缺词条、回落成 key」交回的是同一
   * 句话 —— 上面几条逐字比中文的断言分不出这两件事，只有换一个语言才分得出（`Cannot` 只存在英文词条
   * 里）。
   */
  it("语言是英文时：三句各自是英文那一句", async () => {
    setLocale("en");
    const root = tempRoot();

    const missing = await readHostStatus({ aiZenDir: root });
    const noHostFile = missing.running === false ? missing.reason : "";
    expect(noHostFile).toContain("Cannot");
    expect(noHostFile).toContain(pathsFor(root).hostFile);

    const remote = await readHostStatus({ aiZenDir: root, serverUrl: "wss://example.com/ai-zen" });
    const noToken = remote.running === false ? remote.reason : "";
    // 这一句的英文那一档以 `The remote host` 开头（`Cannot` 是另外两句）：换一个语言分得出「命中词条」
    // 与「缺词条、回落成中文 key」
    expect(noToken).toContain("The remote host");
    expect(noToken).toContain("AI_ZEN_SERVER_TOKEN");
    expect(noToken).toContain("wss://example.com/ai-zen");

    // 有发现文件却读不到令牌（与上面那条同一份摆法）
    const withHostFile = tempRoot();
    await mkdir(dirname(pathsFor(withHostFile).hostFile), { recursive: true });
    await writeFile(
      pathsFor(withHostFile).hostFile,
      JSON.stringify({
        pid: process.pid,
        url: "ws://127.0.0.1:1",
        version: "0.0.0",
        dataRoot: withHostFile,
        startedAt: "2026-12-14T00:00:00.000Z",
      }),
      "utf-8",
    );
    const unreadable = await readHostStatus({ aiZenDir: withHostFile });
    const noLocalToken = unreadable.running === false ? unreadable.reason : "";
    expect(noLocalToken).toContain("Cannot");
    expect(noLocalToken).toContain(pathsFor(withHostFile).tokenFile);
  });
});

describe("isLoopbackHost：令牌从哪儿读全看这一格", () => {
  it("本机那几种写法都算回环（含没写 scheme 的 `host:port`）", () => {
    for (const address of [
      "ws://127.0.0.1:8790",
      "wss://127.0.0.1",
      "http://localhost:8790/ai-zen",
      "127.0.0.1:8790",
      "ws://[::1]:8790",
    ]) {
      expect(isLoopbackHost(address), address).toBe(true);
    }
  });

  it("别的一律算远端（读不出来也算：判成本机等于把本机那一串令牌寄出去）", () => {
    for (const address of ["wss://example.com/ai-zen", "ws://10.0.0.5:8790", "不是个地址"]) {
      expect(isLoopbackHost(address), address).toBe(false);
    }
  });
});
