/**
 * 连接屏：连不上的时候摆出来，让人选本机还是远端（地址 + 密钥）。
 *
 * 什么时候会看到它：上一次那一台连不上（本机起不来、远端没应/令牌不对），或者用户在上一次连接屏上
 * 选了「本机」而那一趟也没成。**它不是首启的第一屏** —— 一次都没连过的人敲 `ai` 直接进本机那一台
 * （`connect-plan.ts` 第 2 条）：本机是拉起就能连的，先摆一屏问「连哪儿」只会多一步。
 *
 * 三个阶段的次序是「地址 → 令牌 → 要不要记住」，与旧版一样（`reference/cli/src/tui/screens/connect.tsx`），
 * 多出来的是最后一问：**令牌要不要落盘由用户答**。那一问不是形式 —— 那一串是这台宿主对外的唯一凭据，
 * 写进一个明文 json 是用户该知道的事（旧版 `@ai-zen/agents-client` 的 `settings.ts` 就是把它做成一个
 * 选择，不是默认）。所以「不记」是第一项、默认高亮：选错一次的代价只是下次再填一遍，反过来则是把
 * 凭据悄悄写到盘上。
 *
 * 从不做什么：不自己连（`connect` 是外面给的，连上了连同那条连接一起交回来，不重连第二次）、
 * 不自己存令牌（这一屏只把「记住 / 不记」带回去，写文件在连接门那一层）、不悄悄改连另一台
 * （选了远端却连不上，就把原因摆出来重选，绝不落到本机）。
 */
import { Box, Text, useApp, useInput, useWindowSize } from "ink";
import { useEffect, useRef, useState } from "react";

import type { ConnectPlan, StoredConnection } from "../../connect-plan.js";
import { failureText } from "../../failure.js";
import { t } from "../../i18n/index.js";
import { normalizeAddress } from "../../server-address.js";
import type { HostHandles } from "../../server-client/index.js";
import { SelectList, Spinner, type SelectItem } from "../components.js";
import { PromptScreen } from "../config-wizard/index.js";
import { theme } from "../theme.js";

/** 连一次的结果：连上了就连那条连接一起交回（不再连第二次），没成是一句成品句子 */
export type ConnectAttempt =
  | { readonly ok: true; readonly host: HostHandles }
  | { readonly ok: false; readonly reason: string };

export type ConnectScreenResult =
  | { kind: "connected"; plan: ConnectPlan; host: HostHandles; rememberToken: boolean }
  /** 选了本机：由门外那一层摆出拉起那一屏（那一屏不在这一屏里面开，两个 ink 实例会抢 stdin） */
  | { kind: "chosen"; plan: ConnectPlan }
  | { kind: "exit" };

export interface ConnectScreenProps {
  /** 上次连的那一台：预填地址与令牌（只预填记住过的那一串） */
  initial: StoredConnection | null;
  /** 为什么摆出这一屏（一句成品句子），没有就是首启 */
  reason?: string;
  connect: (plan: ConnectPlan) => Promise<ConnectAttempt>;
  /** 结局交到哪儿（不给就是 ink 的 `exit`）：用例要接得住它，不去动 ink 的退出通道 */
  onResult?: (result: ConnectScreenResult) => void;
  terminalSize?: { columns: number; rows: number };
}

type Choice = "local" | "remote" | "retry" | "exit";

type Phase = "choice" | "address" | "token" | "remember" | "pending";

