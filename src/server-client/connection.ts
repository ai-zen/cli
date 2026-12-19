/**
 * 一条能连上宿主的连接：发现它（或按地址找到它）、连上它，此后这条连接自己按同一个地址重连。
 *
 * 两台来路走**同一个口**（{@link openHost}）：本机那一台（发现文件 + `v2/run/token`）与远端那一台
 * （地址 + 令牌，`--server` / `AI_ZEN_SERVER_URL` / 连接屏）。为远端再写一套连接是这一层最不应做的事 ——
 * 两套的差别只有「地址与令牌从哪儿来」，连上之后的握手、过程表、错误折叠、判死都是一模一样。
 *
 * 这一层**自己只做三件事**，其余全交给 `@ai-zen/agents-sdk/server-client`：
 *
 * 1. 把「数据根」定下来（`AI_ZEN_DIR`，再没有就是 `~/.ai-zen`），换成那几份固定位置的路径
 *    （`pathsFor`）。路径不在这里拼：发现文件叫 `v2/run/host.json`、库叫 `ai-zen.db` 这些名字
 *    写在 SDK 的 `host/paths.ts` 一处，客户端与宿主读的是同一份 —— 这里再拼一遍，某一版改了名字
 *    就会变成「客户端说没有宿主，而宿主明明在跑」。
 * 2. 拿到那台宿主：本机那一台走 `ensureHost` 读发现文件、探活、不在就在后台拉起一台（含按 pin 走 `npx`、
 *    认退出码 75 再拉一次、等新的发现文件写出来）；按地址连的那一台不读发现文件、不拉起任何东西。
 *    拉起是**唯一**会起子进程的地方，也是**唯一**要用「宿主入口」那一格的地方
 *    （{@link OpenHostOptions.entry}）。
 * 3. 连上去：`connectHostApi(url, { token }, HOST_ROUTES)` 一手把连接、传输与调用口接好，并且**每一条
 *    失败都已经折成 `ClientError`**（`category` / `code` / `message` / `details?`，`connection_lost` 那一档
 *    自带一句中文）。所以这一侧不再包一层自己的错误类型，也不再自己折一遍 —— 折第二次会把原句与
 *    `cause` 链一起埋掉。第三样是「这一版认得哪几张模块表」，静态写全（见 `HOST_ROUTES` 那一格）；
 *    连上之后顺手问一趟 `host.initialize`，把「这一台装了哪几颗」留在 {@link HostHandles.modules} 上。
 *
 * 唯一一句不是 `ClientError` 的是「这一串令牌读不到 / 没给」：那是本机上或命令行上的一个事实，不是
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
import {
  handoffProcedures,
  guardProcedures,
  mcpProcedures,
  upgradesProcedures,
} from "@ai-zen/agents-sdk";
import type { ProcedureTable } from "@ai-zen/agents-sdk";
import { connectHostApi, ensureHost, localToken } from "@ai-zen/agents-sdk/server-client";
import type { HostApiOf, HostConnection, HostLaunchStage } from "@ai-zen/agents-sdk/server-client";

import { isLoopbackHost, normalizeAddress, remoteTokenReason } from "../server-address.js";
import { AGENTS_HOST_RANGE } from "../version.js";

/**
 * 这一版认得的**每一张模块过程表**：交给 `connectHostApi` 的就是这字面的一组，`HostApiOf` 的类型也从
 * 这一组派生（`HostApiOf` 按元组逐项折，给一个普通数组字面量会被推成 `T[]`，于是「我认哪几张」这件事
 * 在类型上就丢了）。
 *
 * 为什么不按 `host.initialize` 的 `modules` 挑：`modules` 是**运行期值**，而这一格是**类型参数** ——
 * 照快照挑，要么每个调用点退化成 `any`、要么在 `HostApiOf` 上打一个断言，两样都把「抄错一个名字就在
 * 编译期红」这件唯一的好处丢掉。而传多了不改线上行为（`connectHostApi` 头一段就写着）：宿主没装那一颗，
 * 调用时拿到的是 `procedure-missing`（一句明确的失败，不是静默）；给少了才是坏的那一边 ——
 * `api["config.mcp.list"]` 取到 `undefined`，报的是一句 `is not a function`，谁也不知道问题在表上。
 *
 * **不装的模块：表照传、调用由宿主答 `procedure-missing`、入口按快照（{@link HostHandles.modules}）不
 * 露出。** 最后那一句是这个决定的一半：传了全集而不看快照，等于把「不装就没有」变成「装了才没有」。
 *
 * 四张都在这儿了（`TRD.md` §9 那张模块表的四行，与宿主装的那四颗一一对应）：两张表
 * （`guardProcedures` / `mcpProcedures`）到 `@ai-zen/agents-sdk@6c09d90d` 才从根上转出，那之前
 * `session.updateThresholds` 与 `config.mcp.*` 这四条名字客户端调不到 —— D2 的
 * `tui/config-wizard/mcp-calls.ts` 与 F 的 `commands/handlers.ts`（`mcpEntriesOf`）那两处「按名字问」的
 * 绕法是同一个缺口的创可贴，这一笔之后可以撕了（改走 `api["config.mcp.*"]`）。
 */
