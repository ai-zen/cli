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

export type ConnectAttempt =
  | { readonly ok: true; readonly host: HostHandles }
  | { readonly ok: false; readonly reason: string };

export type ConnectScreenResult =
  | { kind: "connected"; plan: ConnectPlan; host: HostHandles; rememberToken: boolean }
  | { kind: "chosen"; plan: ConnectPlan }
  | { kind: "offline" }
  | { kind: "exit" };

interface ConnectScreenProps {
  initial: StoredConnection | null;
  reason?: string;
  connect: (plan: ConnectPlan) => Promise<ConnectAttempt>;
  onResult?: (result: ConnectScreenResult) => void;
  terminalSize?: { columns: number; rows: number };
}

type Choice = "offline" | "local" | "remote" | "retry" | "exit";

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
    { value: "offline", label: t("connect.offline"), hint: t("connect.offlineHint") },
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
            if (choice === "offline") {
              finish({ kind: "offline" } satisfies ConnectScreenResult);
            } else if (choice === "local") {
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

function initialPlanOf(stored: StoredConnection | null): ConnectPlan | null {
  if (stored === null) return null;
  if (stored.mode === "local") return { mode: "local" };
  return {
    mode: "remote",
    url: stored.url,
    ...(stored.token === undefined ? {} : { token: stored.token }),
  };
}

function initialRememberOf(stored: StoredConnection | null): boolean {
  return stored !== null && stored.mode === "remote" && stored.rememberToken;
}

function initialTokenOf(stored: StoredConnection | null): string {
  return stored !== null && stored.mode === "remote" ? (stored.token ?? "") : "";
}

function labelOf(plan: ConnectPlan): string {
  return plan.mode === "remote" ? plan.url : t("connect.local");
}
