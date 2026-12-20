import { Box, Text, useApp, useInput } from "ink";
import { useEffect, useRef, useState } from "react";

import { failureText } from "../../failure.js";
import { STAGE_TEXT, type ProgressStage } from "../../host-stage.js";
import { t } from "../../i18n/index.js";
import type { HostLaunchStage } from "../../server-client/index.js";
import { Spinner } from "../components.js";
import { theme } from "../theme.js";

export type HostDownloadScreenResult = { kind: "connected" } | { kind: "fallback"; reason: string };

export interface HostLaunchHooks {
  onStage: (stage: HostLaunchStage) => void;
  signal: AbortSignal;
}

interface HostDownloadScreenProps {
  connect: (hooks: HostLaunchHooks) => Promise<string | null>;
  onResult?: (result: HostDownloadScreenResult) => void;
}

export function HostDownloadScreen(props: HostDownloadScreenProps) {
  const { exit } = useApp();
  const finish = props.onResult ?? exit;

  const [stage, setStage] = useState<HostLaunchStage | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const running = useRef<AbortController | null>(null);
  const alive = useRef(true);

  // 取消/重试各带自己的 controller：上一趟还活着就丢掉它回调来的阶段与结局，不然屏上会出现上一趟的字
  const start = (): void => {
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    setFailure(null);
    setStage(null);
    void (async () => {
      let reason: string | null;
      try {
        reason = await props.connect({
          onStage: (next) => {
            if (alive.current && running.current === controller) setStage(next);
          },
          signal: controller.signal,
        });
      } catch (error) {
        reason = failureText(error);
      }
      if (!alive.current || running.current !== controller) return;
      running.current = null;
      if (reason === null) {
        finish({ kind: "connected" });
        return;
      }
      setFailure(reason);
    })();
  };

  const giveUp = (reason: string): void => {
    running.current?.abort();
    running.current = null;
    finish({ kind: "fallback", reason });
  };

  useEffect(() => {
    alive.current = true;
    start();
    return () => {
      alive.current = false;
      running.current?.abort();
    };
  }, []);

  useInput((input, key) => {
    if (key.escape || (key.ctrl && input === "c")) {
      giveUp(failure ?? t("download.cancelled"));
      return;
    }
    if (failure !== null && (input === "r" || input === "R")) start();
  });

  const drawing = failure !== null || (stage !== null && stage !== "connected");
  if (!drawing) return null;

  return (
    <Box flexDirection="column" paddingX={1}>
      <Text color={theme.accent} bold>
        {t("download.title")}
      </Text>
      {failure === null ? (
        <Spinner label={t(STAGE_TEXT[stage as ProgressStage])} />
      ) : (
        <Text color={theme.error} wrap="wrap">
          {`✖ ${failure}`}
        </Text>
      )}
      <Text> </Text>
      <Text color={theme.faint}>
        {t(failure === null ? "download.keysRunning" : "download.keysFailed")}
      </Text>
    </Box>
  );
}
