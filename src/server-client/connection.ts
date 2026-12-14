/**
 * 一条能连上本机那台常驻宿主的连接：发现它、连上它，此后这条连接自己按同一个地址重连。
 *
 * 这一层**自己只做三件事**，其余全交给 `@ai-zen/agents-sdk/server-client`：
 *
 * 1. 把「数据根」定下来（`AI_ZEN_DIR`，再没有就是 `~/.ai-zen`），换成那几份固定位置的路径
 *    （`pathsFor`）。路径不在这里拼：发现文件叫 `run/host.v2.json`、库叫 `ai-zen.v2.db` 这些名字
 *    写在 SDK 的 `host/paths.ts` 一处，客户端与宿主读的是同一份 —— 这里再拼一遍，某一版改了名字
 *    就会变成「客户端说没有宿主，而宿主明明在跑」。
 * 2. 拿到那台宿主：`ensureHost` 读发现文件、探活、不在就在后台拉起一台（含按 pin 走 `npx`、
 *    认退出码 75 再拉一次、等新的发现文件写出来）。这一步是**唯一**会起子进程的地方，也是**唯一**
 *    要用「宿主入口」那一格的地方（{@link OpenHostOptions.entry}）。
 * 3. 连上去：`connectHostApi(url, { token })` 一手把连接、传输与调用口接好，并且**每一条失败都已经
 *    折成 `ClientError`**（`category` / `code` / `message` / `details?`，`connection_lost` 那一档自带
 *    一句中文）。所以这一侧不再包一层自己的错误类型，也不再自己折一遍 —— 折第二次会把原句与
 *    `cause` 链一起埋掉。
 *
 * 唯一一句不是 `ClientError` 的是「这一份数据根上根本没有令牌」：那是这一台机器上的一个事实，不是
 * 宿主答回来的哪一帧（那一刻还没有连上），拿一个假的分类去套它只会让调用方去查宿主。
 *
 * 为什么先 `ensureHost` 一次、再 `connectHostApi`：`connectHostApi` 只认一个地址，而发现文件上那五格
 *（`pid` / `url` / `version` / `dataRoot` / `startedAt`）不交出来 —— 界面要显示「连的是哪一台」。
 * 读那五格的唯一口在 `ensureHost` 的答复里，所以先走一趟拿回来。这里会出什么错：为省这一趟改成自己
 * `readFile` 那个 json，就等于把发现文件的形状与位置在本仓再写一遍（上面第 1 条否掉的正是这个）。
 *
 * 交回的那张调用口是 `hostApiOf(hostTransportOf(connection))`（在 `connectHostApi` 里接好的）：过程名、
 * 入参、出参全部从 SDK 的过程表派生，这一层与后面几笔（TUI、命令、stdio）都不写任何一个过程名 ——
 * 写死一个名字，表上改名之后这里是一句运行期的 `procedure-missing`，而编译期一句话都没有。
 *
 * 这里的边界：**这条连接不换地址**。`connectHost` 判死（断满 SDK 那个上界 `HOST_GONE_AFTER_MS`）之后
 * 只按同一个 url 重连，宿主换了端口再起是接不回来的；会重新发现的那一套在 SDK 的 `linkHost` 里，但它
 * 现在不折 `ClientError`，而这一层要的是「一种失败形状」。所以这一笔先把两边接对（入口、错误形状），
 * 重连语义留给「宿主重启之后怎么办」那一笔 —— 现在宿主没了，界面拿到的是 `connection_lost` 这一句，
 * 而不是一句说得含糊的 tRPC 英文。
 */
import { pathsFor, resolveDataRoot } from "@ai-zen/agents-sdk/host";
import type { HostPaths } from "@ai-zen/agents-sdk/host";
import { handoffProcedures } from "@ai-zen/agents-sdk";
import { connectHostApi, ensureHost, localToken } from "@ai-zen/agents-sdk/server-client";
import type { HostApiOf, HostConnection } from "@ai-zen/agents-sdk/server-client";

/**
 * 一条连着的宿主。
 *
 * `url` 与 `version` 是**打开那一刻**发现文件上那两格，此后不跟着变（这条连接不换地址，所以它们也就是
 * 这条连接连的那一台）。要「此刻连的是哪一台」的准数，重新读一次发现文件（`readHostFile` 在
 * `@ai-zen/agents-sdk/server-client` 上），不要拿这两格去判「宿主还是不是原来那台」。
 */
export interface HostHandles {
  /** 按过程表派生的调用口：`api["session.history"].query({ sessionId })` */
  readonly api: HostApiOf<readonly [typeof handoffProcedures]>;
  /** 连上的地址（`ws://…`），打开那一刻那一台 */
  readonly url: string;
  /** 那一台自报的版本号 */
  readonly version: string;
  /** 数据根下那几份固定位置：后续几笔要读日志、要报「数据根在哪」时从这里取，不重新拼 */
  readonly paths: HostPaths;
  /**
   * 底下那一条连接（`connectHostApi` 原样交回的那一个）。
   *
   * 给界面用两件事，都在这一格上：**判死**（`gone` 与 `onGone`）—— 一段会话都没挂的连接上没有任何流
   * 可以拿来看「宿主没了」，只能从这里听；以及原始的三格（`query` / `mutate` / `subscribe`），排查时
   * 绕开过程表直接发一条请求用。日常的活儿走 `api`：那一格的失败才是折好的 `ClientError`，而绕开它
   * 直接发请求拿到的是折之前的原物（`HostFailure` / `HostGoneError`）。
   */
  readonly connection: HostConnection;
  /** 关掉这条连接。拉起的那台宿主**不跟着走** —— 它服务这一整台机器，别的客户端还在用 */
  close(): Promise<void>;
}

