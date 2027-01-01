import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import { measureElement, useStdin, type DOMElement } from "ink";
import type { HostHandles } from "../../../server-client/index.js";
import type { SessionMirrorSnapshot } from "../../../server-client/index.js";
import type { MessageViewMode } from "../messages-view.js";
import type { SessionSink } from "../../../sessions-registry.js";
import type { ChatSession, SessionState } from "../../../session.js";
import type { AppConfig, AgentDefinition } from "../../../config.js";
import type { CommandExitValue } from "../../../commands/handlers.js";
import { toDefinition } from "../../../agents-store.js";
import { readConfig as readSettingsConfig } from "../../../settings.js";
import { t } from "../../../i18n/index.js";
import { failureText } from "../../../failure.js";
import { clearSessionNotices } from "../../../pending-notices.js";
import { moveAfterGone } from "../../../commands/index.js";
import { subscribeFatalNotices } from "../../fatal-notices.js";
import { BELL_IDLE_MS } from "../../bell.js";
import { useWizardHost } from "../use-wizard-host.js";
import { FrameBuffer } from "../frame-buffer.js";
import { NoticeChannel, type Notice } from "../notice.js";
import type { NoticeView } from "../../../types/index.js";
import { openableImageHint, openableImageLabel, openableImages } from "../message-images.js";
import { ANIMATION_TICK_MS, RATE_TICK_MS, stepOf, toneOfNotice } from "./support.js";
import type {
  AppControls,
  ChatDeps,
  ChatOverlays,
  ChatScreenProps,
  PendingAssistant,
} from "./types.js";

export function useAnimationClock(active: RefObject<boolean>): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => {
      if (active.current) setTick((n) => n + 1);
    }, ANIMATION_TICK_MS);
    return () => clearInterval(timer);
  }, [active]);
  return tick;
}

export function useChatWizardHost(options: {
  deps: ChatDeps;
  props: ChatScreenProps;
  model_id: string;
  session: ChatSession | null;
  sessionRef: RefObject<ChatSession | null>;
  viewModeRef: RefObject<MessageViewMode>;
  exit: AppControls["exit"];
  readConfig: (agent_id: string | null) => Promise<AppConfig>;
  noticeChannel: NoticeChannel;
}) {
  const {
    deps,
    props,
    model_id,
    session,
    sessionRef,
    viewModeRef,
    exit,
    readConfig,
    noticeChannel,
  } = options;
  return useWizardHost({
    client: deps.connection.client,
    modules: deps.connection.modules,
    model_id,
    workspace_id: session?.workspace_id ?? props.workspace_id ?? "",
    notify: (text, tone) => noticeChannel.push(text, tone),
    hasSession: () => sessionRef.current != null,
    restart: () =>
      exit({
        restart: true,
        session_id: sessionRef.current?.session_id,
        messages: props.messages,
        view_mode: viewModeRef.current,
      }),
    reloadSession: () => {
      void sessionRef.current
        ?.reload()
        .then(() => readConfig(sessionRef.current?.agent_id ?? null))
        .then(() => noticeChannel.push(t("notice.reloaded")))
        .catch((error: unknown) =>
          noticeChannel.push(t("chat.sessionReloadFailed", { error: failureText(error) }), "error"),
        );
    },
  });
}

export function useBootState(initialBootError: string | undefined, noticeChannel: NoticeChannel) {
  const [bootError, setBootError] = useState<string | null>(initialBootError ?? null);
  const [ready, setReady] = useState(initialBootError !== undefined);
  // 起不来的那一格（没有可用助手、会话打不开…）：摆成一句提示，面板与命令照旧可用
  useEffect(() => {
    if (bootError === null) return;
    noticeChannel.push(t("chat.bootFailed", { error: bootError }), "error");
  }, [bootError]);
  return { ready, setReady, setBootError };
}

export function useRateTicker(state: SessionState | null): void {
  const [, bumpRate] = useState(0);
  useEffect(() => {
    bumpRate((n) => n + 1);
    if (state !== "working") return;
    const timer = setInterval(() => bumpRate((n) => n + 1), RATE_TICK_MS);
    return () => clearInterval(timer);
  }, [state]);
}

export function useTranscriptWindow(
  sessionRef: RefObject<ChatSession | null>,
  setTranscriptFrom: Dispatch<SetStateAction<number>>,
  noticeChannel: NoticeChannel,
) {
  const clearTranscript = () => {
    setTranscriptFrom(sessionRef.current?.messages.length ?? 0);
    noticeChannel.clear();
  };
  return { clearTranscript };
}