const HOST_ROUTES = [
  handoffProcedures, // handoff 那一颗：交接那四条
  guardProcedures, // guard 那一颗：`session.updateThresholds`
  mcpProcedures, // mcp 那一颗：`config.mcp.list` / `.update` / `.delete`
  upgradesProcedures, // upgrades 那一颗：`host.upgrade`（它从核心表搬进了模块表）
] as const satisfies readonly ProcedureTable[];

/**
 * 一条连着的宿主。
 *
 * `url` 与 `version` 是**打开那一刻**发现文件上那两格，此后不跟着变（这条连接不换地址，所以它们也就是
 * 这条连接连的那一台）。要「此刻连的是哪一台」的准数，重新读一次发现文件（`readHostFile` 在
 * `@ai-zen/agents-sdk/server-client` 上），不要拿这两格去判「宿主还是不是原来那台」。
 */
export interface HostHandles {
  /**
   * 这一条是**怎么连上的**：本机那一台（发现文件 + 拉起）还是按地址连的那一台。
   *
   * 这一格不是进制：它管「上次进的是哪个项目」那份记忆的键（本机那一格是 `local`），也管客户端能从
   * 这条路上做哪些事（拉起那一趟 `ensureHost` 只在本机那一台上有）。**它不回答「那一台升得了吗」** ——
   * 那一格是 {@link HostHandles.launcher}：按地址连的那一台也可能有人替它装包再拉起。
   */
  readonly mode: "local" | "remote";
  /**
   * 那一台自报的 `host.initialize.launcher`：**这台机器上有没有人能在装完包之后把它重新拉起来**。
   *
   * 三态：`true`（有）、`false`（没有）、`undefined`（旧宿主没有这一格 —— 不知道）。只有 `true` 才说明
   * 远端 `/upgrade` 走得通；`false` 与「不知道」按同一条路收场（明说做不了），因为升级会让宿主写下 pin
   * 然后退出，而没人拉它的话屏幕上就是「已经关掉了、界面还在转圈」（PRD 4.5）。
   */
  readonly launcher: boolean | undefined;
  /**
   * 按过程表派生的调用口：`api["session.history"].query({ sessionId })`。
   *
   * 核心表 + 上面 `HOST_ROUTES` 那一组模块表：**这一版认得的每一张都在里面**，静态写全。所以宿主的
   * 装法不动这一格的类型 —— 「这一台装没装那一颗」是运行期的事实，读 {@link HostHandles.modules}。
   */
  readonly api: HostApiOf<typeof HOST_ROUTES>;
  /** 连上的地址（`ws://…`），打开那一刻那一台 */
  readonly url: string;
  /** 那一台自报的版本号 */
  readonly version: string;
  /** 数据根下那几份固定位置：后续几笔要读日志、要报「数据根在哪」时从这里取，不重新拼 */
  readonly paths: HostPaths;
  /**
   * 这一台根上装着的**模块名**（`host.initialize` 的 `modules`：`"handoff"` / `"guard"` / `"mcp"` /
   * `"upgrades"` …）。`TRD.md` §10 说的那条快照，用途只有一件：**界面按它决定露不露那个入口**。
   *
   * 它**不**决定调用口上有哪些名字 —— 那几张表是静态全传的（理由写在 `HOST_ROUTES` 那一格）：没装那一颗
   * 的宿主，调它的过程拿到的是 `procedure-missing`（明确的失败），但界面不该先把入口画出来再让用户撞上
   * 那句话。
   */
  readonly modules: readonly string[];
  /**
   * 这一台此刻认得的**过程名**（同一个握手的 `procedures`，含订阅）。`modules` 说「装了哪几颗」，
   * 这一格说「那几颗各自登记了哪些名字」—— 要按名字问（而不是按模块名判）时读这一格。
   */
  readonly procedures: readonly string[];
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
   * 按地址连那一台（`--server` / `AI_ZEN_SERVER_URL` / 连接屏上填的 / 上次记住的那一台）。
   *
   * 给了它就不读发现文件、也不拉起任何东西：这是「连那一台」，不是「本机那一台」。地址的归一化在
   * `server-address.ts` 一处，这里接到手上时再归一一次也是那一个函数 —— 调用方可能直接把命令行上那
   * 一串递进来。
   */
  readonly url?: string;
  /**
   * 拉起的进度（只有本机那一台有：`ensureHost` 的阶段，外加这一层在握完手之后报的 `connected`）。
   *
   * 按地址连的那一路只会报 `connected`（没有拉起这回事）—— 屏幕上因此不会为一次直连闪一行假的进度。
   */
  readonly onStage?: (stage: HostLaunchStage) => void;
  /**
   * 取消拉起（用户在进度屏上按了 Esc）。只影响「拉起」那一段：已经起来的宿主不跟着走。
   */
  readonly signal?: AbortSignal;
  /**
   * 宿主那一份可执行入口：`ensureHost` 拉起宿主时再跑一遍的就是它（`node <入口> app --ai-zen-dir … --port 0`）。
   *
   * **这是宿主入口，不是本进程的入口。** 命令行自己的 `argv[1]` 是 `dist/index.js`，照那一格去拉会得到
   * 一个「在后台 App 的位置上跑起客户端、又去连宿主」的进程 —— 真正的宿主一台都没起，现象只是发现文件
   * 一直不出现，日志里没有一句真话。
   *
   * 不给就交给 SDK 按本进程的 `argv[1]` 猜（那个猜只对 ACP 那一路成立：它的入口本来就是宿主），
   * 所以凡是不起在宿主入口上的进程都得显式给这一格。入口怎么解析见 `src/stdio.ts` 的 `hostEntry()`：
   * 走宿主包自己的 `exports`，不拼路径。
   */
  readonly entry?: string;
  /**
   * 宿主那一版的版本范围（{@link AGENTS_HOST_RANGE}）：本地没有那一份宿主时用它去
   * `npx -y @ai-zen/agents-host@<range>`。不给就用构建期烘进来的那一格（`version.ts`）。
   */
  readonly range?: string;
  /**
   * 这条连接要交的那一串令牌（宿主对每一次调用都要它，`connectHost` 那一层的握手）。
   *
   * 不给就是**本机**那一串：`<数据根>/v2/run/token`，由本机实例启动时写下来（`ensureLocalToken`），
   * 读法只有一处（SDK 的 `localToken`）—— 在这一层再拼一次文件名，那一处改名之后就变成「客户端说没令牌，
   * 而文件明明在」。
   *
   * 远端那一台要交什么由调用方给：那一串与本机的数据根无关，在这一层猜就是猜错（`connectHostApi` 的
   * 注释写着同一句话）。回环地址上不给时仍会读本机那一串 —— 那一条地址指的就是这台机器上的一条连接。
   */
  readonly token?: string;
  /**
   * 断多久算「宿主不在了」（SDK 那一格 `HOST_GONE_AFTER_MS`，缺省五秒）。原样交给 `connectHostApi`。
   *
   * 只有用例会给：有一条用例要真等一次判死（宿主被杀 → 流以 `lost` 收场），五秒换不来任何别的信息。
   * 生产不传 —— 不给就是 SDK 那一格缺省。
   */
  readonly goneAfterMs?: number;
  /**
   * 读此刻的钟（毫秒）：原样交给 `connectHostApi`，本机那一台与按地址连的那一台走的是同一格。不给就是
   * `Date.now` —— 那是那一层的**默认实现**，不是兜底。
   *
   * 这一层自己一次都不读它，也改不了任何判据：它在整条路上只有一个去处，即 `HostConnection.lostAt`
   * （连接断开那一刻写下的那个数）。「注进去的那一格真的落在连接上」这一条判据靠的就是它。
   */
  readonly now?: () => number;
}

