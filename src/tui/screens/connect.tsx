import { Box, Text, useApp, useInput, useWindowSize } from "ink";
import { useEffect, useRef, useState } from "react";
import {
  normalizeAddress,
  parseAddress,
  settingsLabel,
  type ConnectionSettings,
} from "../../server-client/index.js";
import { t } from "../../i18n/index.js";
import { failureText } from "../../failure.js";
import { SelectList, Spinner, type SelectItem } from "../components.js";
import { theme } from "../theme.js";
import { PromptScreen } from "../config-wizard/index.js";

export type ConnectScreenResult =
  | { kind: "chosen"; settings: ConnectionSettings }
  | { kind: "connected"; settings: ConnectionSettings }
  | { kind: "exit" };

export interface ConnectScreenProps {
  initial: ConnectionSettings | null;
  reason?: string;
  connect: (settings: ConnectionSettings) => Promise<string | null>;
  terminalSize?: { columns: number; rows: number };
}

type Choice = "local" | "remote" | "retry" | "exit";

type Phase = "choice" | "address" | "token" | "pending";

export function ConnectScreen(props: ConnectScreenProps) {
  const windowSize = useWindowSize();
  const columns = props.terminalSize?.columns ?? windowSize.columns ?? 80;
  const rows = props.terminalSize?.rows ?? windowSize.rows ?? 24;
  const { exit } = useApp();

  const [phase, setPhase] = useState<Phase>("choice");
  const [reason, setReason] = useState<string | undefined>(props.reason);
  const [lastTried, setLastTried] = useState<ConnectionSettings | null>(props.initial);
  const [addressError, setAddressError] = useState<string | null>(null);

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
    let failure: string | null;
    try {
      failure = await props.connect(settings);
    } catch (error) {
      failure = failureText(error);
    }
    if (!alive.current) return;
    if (failure === null) {
      exit({ kind: "connected", settings } satisfies ConnectScreenResult);
      return;
    }
    setReason(failure);
    setPhase("choice");
  };

  useInput((input, key) => {
    if (key.ctrl && input === "c") exit({ kind: "exit" } satisfies ConnectScreenResult);
    else if (key.escape && (phase === "choice" || phase === "pending"))
      exit({ kind: "exit" } satisfies ConnectScreenResult);
  });

  if (phase === "address") {
    return (
      <PromptScreen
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
