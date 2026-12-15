/**
 * 进界面之前那一步「连上宿主」：先试上次那一台，不成才摆屏 —— 连接屏选本机还是远端、远端填地址与
 * 令牌、本机走拉起那一屏（五档进度）。
 *
 * 次序（旧版 `reference/cli/src/tui/connection-gate.ts` 的同一个循环，两处屏换成了今天这两块）：
 *
 * 1. 这一趟连哪儿：显式地址（`--server` / `AI_ZEN_SERVER_URL`）→ 记住的那一台（`connection.json`）→
 *    本机（`connect-plan.ts`）。**先试一次**：能连上就不摆屏；
 * 2. 连不上就摆连接屏，把那一句真原因摆出来（不是一句「连接失败」）；
 * 3. 用户在连接屏上选本机 → 摆拉起那一屏（进度五档）→ 成了就连上，不成把原因带回连接屏；
 * 4. 选远端 → 屏里自己试（地址 + 令牌 + 记住密码那一问）→ 成了就把「上次连的是哪一台」记下；
 * 5. 屏上选退出就是退出：不是失败，也不进界面。
 *
 * 三条它保证的事：
 *
 * 1. **不悄悄改连本机**：这一层最坏的失败方式 —— 屏幕上什么错都没有，人却在别人的项目里说话。
 *    `--server` 指的那一台连不上，就摆连接屏并在上面写它为什么连不上；用户不选本机就绝不落到本机；
 * 2. **重试是按键，不是策略**：这一层自己不重试。拉起那一屏的 `R` 与连接屏的「重试」是用户按的，
 *    在这一层是「又是一次调用」；
 * 3. **记住的只有用户答过的那一份**：只有连接屏交回来的方案才写进 `connection.json`（令牌跟着
 *    「记住密码」那一问走）。先试成功的那一趟不写 —— 那一台本来就是上次记着的。
 *
 * 从不做什么：不自己拼令牌（`openHost` 一处：显式给的、回环地址读本机那一串、别的地址缺了就说
 * 「要一串访问令牌」）、不自己读发现文件、不判断地址形状（`server-address.ts` 一处）。
 */
import type { ConnectPlan, StoredConnection } from "../connect-plan.js";
import { t } from "../i18n/index.js";
import { readConnection, resolveConnectPlan, saveConnection } from "../connect-plan.js";
import type { CliEnv } from "../env.js";
import { failureText } from "../failure.js";
import { openHost } from "../server-client/index.js";
import type { HostHandles, OpenHostOptions } from "../server-client/index.js";
import { hostEntry } from "../stdio.js";
import type { ConnectAttempt, ConnectScreenResult } from "./screens/connect.js";
import type { HostDownloadScreenResult, HostLaunchHooks } from "./screens/host-download.js";

export type { ConnectScreenResult, HostDownloadScreenResult };

/**
 * 摆出连接屏。`connect` 是「连一次这一台」：连上了那条连接一起交回（不重连第二次）。
 */
export type ShowConnectScreen = (input: {
  reason?: string;
  initial: StoredConnection | null;
  connect: (plan: ConnectPlan) => Promise<ConnectAttempt>;
}) => Promise<ConnectScreenResult>;

/** 摆出拉起那一屏（本机那一台）。`connect` 连上了回 `null`，没成回那一句原因 */
export type ShowHostDownloadScreen = (input: {
  connect: (hooks: HostLaunchHooks) => Promise<string | null>;
}) => Promise<HostDownloadScreenResult>;

export interface ConnectionGateDeps {
  env: CliEnv;
  warn: (line: string) => void;
  showConnect: ShowConnectScreen;
  showHostDownload: ShowHostDownloadScreen;
  /**
   * 怎么开那一条连接。缺省是 `openHost`（发现 / 拉起 / 连上三步都在它里面）。
   *
   * 用例换掉它：不打桩的话这一层会真的去起一个宿主子进程、或者真的去连一台远端。
   */
  open?: (options: OpenHostOptions) => Promise<HostHandles>;
}

export type ConnectionGateResult =
  | { readonly kind: "connected"; readonly host: HostHandles }
  /** 连不上且不再问（没有屏可摆时的最后一句：调用方写到 stderr 上、回 1） */
  | { readonly kind: "failed"; readonly reason: string }
  /** 用户在连接屏上选了退出：不是失败，也不进界面 */
  | { readonly kind: "exited" };