export function useViewMode(
  initialViewMode: MessageViewMode,
  connection: ChatDeps["connection"],
  exit: AppControls["exit"],
  sessionRef: RefObject<ChatSession | null>,
) {
  const viewModeRef = useRef<MessageViewMode>(initialViewMode);
  const [, bump] = useState(0);
  const view_mode = viewModeRef.current;

  // 本机宿主进程没了或换了地址：交回上层重新 ensureHost 再重连（远端模式没有 watchLost，不走上层重连）
  useEffect(() => {
    const watchLost = connection.watchLost;
    if (watchLost === undefined) return;
    let stopped = false;
    const stop = watchLost(() => {
      if (stopped) return;
      stopped = true;
      exit({
        reconnectHost: "lost",
        session_id: sessionRef.current?.session_id,
        view_mode: viewModeRef.current,
      });
    });
    return () => {
      stopped = true;
      stop();
    };
  }, [connection, exit]);
  const toggleViewMode = (): MessageViewMode => {
    const next: MessageViewMode = viewModeRef.current === "brief" ? "detailed" : "brief";
    viewModeRef.current = next;
    bump((n) => n + 1);
    return next;
  };
  return { view_mode, viewModeRef, toggleViewMode };
}

export function usePendingAssistant(
  state: SessionState | null,
  handing_off: boolean,
  assistantIds: readonly string[],
) {
  const [pendingAssistant, setPendingAssistant] = useState<PendingAssistant | null>(null);
  const hasNewAssistant =
    pendingAssistant !== null && assistantIds.some((id) => !pendingAssistant.base.includes(id));
  useEffect(() => {
    if (pendingAssistant === null) return;
    if (handing_off || state === null || hasNewAssistant) {
      setPendingAssistant(null);
      return;
    }
    if (!pendingAssistant.armed && (state === "working" || state === "pending")) {
      setPendingAssistant((prev) =>
        prev === null || prev.armed ? prev : { ...prev, armed: true },
      );
      return;
    }
    if (pendingAssistant.armed && state === "idle") setPendingAssistant(null);
  }, [pendingAssistant, handing_off, state, hasNewAssistant]);
  return { pendingAssistant, setPendingAssistant, hasNewAssistant };
}

export function useMeasuredChrome() {
  const transcriptBoxRef = useRef<DOMElement | null>(null);
  const bottomBoxRef = useRef<DOMElement | null>(null);
  const footBoxRef = useRef<DOMElement | null>(null);
  const [chrome, setChrome] = useState({ transcript: 0, bottom: 0, foot: 0 });
  useEffect(() => {
    const measured = {
      transcript: transcriptBoxRef.current ? measureElement(transcriptBoxRef.current).height : 0,
      bottom: bottomBoxRef.current ? measureElement(bottomBoxRef.current).height : 0,
      foot: footBoxRef.current ? measureElement(footBoxRef.current).height : 0,
    };
    setChrome((prev) =>
      prev.transcript === measured.transcript &&
      prev.bottom === measured.bottom &&
      prev.foot === measured.foot
        ? prev
        : measured,
    );
  });
  return { transcriptBoxRef, bottomBoxRef, footBoxRef, chrome };
}