export function ConnectScreen(props: ConnectScreenProps) {
  const windowSize = useWindowSize();
  const columns = props.terminalSize?.columns ?? windowSize.columns ?? 80;
  const rows = props.terminalSize?.rows ?? windowSize.rows ?? 24;
  const { exit } = useApp();
  const finish = props.onResult ?? exit;

  const [phase, setPhase] = useState<Phase>("choice");
  const [reason, setReason] = useState<string | undefined>(props.reason);
  const [lastTried, setLastTried] = useState<ConnectPlan | null>(initialPlanOf(props.initial));
  const [addressError, setAddressError] = useState<string | null>(null);
  const [token, setToken] = useState(initialTokenOf(props.initial));
  // 用户上次答的那一句「记住密码」：重试沿用它（重试不是一次新的回答）
  const [rememberToken, setRememberToken] = useState(initialRememberOf(props.initial));

  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const submit = async (plan: ConnectPlan, remember: boolean): Promise<void> => {
    setLastTried(plan);
    setRememberToken(remember);
    setPhase("pending");
    let failure: string | null;
    let host: HostHandles | null = null;
    try {
      const attempted = await props.connect(plan);
      failure = attempted.ok ? null : attempted.reason;
      if (attempted.ok) host = attempted.host;
    } catch (error) {
      failure = failureText(error);
    }
    if (!alive.current) return;
    if (failure === null && host !== null) {
      finish({
        kind: "connected",
        plan,
        host,
        rememberToken: remember,
      } satisfies ConnectScreenResult);
      return;
    }
    setReason(failure ?? t("connect.connecting"));
    setPhase("choice");
  };

  useInput((input, key) => {
    if (key.ctrl && input === "c") finish({ kind: "exit" } satisfies ConnectScreenResult);
    else if (key.escape && (phase === "choice" || phase === "pending"))
      finish({ kind: "exit" } satisfies ConnectScreenResult);
  });

  if (phase === "address") {
    return (
      <PromptScreen
        key="connect-address"
        columns={columns}
        rows={rows}
        title={t("connect.addressTitle")}
        details={[t("connect.addressHelp")]}
        initialValue={lastTried?.mode === "remote" ? lastTried.url : ""}
        error={addressError}
        hints={[
          ["Enter", t("connect.continue")],
          ["Esc", t("connect.back")],
        ]}
        onSubmit={(raw) => {
          // 归一化与形状判据都在 `server-address.ts` 一处：这里要的只是「敲错当场说」
          let url: string;
          try {
            url = normalizeAddress(raw);
          } catch (error) {
            setAddressError(failureText(error));
            return;
          }
          setAddressError(null);
          setLastTried({ mode: "remote", url });
          setPhase("token");
        }}
        onCancel={() => setPhase("choice")}
      />
    );
  }

  if (phase === "token") {
    const url = lastTried?.mode === "remote" ? lastTried.url : "";
    return (
      <PromptScreen
        key="connect-token"
        columns={columns}
        rows={rows}
        title={t("connect.tokenTitle")}
        details={[t("connect.tokenHelp")]}
        initialValue={token}
        mask
        hints={[
          ["Enter", t("connect.connect")],
          ["Esc", t("connect.back")],
        ]}
        onSubmit={(raw) => {
          const trimmed = raw.trim();
          setToken(trimmed);
          setLastTried({
            mode: "remote",
            url,
            ...(trimmed === "" ? {} : { token: trimmed }),
          });
          setPhase("remember");
        }}
        onCancel={() => setPhase("choice")}
      />
    );
  }

  if (phase === "remember") {
    const plan = lastTried;
    const items: SelectItem<boolean>[] = [
      { value: false, label: t("connect.rememberNo"), hint: t("connect.rememberNoHint") },
      { value: true, label: t("connect.rememberYes"), hint: t("connect.rememberYesHint") },
    ];
    return (
      <Box flexDirection="column" paddingX={1}>
        <Text color={theme.accent} bold>
          {t("connect.rememberTitle")}
        </Text>
        <Text color={theme.dim} wrap="wrap">
          {t("connect.rememberHelp")}
        </Text>
        <Text> </Text>
        <SelectList
          items={items}
          columns={columns}
          onSelect={(remember) => {
            if (plan !== null) void submit(plan, remember);
          }}
        />
        <Text> </Text>
        <Text color={theme.faint}>{t("connect.keys")}</Text>
      </Box>
    );
  }

  const items: SelectItem<Choice>[] = [
    { value: "local", label: t("connect.local"), hint: t("connect.localHint") },
    { value: "remote", label: t("connect.remote"), hint: t("connect.remoteHint") },
    ...(reason !== undefined && lastTried !== null && lastTried.mode === "remote"
      ? [{ value: "retry" as const, label: t("connect.retry"), hint: labelOf(lastTried) }]
      : []),
    { value: "exit", label: t("connect.exit"), hint: t("connect.exitHint") },
  ];

  return (
    <Box flexDirection="column" paddingX={1}>
      <Text color={theme.accent} bold>
        {t("connect.title")}
      </Text>
      {reason !== undefined ? (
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
            if (choice === "local") {
              finish({ kind: "chosen", plan: { mode: "local" } } satisfies ConnectScreenResult);
            } else if (choice === "remote") {
              setPhase("address");
            } else if (choice === "retry" && lastTried !== null) {
              void submit(lastTried, rememberToken);
            } else {
              finish({ kind: "exit" } satisfies ConnectScreenResult);
            }
          }}
        />
      )}
      <Text> </Text>
      <Text color={theme.faint}>{t("connect.keys")}</Text>
    </Box>
  );
}

/** 上次记住的那一台 → 这一屏的预填（没记过就是 `null`：第一屏问的就是「连哪儿」） */
function initialPlanOf(stored: StoredConnection | null): ConnectPlan | null {
  if (stored === null) return null;
  if (stored.mode === "local") return { mode: "local" };
  return {
    mode: "remote",
    url: stored.url,
    ...(stored.token === undefined ? {} : { token: stored.token }),
  };
}

/** 上次答过「记住」才算记住：没答过 / 说了不记，重试也照「不记」办 */
function initialRememberOf(stored: StoredConnection | null): boolean {
  return stored !== null && stored.mode === "remote" && stored.rememberToken;
}

/** 只预填记住过的那一串：说过「不记」的令牌本来就不在文件里，屏上自然是空的 */
function initialTokenOf(stored: StoredConnection | null): string {
  return stored !== null && stored.mode === "remote" ? (stored.token ?? "") : "";
}

/** 「重试」那一行后面跟的地址（不印令牌：那一行要上屏） */
function labelOf(plan: ConnectPlan): string {
  return plan.mode === "remote" ? plan.url : t("connect.local");
}