export async function settleConnection(deps: ConnectionGateDeps): Promise<ConnectionGateResult> {
  const open = deps.open ?? openHost;

  /** 连一次那一台：本机走拉起那一屏（那里看得见进度），远端就在这儿直连 */
  const attempt = async (plan: ConnectPlan): Promise<ConnectAttempt> => {
    if (plan.mode !== "local") return await connect(plan);
    // 拉起那一屏只交得回一句原因（它要的是「成了没成」）：那一条连接**从屏里接住**，不让它掉在
    // 那儿 —— 再连一次就是把同一条路走两遍，还要多挂一条没人关的连接
    let connected: HostHandles | null = null;
    const outcome = await deps.showHostDownload({
      connect: async (hooks) => {
        const attempted = await connect(plan, hooks);
        if (!attempted.ok) return attempted.reason;
        connected = attempted.host;
        return null;
      },
    });
    if (outcome.kind === "fallback") return { ok: false, reason: outcome.reason };
    // `connected` 却没有连接：那一屏只在连上的那一刻走这一支，走到这里说明这一层或者那一屏被改坏了。
    // 报一句「本机宿主没连上」比把一条没有连接的「成了」交上去诚实
    if (connected === null) return { ok: false, reason: t("download.cancelled") };
    return { ok: true, host: connected };
  };

  /** 走一趟 `openHost`：成功交回那一条连接，失败交回它那一句原话（不折成「连接失败」） */
  const connect = async (
    plan: ConnectPlan,
    hooks: Partial<HostLaunchHooks> = {},
  ): Promise<ConnectAttempt> => {
    try {
      return { ok: true, host: await open(openOptionsOf(deps.env, plan, hooks)) };
    } catch (error) {
      return { ok: false, reason: failureText(error) };
    }
  };

  const plan = await resolveConnectPlan(deps.env, deps.warn);
  let reason: string | undefined;
  const first = await attempt(plan);
  if (first.ok) return { kind: "connected", host: first.host };
  reason = first.reason;

  const stored = await readConnection(deps.env, deps.warn);
  while (true) {
    const outcome = await deps.showConnect({
      ...(reason === undefined ? {} : { reason }),
      initial: stored,
      connect: (chosen) => connect(chosen),
    });
    if (outcome.kind === "exit") return { kind: "exited" };
    if (outcome.kind === "connected") {
      await saveConnection(deps.env, outcome.plan, outcome.rememberToken === true, deps.warn);
      return { kind: "connected", host: outcome.host };
    }
    // 选了本机：摆拉起那一屏。成了就把「上次连的是本机」记下，不成把原因带回连接屏
    const attempted = await attempt(outcome.plan);
    if (attempted.ok) {
      await saveConnection(deps.env, { mode: "local" }, false, deps.warn);
      return { kind: "connected", host: attempted.host };
    }
    reason = attempted.reason;
  }
}

/**
 * 给 `openHost` 的那几格：数据根来自这一趟的事实（`--data-root` / `AI_ZEN_DIR` 由 `CliApp` 定下来，
 * 不在这里重新读环境）、宿主入口按包自己的 `exports` 解析（那一格在 `stdio.ts` 的 `hostEntry`）、
 * 远端那一台带地址与令牌。
 *
 * 本机的令牌那一格不传：那一串由 `openHost` 自己 `localToken` 读（`v2/run/token` 是拉起宿主那一刻
 * 才写下的，传早了传的是空）。
 */
function openOptionsOf(
  env: CliEnv,
  plan: ConnectPlan,
  hooks: Partial<HostLaunchHooks> = {},
): OpenHostOptions {
  const entry = hostEntry();
  return {
    dataRoot: env.aiZenDir,
    ...(entry === undefined ? {} : { entry }),
    ...(plan.mode === "remote"
      ? {
          url: plan.url,
          ...(plan.token === undefined ? {} : { token: plan.token }),
        }
      : {}),
    ...(hooks.onStage === undefined ? {} : { onStage: hooks.onStage }),
    ...(hooks.signal === undefined ? {} : { signal: hooks.signal }),
  };
}