export function useChatConfig(
  client: HostHandles["client"],
  props: ChatScreenProps,
  session: ChatSession | null,
  notice: (text: string, tone?: Notice["tone"]) => void,
) {
  const [workspaceCwd, setWorkspaceCwd] = useState<string | null>(null);
  const currentWorkspaceId = session?.workspace_id ?? props.workspace_id ?? null;
  useEffect(() => {
    setWorkspaceCwd(null);
    if (currentWorkspaceId === null) return;
    let alive = true;
    void client.workspace.list
      .query()
      .then(({ workspaces }) => {
        if (!alive) return;
        setWorkspaceCwd(workspaces.find((row) => row.id === currentWorkspaceId)?.cwd ?? null);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [client, currentWorkspaceId]);

  const [appConfig, setAppConfig] = useState<AppConfig | null>(null);
  const [agentDefinition, setAgentDefinition] = useState<AgentDefinition | undefined>(undefined);
  const readConfig = async (agent_id: string | null): Promise<AppConfig> => {
    const parsed = await readSettingsConfig(client);
    setAppConfig(parsed);
    if (agent_id !== null) {
      try {
        const read = await client.agents.get.query({ agent_id });
        setAgentDefinition(toDefinition(read.agent));
      } catch {
        setAgentDefinition(undefined);
      }
    }
    return parsed;
  };
  const resolvedAgentId = props.agent_id ?? session?.agent_id ?? null;
  useEffect(() => {
    void readConfig(resolvedAgentId).catch((error: unknown) => {
      notice(t("chat.configReadFailed", { error: failureText(error) }), "error");
    });
  }, [resolvedAgentId]);
  return { workspaceCwd, appConfig, agentDefinition, readConfig };
}

export function useIdleBell(
  stdin: ReturnType<typeof useStdin>["stdin"],
  state: SessionState | null,
  bellOnIdle: boolean,
  ringBell: () => void,
): () => void {
  const lastInputAtRef = useRef(Date.now());
  useEffect(() => {
    const markInput = (): void => {
      lastInputAtRef.current = Date.now();
    };
    stdin.on("data", markInput);
    return () => {
      stdin.off("data", markInput);
    };
  }, [stdin]);
  const bellOnIdleRef = useRef(true);
  bellOnIdleRef.current = bellOnIdle;
  const ringIfIdle = (): void => {
    if (!bellOnIdleRef.current) return;
    if (Date.now() - lastInputAtRef.current < BELL_IDLE_MS) return;
    ringBell();
  };
  const previousStateRef = useRef<SessionState | null>(null);
  useEffect(() => {
    const previous = previousStateRef.current;
    previousStateRef.current = state;
    if (state === "idle" && (previous === "working" || previous === "pending")) ringIfIdle();
  }, [state]);
  return ringIfIdle;
}

export function useChatNoticeAndImages(
  deps: ChatDeps,
  sessionRef: RefObject<ChatSession | null>,
  session: ChatSession | null,
  pushPicker: ChatOverlays["pushPicker"],
) {
  const noticeChannelRef = useRef<NoticeChannel | null>(null);
  if (noticeChannelRef.current == null) noticeChannelRef.current = new NoticeChannel();
  const noticeChannel = noticeChannelRef.current;
  const [notices, setNotices] = useState<readonly Notice[]>(noticeChannel.notices);
  useEffect(() => noticeChannel.subscribe(setNotices), [noticeChannel]);
  useEffect(() => subscribeFatalNotices((text) => noticeChannel.push(text, "error")), []);

  const clearNotices = () => {
    noticeChannel.clear();
    const session_id = sessionRef.current?.session_id;
    if (!session_id) return;
    void clearSessionNotices({ client: deps.connection.client }, session_id).catch(() => undefined);
  };

  const clearAllNotices = async () => {
    let all: readonly NoticeView[];
    try {
      all = (await deps.connection.client.notice.list.query({})).notices;
    } catch {
      return;
    }
    const answer = await pushPicker(t("notice.deleteAllAllTitle", { n: all.length }), [
      { label: t("notice.deleteAllAllConfirm"), value: "yes" },
      { label: t("notice.deleteAllAllCancel"), value: "no" },
    ]);
    if (answer !== "yes") {
      noticeChannel.push(t("notice.deleteAllAllCancelled"));
      return;
    }
    try {
      await deps.connection.client.notice.clear.mutate({});
    } catch {
      return;
    }
    noticeChannel.clear();
    noticeChannel.push(t("notice.deleteAllAllDone", { n: all.length }));
  };

  const openImage = async () => {
    const images = openableImages(session?.messages ?? []);
    if (images.length === 0) {
      noticeChannel.push(t("notice.imagePickEmpty"));
      return;
    }
    const picked = await pushPicker(
      t("notice.imagePickTitle"),
      images.map((image, index) => ({
        label: openableImageLabel(image),
        hint: openableImageHint(image),
        value: String(index),
      })),
    );
    if (picked === null) return;
    const image = images[Number(picked)];
    if (image === undefined) return;

    let payload: { mime: string; base64: string };
    try {
      payload = await deps.connection.client.asset.get.query({ asset_id: image.asset_id });
    } catch (error) {
      noticeChannel.push(t("notice.imageGone", { error: failureText(error) }), "error");
      return;
    }

    let file: string;
    try {
      file = await deps.writeTempImage(payload.base64, payload.mime);
    } catch (error) {
      noticeChannel.push(t("notice.imageTempFailed", { error: failureText(error) }), "error");
      return;
    }

    const opened = await deps.openPath(file);
    if (opened.kind === "opened") {
      noticeChannel.push(t("notice.imageOpened", { path: file }));
      return;
    }
    if (opened.kind === "no-command") {
      noticeChannel.push(
        t("notice.imageNoOpener", { command: opened.command, path: file }),
        "error",
      );
      return;
    }
    noticeChannel.push(
      t("notice.imageOpenFailed", {
        command: opened.command,
        code: opened.code ?? "?",
        path: file,
      }),
      "error",
    );
  };

  const shownNoticeIds = useRef(new Set<string>());
  const hostNotices = session?.notices;
  useEffect(() => {
    for (const row of hostNotices ?? []) {
      if (shownNoticeIds.current.has(row.id)) continue;
      shownNoticeIds.current.add(row.id);
      noticeChannel.push(row.message, toneOfNotice(row.level));
    }
  }, [hostNotices]);

  return { noticeChannel, notices, clearNotices, clearAllNotices, openImage };
}

export function useChatForms(
  session: ChatSession | null,
  sessionRef: RefObject<ChatSession | null>,
  ringIfIdle: () => void,
  pushForm: ChatOverlays["pushForm"],
  noticeChannel: NoticeChannel,
): void {
  const presentedForms = useRef(new Set<string>());
  const forms = session?.forms ?? [];
  const formSignature = forms.map((form) => form.id).join(",");
  useEffect(() => {
    const next = forms.find((form) => !presentedForms.current.has(form.id));
    if (next === undefined) return;
    presentedForms.current.add(next.id);
    ringIfIdle();
    const current = sessionRef.current;
    if (current === null) return;
    void (async () => {
      const answer = await pushForm({
        message: next.message,
        requestedSchema: next.requestedSchema,
        buttons: next.buttons,
      });
      try {
        await current.answerForm(next.id, answer);
      } catch (error) {
        noticeChannel.push(failureText(error), "error");
        presentedForms.current.delete(next.id);
      }
    })();
  }, [formSignature]);
}

export function useChatSessionSubscription(options: {
  props: ChatScreenProps;
  deps: ChatDeps;
  sessionRef: RefObject<ChatSession | null>;
  workspaceIdRef: RefObject<string | null>;
  viewModeRef: RefObject<MessageViewMode>;
  noticeChannel: NoticeChannel;
  runSubmit: (text: string, options?: { asMessage?: boolean }) => Promise<void>;
  setReady: Dispatch<SetStateAction<boolean>>;
  setBootError: Dispatch<SetStateAction<string | null>>;
  forceRender: () => void;
  exit: AppControls["exit"];
}): void {
  const {
    props,
    deps,
    sessionRef,
    workspaceIdRef,
    viewModeRef,
    noticeChannel,
    runSubmit,
    setReady,
    setBootError,
    forceRender,
    exit,
  } = options;
  const initialNoticeRef = useRef(props.initialNotice);
  const initialPromptRef = useRef(props.initialPrompt);
  const frameBufferRef = useRef<FrameBuffer<null> | null>(null);
  if (frameBufferRef.current == null) {
    frameBufferRef.current = new FrameBuffer<null>(() => forceRender());
  }

  useEffect(() => {
    let disposed = false;
    if (props.bootError !== undefined) return () => frameBufferRef.current?.dispose();

    const closeAfterRemoved = async (session_id: string, workspace_id: string | null) => {
      try {
        await moveAfterGone(
          {
            client: deps.commandApi,
            notice: (text, tone) => noticeChannel.push(text, tone),
            exit: (value?: CommandExitValue) =>
              exit(value === undefined ? undefined : { ...value, view_mode: viewModeRef.current }),
          },
          {
            gone: [session_id],
            scope: workspace_id === null ? "anywhere" : { workspace_id },
            notice: t("chat.sessionRemoved"),
            emptyHint: t("cmd.delete.noOtherSession"),
            whenEmpty: "connect",
          },
        );
      } catch {
        exit({ backToConnect: t("chat.sessionRemoved"), view_mode: viewModeRef.current });
      }
    };

    let previous: SessionMirrorSnapshot | null = null;
    let removedHandled = false;
    const sink: SessionSink = (snapshot) => {
      if (disposed) return;
      frameBufferRef.current?.push(null, stepOf(previous, snapshot));
      previous = snapshot;
      if (snapshot.session !== null || removedHandled) return;
      removedHandled = true;
      const current = sessionRef.current;
      if (current === null) return;
      void closeAfterRemoved(current.session_id, workspaceIdRef.current);
    };

    deps.sessions
      .enter(
        {
          agent_id: props.agent_id,
          session_id: props.session_id,
          resume: props.resume,
          workspace_id: props.workspace_id,
        },
        sink,
      )
      .then((opened) => {
        if (disposed) {
          deps.sessions.detach(sink);
          return;
        }
        sessionRef.current = opened;
        setReady(true);
        if (initialNoticeRef.current) {
          noticeChannel.push(initialNoticeRef.current);
          initialNoticeRef.current = undefined;
        }
        if (initialPromptRef.current) {
          const prompt = initialPromptRef.current;
          initialPromptRef.current = undefined;
          forceRender();
          void runSubmit(prompt, { asMessage: true });
          return;
        }
        forceRender();
      })
      .catch((error: unknown) => {
        setBootError(failureText(error));
        setReady(true);
      });
    return () => {
      disposed = true;
      frameBufferRef.current?.dispose();
      deps.sessions.detach(sink);
    };
  }, [
    deps.sessions,
    props.agent_id,
    props.bootError,
    props.messages,
    props.session_id,
    props.resume,
    props.workspace_id,
  ]);
}
