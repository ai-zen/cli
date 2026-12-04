/**
 * 连接屏 —— 首启与「连不上」共用的一块屏。
 *
 * 两种形态只差一行字
 *
 * | 形态 | 触发 | 屏上多的那一行 |
 * |---|---|---|
 * | 首启 | 没配过任何连接（`<aiZenDir>/cli/connection.json` 不存在） | 一句「第一次用，先选一个宿主」 |
 * | 失败 | 上次那台这次没连上（或命令行给的地址连不上） | 本次尝试的原因（人话） |
 *
 * 其余完全一致：` 本机 ` / ` 远程 ` / ` 重试 ` / ` 退出 `。做成两个屏只会让两条路各修各的 bug
 * —— 而它们要修的是同一批。
 *
 * 它自己负责「再试一次」（只对远程）
 *
 * 「提交」= 调 `props.connect()` 试一次：通了就 `exit({kind:"connected"})` 交给宿主；不通就把
 * 原因留在屏上、回到选择（不重建本屏）。重试放在屏里而不是宿主那一层重挂一遍，是为了
 * 不闪屏：一次失败的尝试只该多一行原因。
 *
 * 选「本机」不在本屏上试
 *
 * 本机那条路上要做的事（拉起宿主，可能要下载）有自己的屏（`host-download.tsx`）：
 * 阶段、失败、重试、取消都在那一块上。所以这里选完「本机」只把那份设置交出去
 * （`{kind:"chosen"}`），由连接门接上那块屏 —— 在本屏的 spinner 底下默默下一份宿主是错的。
 *
 * 退出只有一条路
 *
 * `Esc` / `Ctrl+C` / 选「退出」三者都调 `onExit()`，宿主据此收摊 farewell。没有「悄悄退化成
 * 本地连接」这条 —— 那正是这套东西要消灭的静默行为。
 */

import { Box, Text, useApp, useInput, useWindowSize } from "ink";
import { useEffect, useRef, useState } from "react";
import {
  normalizeAddress,
  parseAddress,
  settingsLabel,
  type ConnectionSettings,
} from "../../server-client/index.js";
import { t } from "../../i18n/index.js";
import { SelectList, Spinner, type SelectItem } from "../components.js";
import { theme } from "../theme.js";
import { PromptScreen } from "../config-wizard/index.js";

/** 屏的结局：用户选定了一份设置 / 屏上已经验过（远程）/ 用户放弃 */
export type ConnectScreenResult =
  /** 本机：选定但没验（拉起与验证在下载屏上） */
  | { kind: "chosen"; settings: ConnectionSettings }
  /** 远程：屏上已经试通了 */
  | { kind: "connected"; settings: ConnectionSettings }
  | { kind: "exit" };

export interface ConnectScreenProps {
  /** 上次那份（预填远程表单、也是「重试」的对象）；首启是 `null` */
  initial: ConnectionSettings | null;
  /** 本次尝试的失败原因（首启形态没有） */
  reason?: string;
  /** 试连一次：`null` = 连上了 */
  connect: (settings: ConnectionSettings) => Promise<string | null>;
  /** 测试用的固定尺寸（缺省按真实窗口） */
  terminalSize?: { columns: number; rows: number };
}

/** 选择项的值 */
type Choice = "local" | "remote" | "retry" | "exit";

/** 屏内的阶段（`pending` 期间不接受选择） */
type Phase = "choice" | "address" | "token" | "pending";