/**
 * 连上一台宿主：活着就直连，不在就拉起一台再连；给了 `url` 就是按地址连那一台（不发现、不拉起）。
 *
 * 第一次连不上（既没有活的、也拉不起来、或者拉起来的那个地址不接连接、或者按地址那一台不应）就把
 * `ClientError` 上抛 —— 调用方那一边没有事情可做，把失败原话带上去比留一条「等着重连」的空连接诚实。
 *
 * 本机那一份数据根上没有令牌时抛一句普通的 `Error`（不是 `ClientError`）：那是一台没把令牌交付
 * 出来的本机，不是宿主说了什么（见文件头）。
 */
export async function openHost(options: OpenHostOptions = {}): Promise<HostHandles> {
  const paths = pathsFor(options.dataRoot ?? resolveDataRoot());
  // 按地址连那一台：不读发现文件、不拉起任何东西。本条路的令牌只认显式给的（或者回环地址上本机
  // 那一串 —— `--server 127.0.0.1:8790` 是同一个数据根上的另一条连接），其余情形一句就说清
  if (options.url !== undefined) return await openRemote(options, paths);

  const entry = options.entry;
  const range = options.range ?? AGENTS_HOST_RANGE;
  const at = await ensureHost(paths, {
    ...(entry === undefined ? {} : { entry }),
    ...(range === "" ? {} : { range }),
    ...(options.onStage === undefined ? {} : { onStage: options.onStage }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  // 这一次是我们拉起来的：放开引用，不然这个 ChildProcess 句柄会替一台不归本进程管的宿主把事件
  // 循环撑着（命令行跑完退不掉，就是这一格漏了）
  at.spawned?.unref();
  const token = options.token ?? localToken(paths.tokenFile);
  if (token === "") {
    throw new Error(
      `连不上宿主：数据根「${paths.dataRoot}」下没有那一串令牌（${paths.tokenFile}）。` +
        `本机实例启动时会写它；文件不在，多半是这台机器上还没有谁起过宿主。`,
    );
  }
  return await dial(
    at.info.url,
    token,
    paths,
    at.info.version,
    "local",
    options.onStage,
    options.now,
    options.goneAfterMs,
  );
}

/**
 * 按地址连那一台。
 *
 * 回环地址上没给令牌时读本机那一串：`--server 127.0.0.1:8790` 指的是这台机器上的一条连接，那一串
 * 就在同一个数据根里。别的地址一律要显式给 —— 拿本机那一串去试一台别人的宿主，得到的是「令牌无效」，
 * 而那句话说错了对象（真正的事实是「你没带令牌」）。
 */
async function openRemote(options: OpenHostOptions, paths: HostPaths): Promise<HostHandles> {
  const url = normalizeAddress(options.url ?? "");
  const token = options.token ?? (isLoopbackHost(url) ? localToken(paths.tokenFile) : "");
  if (token === "") throw new Error(remoteTokenReason(url, paths.tokenFile));
  // 远端那一台的版本号只能问出来（发现文件不在本机）：握手那一帧已经是这一条路已经拿到的读数
  const connected = await connectHostApi(
    url,
    {
      token,
      now: options.now,
      ...(options.goneAfterMs === undefined ? {} : { goneAfterMs: options.goneAfterMs }),
    },
    HOST_ROUTES,
  );
  const handshake = await handshakeOf(connected);
  options.onStage?.("connected");
  return handlesOf({
    connected,
    handshake,
    url,
    version: handshake.version,
    paths,
    mode: "remote",
  });
}

/** 连上之后的同一段尾巴：本机与远端一字不差（握手、进度、交回的那张把手） */
async function dial(
  url: string,
  token: string,
  paths: HostPaths,
  version: string,
  mode: "local" | "remote",
  onStage: ((stage: HostLaunchStage) => void) | undefined,
  now: (() => number) | undefined,
  goneAfterMs?: number,
): Promise<HostHandles> {
  const connected = await connectHostApi(
    url,
    { token, now, ...(goneAfterMs === undefined ? {} : { goneAfterMs }) },
    HOST_ROUTES,
  );
  const handshake = await handshakeOf(connected);
  // 「连上」那一步只有这里看得见（`ensureHost` 不连）—— 谁看得见那个边界谁报
  onStage?.("connected");
  return handlesOf({ connected, handshake, url, version, paths, mode });
}

/**
 * 握手那一趟：快照交给界面（`modules` / `procedures`），它不参与选表。
 *
 * 放在连上之后、交出去之前 —— 不读它就把「传了全集」变成「装了才没有」（见 `HOST_ROUTES` 那一格）。
 * 这一条在核心表里，答不上来的宿主这一版连不上，所以失败不吞；但要把这条连接关掉，不然它连着一个
 * 没人拿到的地址。
 */
async function handshakeOf(connected: {
  api: HostHandles["api"];
  close(): Promise<void>;
}): Promise<{
  modules: readonly string[];
  procedures: readonly string[];
  version: string;
  launcher: boolean | undefined;
}> {
  try {
    const handshake = await connected.api["host.initialize"].query();
    return {
      modules: handshake.modules,
      procedures: handshake.procedures,
      version: handshake.version,
      launcher: handshake.launcher,
    };
  } catch (cause) {
    await connected.close().catch(() => {});
    throw cause;
  }
}

function handlesOf(input: {
  connected: {
    api: HostHandles["api"];
    url: string;
    connection: HostConnection;
    close(): Promise<void>;
  };
  handshake: {
    modules: readonly string[];
    procedures: readonly string[];
    version: string;
    launcher: boolean | undefined;
  };
  url: string;
  version: string;
  paths: HostPaths;
  mode: "local" | "remote";
}): HostHandles {
  return {
    mode: input.mode,
    api: input.connected.api,
    url: input.url,
    version: input.version,
    paths: input.paths,
    modules: input.handshake.modules,
    procedures: input.handshake.procedures,
    launcher: input.handshake.launcher,
    connection: input.connected.connection,
    close: () => input.connected.close(),
  };
}