export interface OpenHostOptions {
  /**
   * 数据根。不给就用环境里那一格（`AI_ZEN_DIR`），再没有就是 `~/.ai-zen`。
   *
   * 给这一格的是用例与「换一份数据根看看」那类命令；正常启动不传，让 `resolveDataRoot()` 去读环境。
   */
  readonly dataRoot?: string;
  /**
   * 宿主那一份可执行入口：`ensureHost` 拉起宿主时再跑一遍的就是它（`node <入口> serve …`）。
   *
   * **这是宿主入口，不是本进程的入口。** 命令行自己的 `argv[1]` 是 `dist/index.js`，照那一格去拉会得到
   * 一个「在 `serve` 底下又去连宿主」的进程 —— 真正的宿主一台都没起，现象只是发现文件一直不出现，
   * 日志里没有一句真话。
   *
   * 不给就交给 SDK 按本进程的 `argv[1]` 猜（那个猜只对 ACP 那一路成立：它的入口本来就是宿主），
   * 所以凡是不起在宿主入口上的进程都得显式给这一格。入口怎么解析见 `src/stdio.ts` 的 `hostEntry()`：
   * 走宿主包自己的 `exports`，不拼路径。
   */
  readonly entry?: string;
  /**
   * 这条连接要交的那一串令牌（宿主对每一次调用都要它，`connectHost` 那一层的握手）。
   *
   * 不给就是**本机**那一串：`<数据根>/run/token.v2`，由本机实例启动时写下来（`ensureLocalToken`），
   * 读法只有一处（SDK 的 `localToken`）—— 在这一层再拼一次文件名，那一处改名之后就变成「客户端说没令牌，
   * 而文件明明在」。
   *
   * 远端那一台要交什么由调用方给：那一串与本机的数据根无关，在这一层猜就是猜错（`connectHostApi` 的
   * 注释写着同一句话）。
   */
  readonly token?: string;
}

/**
 * 连上一台宿主：活着就直连，不在就拉起一台再连。
 *
 * 第一次连不上（既没有活的、也拉不起来、或者拉起来的那个地址不接连接）就把 `ClientError` 上抛 ——
 * 调用方那一边没有事情可做，把失败原话带上去比留一条「等着重连」的空连接诚实。
 *
 * 拉起来了但这一份数据根上没有令牌时抛一句普通的 `Error`（不是 `ClientError`）：那是一台没把令牌交付
 * 出来的本机，不是宿主说了什么（见文件头）。
 */
export async function openHost(options: OpenHostOptions = {}): Promise<HostHandles> {
  const paths = pathsFor(options.dataRoot ?? resolveDataRoot());
  const entry = options.entry;
  const at = await ensureHost(paths, entry === undefined ? {} : { entry });
  // 这一次是我们拉起来的：放开引用，不然这个 ChildProcess 句柄会替一台不归本进程管的宿主把事件
  // 循环撑着（命令行跑完退不掉，就是这一格漏了）
  at.spawned?.unref();
  // 客户端声明自己认哪几张模块表（`TRD.md` §10）：交接那三条过程不在核心表里，不声明就调不到它们。
  // 宿主认不认这三个名字由它自己的清单决定 —— 没装 `handoff` 的那台回 `not-found`，这里不预判
  // `as const` 是那一格的一部分：`Intersect` 按元组逐项折，给一个普通数组字面量会被推成 `T[]`，
  // 于是「我认哪几张」这件事在类型上就丢了（运行期照样能调，但编译期少保护）
  //
  // 令牌在 `ensureHost` 之后才读：本机那一台是拉起时才把那一串写进 `run/` 的，读早了只会读到空。
  // 读到空不能拿空串去连 —— 宿主答 `auth` / `unauthorized`，用户看到的是一句「令牌不对」，而真相是
  // 这个数据根上还没有谁交付过令牌；两件事的下一步完全不同（一个去要新的，一个先起一次宿主）
  const token = options.token ?? localToken(paths.tokenFile);
  if (token === "") {
    throw new Error(
      `连不上宿主：数据根「${paths.dataRoot}」下没有那一串令牌（${paths.tokenFile}）。` +
        `本机实例启动时会写它；文件不在，多半是这台机器上还没有谁起过宿主。`,
    );
  }
  const connected = await connectHostApi(at.info.url, { token }, [handoffProcedures] as const);
  return {
    api: connected.api,
    url: connected.url,
    version: at.info.version,
    paths,
    connection: connected.connection,
    close: () => connected.close(),
  };
}
