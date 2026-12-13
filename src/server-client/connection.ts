/**
 * 一条能连上本机那台常驻宿主的连接：发现它、连上它、断了之后重新发现它。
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
 * 3. 连上去：`linkHost` 先连、之后一直在那条连接上换 url —— 宿主被判死（断满 SDK 那个上界）时
 *    它重新走一遍第 2 步，换到新地址上（宿主换了端口再起就是这一条救回来的）。
 *
 * 为什么先 `ensureHost` 一次、再交给 `linkHost`：`linkHost` 只交出一条连接，发现文件上那五格
 *（`pid` / `url` / `version` / `dataRoot` / `startedAt`）不交出来 —— 而界面要显示「连的是哪一台」。
 * 读那五格的唯一口在 `ensureHost` 的答复里，所以先走一趟拿回来；`linkHost` 里那一趟再读时 pid 已经
 * 活着，直接读回同一个地址，不会再拉起第二台。这里会出什么错：为省这一趟改成自己 `readFile` 那个
 * json，就等于把发现文件的形状与位置在本仓再写一遍（上面第 1 条否掉的正是这个）。
 *
 * 交回的那张调用口是 `hostApiOf(transportOf(link))`：过程名、入参、出参全部从 SDK 的过程表派生，这一层与
 * 后面几笔（TUI、命令、stdio）都不写任何一个过程名 —— 写死一个名字，表上改名之后这里是一句
 * 运行期的 `procedure-missing`，而编译期一句话都没有。
 */
import { pathsFor, resolveDataRoot } from "@ai-zen/agents-sdk/host";
import type { HostPaths } from "@ai-zen/agents-sdk/host";
import { ensureHost, hostApiOf, linkHost } from "@ai-zen/agents-sdk/server-client";
import type { HostApi, HostLink, HostTransport } from "@ai-zen/agents-sdk/server-client";

/**
 * 一条连着的宿主。
 *
 * `url` 与 `version` 是**打开那一刻**发现文件上那两格：之后 `linkHost` 万一因为宿主换了一台而换了
 * 地址，这两格不会跟着变（它只交连接）。要「此刻连的是哪一台」的准数，在那一笔做状态栏时再读一次
 * 发现文件，不要拿这两格去判「宿主还是不是原来那台」。
 */
export interface HostHandles {
  /** 按过程表派生的调用口：`api["session.history"].query({ sessionId })` */
  readonly api: HostApi;
  /** 连上的地址（`ws://…`），打开那一刻那一台 */
  readonly url: string;
  /** 那一台自报的版本号 */
  readonly version: string;
  /** 数据根下那几份固定位置：后续几笔要读日志、要报「数据根在哪」时从这里取，不重新拼 */
  readonly paths: HostPaths;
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
}

/**
 * 连上一台宿主：活着就直连，不在就拉起一台再连。
 *
 * 第一次连不上（既没有活的、也拉不起来、或者拉起来的那个地址不接连接）就上抛 —— 调用方那一边没有
 * 事情可做，把失败原话带上去比留一条「等着重连」的空连接诚实。此后的断线不走这一条：`linkHost`
 * 自己重新发现，这里不必再包一层重试环（重试环会把「拉不起来」变成一条忙碌的环：每一圈都可能起
 * 一个子进程、等一次发现文件）。
 */
export async function openHost(options: OpenHostOptions = {}): Promise<HostHandles> {
  const paths = pathsFor(options.dataRoot ?? resolveDataRoot());
  const entry = options.entry;
  const at = await ensureHost(paths, entry === undefined ? {} : { entry });
  // 这一次是我们拉起来的：放开引用，不然这个 ChildProcess 句柄会替一台不归本进程管的宿主把事件
  // 循环撑着（命令行跑完退不掉，就是这一格漏了）
  at.spawned?.unref();
  const link = await linkHost(paths);
  return {
    api: hostApiOf(transportOf(link)),
    url: at.info.url,
    version: at.info.version,
    paths,
    close: () => link.close(),
  };
}

/**
 * 把 `linkHost` 那条链接摆成 SDK 那一份 `HostTransport`（`hostApiOf` 的入参）。
 *
 * 差的只有 `subscribe` 那一处形状：`HostLink.subscribe` 是异步的（判死之后正在重新发现时，挂一条流
 * 要等「落在哪一条连接上」定下来），而 `HostTransport` 要的是「当场交回一条流」。这一处把 await 收进
 * 去，`settled` 与 `stop` 原样转手。
 *
 * 为什么不改用 `hostTransportOf(connection)`：那一份要的是一条 `HostConnection`，而这里手里是
 * `HostLink`（会换 url 的那一条）。两处各有一个「形状不对」的格子，这一处补的是其中一面。
 *
 * 这里会出什么错：`settled` 忘了转手（交回一个已经 resolve 的空 promise），调用方就等不到「对端
 * 答复过」这一格，把一条已经挂上的流当成没挂上、重挂一遍；`stop` 包成新函数而不是转给
 * `stream.stop()`，重复停就不再只走一次，对端会收到第二遍退订。
 */
function transportOf(link: HostLink): HostTransport {
  return {
    query: (name, input) => link.query(name, input),
    mutate: (name, input) => link.mutate(name, input),
    subscribe: async (name, input, onFrame, onEnd) => {
      const stream = await link.subscribe(name, input, onFrame, (end) => onEnd(end));
      return { settled: stream.settled, stop: () => stream.stop() };
    },
  };
}