export function ConnectScreen(props: ConnectScreenProps) {
  const windowSize = useWindowSize();
  const columns = props.terminalSize?.columns ?? windowSize.columns ?? 80;
  const rows = props.terminalSize?.rows ?? windowSize.rows ?? 24;
  const { exit } = useApp();

  const [phase, setPhase] = useState<Phase>("choice");
  const [reason, setReason] = useState<string | undefined>(props.reason);
  /**
   * 最近一次提交过的那一份 —— 「重试」的对象与远程表单的预填都用它。
   *
   * 不能直接用 `props.initial`：用户在屏上改成另一个地址、试了一次没通，这时他要重试的是
   * 刚填的那个，不是上次盘上那份。
   */
  const [lastTried, setLastTried] = useState<ConnectionSettings | null>(props.initial);
  const [addressError, setAddressError] = useState<string | null>(null);

  /** 卸载之后不再 setState（探活是异步的，用户可能已经按 Esc 走了） */
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const submit = async (settings: ConnectionSettings) => {
    setLastTried(settings);
    setPhase("pending");
    /**
     * 把拒绝也当成「一句原因」。
     *
     * `props.connect` 通常不抛（探活已经把错误翻成了人话），但万一它抛了，`void submit()`
     * 里那个 promise 就没人接 —— 屏会停在 spinner 上永远转，而进程活着、什么都不说（这个仓里
     * 最讨厌的那种错）。这里接住，它只是多一行原因。
     */
    let failure: string | null;
    try {
      failure = await props.connect(settings);
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    if (!alive.current) return;
    if (failure === null) {
      exit({ kind: "connected", settings } satisfies ConnectScreenResult);
      return;
    }
    setReason(failure);
    setPhase("choice");
  };

  // 两个键分工：`Ctrl+C` 一律退出程序；`Esc` 退一层。
  //
  // `address` / `token` 那两个输入框自己的 `onCancel` 已经回到 `choice`（PromptScreen 的
  // `onCancel`），所以这里只接手「上面已经没有层」的那两档：`choice` 与 `pending`。
  // 同一个 Esc 事件两个处理器都会收到，此刻 `phase` 还是旧值 —— 于是输入框那一档这里不会退，
  // 正好让给内层去退一层。
  useInput((input, key) => {
    if (key.ctrl && input === "c") exit({ kind: "exit" } satisfies ConnectScreenResult);
    else if (key.escape && (phase === "choice" || phase === "pending"))
      exit({ kind: "exit" } satisfies ConnectScreenResult);
  });

  if (phase === "address") {
    return (
      <PromptScreen
        // `key` 不能省：两个阶段渲染的是同一个组件类型，React 会复用它的内部 state
        // （`value` / `mask`），于是令牌框里会带着上一屏敲的地址。
        // 配置向导那边用的是 `key={`apiKey:${endpoint.id}`}`，同一个理由。
        key="connect-address"
        columns={columns}
        rows={rows}
        title={t("connect.addressTitle")}
        details={[t("connect.addressHelp")]}
        initialValue={lastTried?.url ?? ""}
        error={addressError}
        hints={[
          ["Enter", t("connect.continue")],
          ["Esc", t("connect.back")],
        ]}
        onSubmit={(raw) => {
          const address = normalizeAddress(raw);
          try {
            // 形状判据只问包里那一份（占位符 / IPv6 / 子路径都在那里）
            parseAddress(address);
          } catch (error) {
            setAddressError((error as Error).message);
            return;
          }
          setAddressError(null);
          setLastTried({
            mode: "remote",
            url: address,
            ...(lastTried?.token ? { token: lastTried.token } : {}),
          });
          setPhase("token");
        }}
        onCancel={() => setPhase("choice")}
      />
    );
  }

  if (phase === "token") {
    const address = lastTried?.url ?? "";
    return (
      <PromptScreen
        key="connect-token"
        columns={columns}
        rows={rows}
        title={t("connect.tokenTitle")}
        details={[t("connect.tokenHelp")]}
        initialValue={lastTried?.token ?? ""}
        mask
        hints={[
          ["Enter", t("connect.connect")],
          ["Esc", t("connect.back")],
        ]}
        onSubmit={(raw) => {
          const token = raw.trim();
          void submit({
            mode: "remote",
            url: address,
            ...(token ? { token } : {}),
          });
        }}
        onCancel={() => setPhase("choice")}
      />
    );
  }

  const items: SelectItem<Choice>[] = [
    { value: "local", label: t("connect.local"), hint: t("connect.localHint") },
    { value: "remote", label: t("connect.remote"), hint: t("connect.remoteHint") },
    // 「重试」只给远程：本机的重试在下载屏上（那里看得见阶段与真实原因）
    ...(reason && lastTried && lastTried.mode === "remote"
      ? [
          {
            value: "retry" as const,
            label: t("connect.retry"),
            hint: settingsLabel(lastTried),
          },
        ]
      : []),
    { value: "exit", label: t("connect.exit"), hint: t("connect.exitHint") },
  ];

  return (
    <Box flexDirection="column" paddingX={1}>
      <Text color={theme.accent} bold>
        {t("connect.title")}
      </Text>
      {reason ? (
        <Text color={theme.error} wrap="wrap">
          {`✖ ${reason}`}
        </Text>
      ) : (
        <Text color={theme.dim} wrap="wrap">
          {t("connect.firstRunHint")}
        </Text>
      )}
      <Text> </Text>
      {phase === "pending" ? (
        <Spinner label={t("connect.connecting")} />
      ) : (
        <SelectList
          items={items}
          columns={columns}
          onSelect={(choice) => {
            if (choice === "local")
              exit({ kind: "chosen", settings: { mode: "local" } } satisfies ConnectScreenResult);
            else if (choice === "remote") setPhase("address");
            else if (choice === "retry" && lastTried) void submit(lastTried);
            else exit({ kind: "exit" } satisfies ConnectScreenResult);
          }}
        />
      )}
      <Text> </Text>
      <Text color={theme.faint}>{t("connect.keys")}</Text>
    </Box>
  );
}
