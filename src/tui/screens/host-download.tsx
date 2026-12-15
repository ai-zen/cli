/**
 * 拉起本机宿主那一屏：五档进度、失败就地重试、Esc 折回连接屏。
 *
 * 这一屏只在**真的要拉起**时出现（本机那一台不在、或者按升级 pin 换一版）。宿主本来就在跑时
 * 一档都不报，这一屏一个字节都不画（`connect` 那一格直接回 `null`）—— 一次直连不该闪一行进度。
 *
 * 三件它保证的事（PRD 4.5 那一句「失败与取消就地处理（真原因 + 重试 + 退回连接屏）」，逐条有对应）：
 *
 * 1. **真原因**：失败那一句是 `connect` 交回来的成品句子（子进程的退出码与它的日志在哪、或者
 *    连接层那一句），这一屏不改写、不包一层「启动失败」；
 * 2. **重试**：`R` 只在那句原因已经在屏上之后才有意义（拉起中按它什么都不发生）—— 拉起中按下就
 *    再起一个子进程，等于两台抢一个数据根；
 * 3. **取消**：Esc / Ctrl+C 中止那一次拉起（`signal` 交给 `ensureHost`，它把子进程收掉）并折回连接
 *    屏；带上的原因是那一句真原因（有的话）而不是一句空话。
 *
 * 从不做什么：不报百分比、不猜还剩多久（进度不确定，见 `host-stage.ts`）、不自己拉起宿主（那是
 * `ensureHost` 的事）、不在失败之后自己重试（重试是按键，不是策略）。
 */
import { Box, Text, useApp, useInput } from "ink";
import { useEffect, useRef, useState } from "react";

import { failureText } from "../../failure.js";
import { STAGE_TEXT, type ProgressStage } from "../../host-stage.js";
import { t } from "../../i18n/index.js";
import type { HostLaunchStage } from "../../server-client/index.js";
import { Spinner } from "../components.js";
import { theme } from "../theme.js";

export type HostDownloadScreenResult = { kind: "connected" } | { kind: "fallback"; reason: string };

/** 交给 `connect` 的两格：走到哪个阶段了，以及「别拉了」 */
export interface HostLaunchHooks {
  onStage: (stage: HostLaunchStage) => void;
  signal: AbortSignal;
}

export interface HostDownloadScreenProps {
  /** 拉一次：连上了交回 `null`，没成就交回那一句成品原因 */
  connect: (hooks: HostLaunchHooks) => Promise<string | null>;
  /** 结局交到哪儿：这一屏自己不调 `exit`（用例要接得住它，而不用去动 ink 的退出通道） */
  onResult?: (result: HostDownloadScreenResult) => void;
}

export function HostDownloadScreen(props: HostDownloadScreenProps) {
  const { exit } = useApp();
  const finish = props.onResult ?? exit;

  const [stage, setStage] = useState<HostLaunchStage | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const running = useRef<AbortController | null>(null);
  const alive = useRef(true);

  /**
   * 拉一次。取消/重试都会再进来一次，所以每一次各有自己的 controller：上一趟还活着的话，它回调上来
   * 的阶段与结局一律丢掉（`running.current === controller` 那一判），不然屏上会出现上一趟的字。
   */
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

  // 一档都没报（宿主本来就在跑）或者已经连上：这一屏什么都不画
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
