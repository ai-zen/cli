import { Box, Text, useApp, useInput, useWindowSize } from "ink";
import { useEffect, useRef, useState } from "react";

import { failureText } from "../../failure.js";
import { STAGE_TEXT, type ProgressStage } from "../../host-stage.js";
import { t } from "../../i18n/index.js";
import type { LocalHostFacts, LocalHostStop, LocalHostUpgrade } from "../../local-host-control.js";
import type { HostHandles, HostLaunchStage } from "../../server-client/index.js";
import { SelectList, Spinner, type SelectItem } from "../components.js";
import { theme } from "../theme.js";

export type HostDiagnoseResult =
  | { readonly kind: "connected"; readonly host: HostHandles }
  | { readonly kind: "back" }
  | { readonly kind: "exit" };

export type HostDiagnoseConnect = (hooks: {
  onStage: (stage: HostLaunchStage) => void;
  signal: AbortSignal;
}) => Promise<HostHandles | string>;

export interface HostDiagnoseProps {
  reason: string;
  facts: () => LocalHostFacts;
  connect: HostDiagnoseConnect;
  stop: () => Promise<LocalHostStop>;
  upgrade: () => Promise<LocalHostUpgrade>;
  onResult?: (result: HostDiagnoseResult) => void;
  terminalSize?: { columns: number; rows: number };
}

type Choice = "retry" | "restart" | "kill" | "upgrade" | "back" | "exit";

export function HostDiagnoseScreen(props: HostDiagnoseProps) {
  const windowSize = useWindowSize();
  const columns = props.terminalSize?.columns ?? windowSize.columns ?? 80;
  const { exit } = useApp();
  const finish = props.onResult ?? exit;

  const [facts, setFacts] = useState<LocalHostFacts>(() => props.facts());
  const [busy, setBusy] = useState<string | null>(null);
  const [stage, setStage] = useState<HostLaunchStage | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const alive = useRef(true);
  const running = useRef<AbortController | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      running.current?.abort();
    };
  }, []);

  const settle = (controller: AbortController, text: string): void => {
    if (!alive.current || running.current !== controller) return;
    running.current = null;
    setBusy(null);
    setStage(null);
    setFacts(props.facts());
    setNote(text);
  };

  const connectWith = async (controller: AbortController): Promise<void> => {
    const outcome = await props.connect({
      onStage: (next) => {
        if (alive.current && running.current === controller) setStage(next);
      },
      signal: controller.signal,
    });
    if (!alive.current || running.current !== controller) return;
    if (typeof outcome !== "string") {
      running.current = null;
      finish({ kind: "connected", host: outcome } satisfies HostDiagnoseResult);
      return;
    }
    settle(controller, outcome);
  };

  const begin = (busyKey: string, work: (controller: AbortController) => Promise<void>): void => {
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    setBusy(busyKey);
    setStage(null);
    setNote(null);
    void work(controller).catch((error: unknown) => settle(controller, failureText(error)));
  };

  const stoppedNote = (stopped: LocalHostStop): string => {
    if (stopped.kind === "stopped") return t("diagnose.killed", { pid: stopped.pid });
    if (stopped.kind === "not-running") return t("diagnose.killNothing");
    return t("diagnose.killFailed", { error: stopped.why });
  };

  useInput((input, key) => {
    if (key.ctrl && input === "c") finish({ kind: "exit" } satisfies HostDiagnoseResult);
    else if (key.escape && busy === null) finish({ kind: "back" } satisfies HostDiagnoseResult);
  });

  const items: SelectItem<Choice>[] = [
    { value: "retry", label: t("diagnose.retry"), hint: t("diagnose.retryHint") },
    { value: "restart", label: t("diagnose.restart"), hint: t("diagnose.restartHint") },
    { value: "kill", label: t("diagnose.kill"), hint: t("diagnose.killHint") },
    { value: "upgrade", label: t("diagnose.upgrade"), hint: t("diagnose.upgradeHint") },
    { value: "back", label: t("diagnose.back"), hint: t("diagnose.backHint") },
    { value: "exit", label: t("diagnose.exit"), hint: t("diagnose.exitHint") },
  ];

  const factsLine = t("diagnose.facts", {
    pid: facts.pid === null ? t("diagnose.pidNone") : String(facts.pid),
    state: facts.running ? t("diagnose.running") : t("diagnose.notRunning"),
    version: facts.version ?? t("diagnose.versionUnknown"),
  });

  return (
    <Box flexDirection="column" paddingX={1}>
      <Text color={theme.accent} bold>
        {t("diagnose.title")}
      </Text>
      <Text color={theme.error} wrap="wrap">
        {`✖ ${t("diagnose.reason", { reason: props.reason })}`}
      </Text>
      <Text color={theme.dim} wrap="wrap">
        {factsLine}
      </Text>
      <Text> </Text>
      {busy === null ? (
        <SelectList
          items={items}
          columns={Math.max(8, columns - 2)}
          onSelect={(choice) => {
            if (choice === "back") finish({ kind: "back" } satisfies HostDiagnoseResult);
            else if (choice === "exit") finish({ kind: "exit" } satisfies HostDiagnoseResult);
            else if (choice === "retry") begin("diagnose.retrying", connectWith);
            else if (choice === "restart")
              begin("diagnose.restarting", async (controller) => {
                const stopped = await props.stop();
                if (stopped.kind === "failed") {
                  settle(controller, t("diagnose.killFailed", { error: stopped.why }));
                  return;
                }
                await connectWith(controller);
              });
            else if (choice === "kill")
              begin("diagnose.stopping", async (controller) => {
                const stopped = await props.stop();
                if (alive.current && running.current === controller) {
                  settle(controller, stoppedNote(stopped));
                }
              });
            else
              begin("diagnose.upgrading", async (controller) => {
                const outcome = await props.upgrade();
                if ("reason" in outcome) {
                  settle(controller, outcome.reason);
                  return;
                }
                if (alive.current && running.current === controller) {
                  setNote(t("diagnose.upgraded", { version: outcome.version }));
                }
                await connectWith(controller);
              });
          }}
        />
      ) : (
        <Spinner
          label={
            stage !== null && stage !== "connected"
              ? t(STAGE_TEXT[stage as ProgressStage])
              : t(busy)
          }
        />
      )}
      {note === null || busy !== null ? null : (
        <Text color={theme.dim} wrap="wrap">
          {note}
        </Text>
      )}
      <Text> </Text>
      <Text color={theme.faint}>{t("diagnose.keys")}</Text>
    </Box>
  );
}
