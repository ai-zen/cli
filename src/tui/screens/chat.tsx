import { useEffect, useRef, useState, type RefObject } from "react";
import { Box, Text, useApp, useCursor, useInput, useWindowSize } from "ink";
import type { LogSink } from "@ai-zen/agents-logger";
import type { LogNotices } from "../../log-notices.js";
import { keyDebug } from "../key-debug.js";
import { phaseLine, type PhaseFacts } from "../../session-phase.js";
import { AgentNS } from "@ai-zen/agents-core";
import { theme } from "../theme.js";
import {
  AnimationClock,
  PhaseLine,
  StatusBar,
  statusBarRows,
  BottomMenu,
  PastedImagesBar,
  InboxArea,
  inboxAreaLines,
  type MenuItem,
  type StatusBarProps,
} from "../components.js";
import { graphemes, layoutInput, usableFrameRows } from "../text.js";
import {
  type ChatSessionLike,
  type ChatSessionNotifier,
  type FileEntry,
  type HostConnection,
  type NoticeView,
  type RemovedSession,
  type SessionActivity,
} from "../../session/types.js";
import type { SessionHub } from "../../sessions-registry.js";
import type { WorkspaceHost } from "../../workspace.js";
import {
  CommandHint,
  commandBlocksInput,
  matchCommandHints,
  parseCommandInput,
} from "../../commands/registry.js";
import { ConfigWizard } from "../config-wizard/index.js";
import { computeInputCursorPosition, inputWindow } from "./input.js";
import { AGENT_TABS_LINES, computeChatLayout, pickerCapacity } from "./layout.js";
import { FrameBuffer } from "./frame-buffer.js";
import { LineView } from "./render.js";
import { messageToLines, transcriptLines } from "./messages-view.js";
import { welcomeLines } from "./welcome.js";
import { DetailOverlay, FormOverlay, PickerOverlay, detailWindow } from "./overlays.js";
import { CursorInputRow, type CursorPosition } from "./input-row.js";
import { schemaRows } from "./form-fields.js";
import { runCommand, moveAfterGone } from "../../commands/index.js";
import { t } from "../../i18n/index.js";
import { failureText } from "../../failure.js";
import { endpointHasKey } from "../../config-editor.js";
import { clearSessionNotices } from "../../pending-notices.js";
import { normalizePastedText, PasteAssembler } from "../paste.js";
import { NoticeChannel, noticeBarContent, type Notice } from "./notice.js";
import { NoticeBar } from "./notice-bar.js";
import { AgentTabs, type AgentTab } from "./agent-tabs.js";
import {
  markSubAgentEndingSpoken,
  subAgentEndingOf,
  subAgentStatusOf,
} from "../../subagent-status.js";
import { useChatViewport } from "./use-chat-viewport.js";
import { useChatOverlays } from "./use-overlays.js";
import { useWizardHost } from "./use-wizard-host.js";
import { useInputEditing } from "./use-input-editing.js";
import { extractMention, mentionInsertText, rankPaths } from "../mention.js";
import { userDrafts } from "../chat-history.js";
import {
  MAX_CLIPBOARD_TEXT_BYTES,
  readClipboardImage,
  readClipboardText,
  type ClipboardImage,
} from "../../clipboard.js";
import {
  handleClearAllNoticesKey,
  handleClearNoticesKey,
  handleCtrlDExit,
  handleOpenImageKey,
  handleScrollKey,
} from "./common-keys.js";
import { openableImageHint, openableImageLabel, openableImages } from "./message-images.js";
import {
  openFileWithSystemApp,
  writeTempImageFile,
  type OpenFileResult,
} from "../../system-editor.js";

export interface ChatDeps {
  connection: HostConnection;
  sessions: SessionHub;
  logger: LogSink;
  logNotices: LogNotices;
  readClipboardImage: typeof readClipboardImage;
  readClipboardText: typeof readClipboardText;
  openPath: (file: string) => Promise<OpenFileResult>;
  writeTempImage: (base64: string, mime: string) => Promise<string>;
}

export type ChatDepsInput = Pick<ChatDeps, "connection" | "sessions" | "logger" | "logNotices"> &
  Partial<Omit<ChatDeps, "connection" | "sessions" | "logger" | "logNotices">>;

export interface ChatScreenProps {
  agentId?: string;
  deps: ChatDepsInput;
  workspaceId?: string;
  workspaceHost: WorkspaceHost;
  messages?: AgentNS.Message[];
  sessionId?: string;
  resume?: boolean;
  initialInput?: string;
  initialAssetIds?: readonly string[];
  initialPrompt?: string;
  initialNotice?: string;
  bootError?: string;
}

export function resolveSubmitText(input: string, hints: CommandHint[], menuIndex: number): string {
  const slash = input.startsWith("/") && !input.includes("\n") && !input.includes(" ");
  if (!slash || hints.length === 0) return input;
  const index = Math.max(0, Math.min(menuIndex, hints.length - 1));
  const picked = hints[index]?.name;
  return picked ? `/${picked}` : input;
}

export function workingSpinnerLabel(facts: PhaseFacts | null, command: string | null): string {
  const phase = facts ? phaseLine(facts) : null;
  if (phase) return phase;
  return command ? t("cmd.running", { name: command }) : t("phase.working");
}

const ANIMATION_TICK_MS = 80;

function useAnimationClock(active: RefObject<boolean>): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => {
      if (active.current) setTick((n) => n + 1);
    }, ANIMATION_TICK_MS);
    return () => clearInterval(timer);
  }, [active]);
  return tick;
}

export function Chat(props: ChatScreenProps) {
  const animatingRef = useRef(false);
  const tick = useAnimationClock(animatingRef);

  const deps: ChatDeps = {
    readClipboardImage,
    readClipboardText,
    openPath: (file) => openFileWithSystemApp(file),
    writeTempImage: (base64, mime) => writeTempImageFile(base64, mime),
    ...props.deps,
  };
  const { exit, suspendTerminal } = useApp();
  const { setCursorPosition } = useCursor();
  const { columns, rows } = useWindowSize();

  const {
    top: overlayTop,
    pushPicker,
    pushForm,
    pushDetail,
    answerPicker,
    answerForm,
    closeDetail,
  } = useChatOverlays();
  const pickerState = overlayTop?.kind === "picker" ? overlayTop : null;
  const formState = overlayTop?.kind === "form" ? overlayTop : null;
  const detailState = overlayTop?.kind === "detail" ? overlayTop : null;
  const sessionRef = useRef<ChatSessionLike | null>(null);
  const session = sessionRef.current;
  const activity: SessionActivity | null = session?.status ?? null;
  const handoffSince = session?.handoffSince ?? null;
  const handingOff = handoffSince !== null;
  const [bootError, setBootError] = useState<string | null>(props.bootError ?? null);
  const [ready, setReady] = useState(false);
  const { viewTop, layoutRef, scrollByPage, scrollByLine, scrollByWheel, scrollToBottom } =
    useChatViewport();

  const [blockingCommand, setBlockingCommand] = useState<string | null>(null);
  const [, bumpRate] = useState(0);
  const modelId = session?.modelId ?? "";
  const [, bumpLocale] = useState(0);
  const [imePosition, setImePosition] = useState<{
    key: string;
    position: CursorPosition;
  } | null>(null);
  const [pendingUser, setPendingUser] = useState<{
    text: string;
    base: number;
    images?: readonly ClipboardImage[];
  } | null>(null);
  const [pastedImages, setPastedImages] = useState<readonly ClipboardImage[]>([]);
  const [restoredAssetIds, setRestoredAssetIds] = useState<readonly string[]>(
    () => props.initialAssetIds ?? [],
  );
  const [transcriptFrom, setTranscriptFrom] = useState(0);
  const [activeAgentId, setActiveAgentId] = useState("main");

  const pasteRef = useRef<PasteAssembler | null>(null);
  if (pasteRef.current == null) pasteRef.current = new PasteAssembler();

  const ctrlDAtRef = useRef(0);

  const noticeChannelRef = useRef<NoticeChannel | null>(null);
  if (noticeChannelRef.current == null) noticeChannelRef.current = new NoticeChannel();
  const noticeChannel = noticeChannelRef.current;
  const [notices, setNotices] = useState<readonly Notice[]>(noticeChannel.notices);
  useEffect(() => noticeChannel.subscribe(setNotices), [noticeChannel]);

  useEffect(() => {
    deps.logNotices.setSink((level, message) => noticeChannel.push(message, level, "log"));
    return () => deps.logNotices.setSink(null);
  }, [deps.logNotices, noticeChannel]);

  const {
    wizardStep,
    wizardConfig,
    wizardAgents,
    wizardServers,
    wizardSessionsByAgent,
    openWizard,
    openKeyEditor,
    closeWizard,
  } = useWizardHost({
    api: deps.connection.api,
    modelId,
    workspaceId: session?.workspaceId ?? props.workspaceId ?? "",
    notify: (text, tone) => noticeChannel.push(text, tone),
    hasSession: () => sessionRef.current != null,
    restart: () =>
      exit({
        restart: true,
        sessionId: sessionRef.current?.sessionId,
        messages: props.messages,
      }),
    reloadSession: () => {
      void sessionRef.current
        ?.reload()
        .then(() => noticeChannel.push(t("notice.reloaded")))
        .catch((error: unknown) =>
          noticeChannel.push(t("chat.sessionReloadFailed", { error: failureText(error) }), "error"),
        );
    },
  });

  const initialNoticeRef = useRef(props.initialNotice);
  const initialPromptRef = useRef(props.initialPrompt);

  const [, setTick] = useState(0);
  const frameBufferRef = useRef<FrameBuffer<null> | null>(null);
  if (frameBufferRef.current == null) {
    frameBufferRef.current = new FrameBuffer<null>(() => setTick((t) => t + 1));
  }

  useEffect(() => {
    let disposed = false;
    if (props.bootError !== undefined) return () => frameBufferRef.current?.dispose();
    const closeAfterRemoved = async (removed: RemovedSession): Promise<void> => {
      try {
        await moveAfterGone(
          {
            api: deps.connection.api,
            notice: (text, tone) => noticeChannel.push(text, tone),
            exit,
          },
          {
            gone: [removed.sessionId],
            scope: { workspaceId: removed.workspaceId },
            notice: t("chat.sessionRemoved"),
            emptyHint: t("cmd.delete.noOtherSession"),
            whenEmpty: "connect",
          },
        );
      } catch {
        exit({ backToConnect: t("chat.sessionRemoved") });
      }
    };
    const notifier: ChatSessionNotifier = {
      onChange: (immediate) => {
        if (disposed) return;
        frameBufferRef.current?.push(null, immediate);
      },
      onNotice: (text, tone, origin) => {
        if (!disposed) noticeChannel.push(text, tone, origin);
      },
      onRemoved: (removed) => {
        if (disposed) return;
        void closeAfterRemoved(removed);
      },
    };
    deps.sessions
      .enter(
        {
          agentId: props.agentId,
          sessionId: props.sessionId,
          resume: props.resume,
          workspaceId: props.workspaceId,
          onForm: async (request) => await pushForm(request),
        },
        notifier,
      )
      .then((session) => {
        if (disposed) {
          deps.sessions.detach(notifier);
          return;
        }
        sessionRef.current = session;
        setReady(true);
        if (initialNoticeRef.current) {
          noticeChannel.push(initialNoticeRef.current);
          initialNoticeRef.current = undefined;
        }
        if (initialPromptRef.current) {
          const prompt = initialPromptRef.current;
          initialPromptRef.current = undefined;
          setTick((t) => t + 1);
          void runSubmit(prompt, { asMessage: true });
          return;
        }
        setTick((t) => t + 1);
      })
      .catch((error: unknown) => setBootError(failureText(error)));
    return () => {
      disposed = true;
      frameBufferRef.current?.dispose();
      deps.sessions.detach(notifier);
    };
  }, [
    deps.sessions,
    props.agentId,
    props.bootError,
    props.messages,
    props.sessionId,
    props.resume,
    props.workspaceId,
  ]);

  useEffect(() => {
    bumpRate((n) => n + 1);
    if (activity !== "working") return;
    const timer = setInterval(() => bumpRate((n) => n + 1), 250);
    return () => clearInterval(timer);
  }, [activity]);

  const clearTranscript = () => {
    setTranscriptFrom(sessionRef.current?.messages.length ?? 0);
    noticeChannel.clear();
  };

  const {
    input,
    cursor,
    setInputText,
    insertAtCursor,
    replaceRange,
    deleteBeforeCursor,
    deleteAfterCursor,
    deleteWordBeforeCursor,
    deleteWordAfterCursor,
    deleteToStartOfLine,
    deleteToEndOfLine,
    deletePrevWhitespace,
    yank,
    undoEdit,
    toggleStash,
    moveCursor,
    moveCursorToLineStart,
    moveCursorToLineEnd,
    moveCursorUpRow,
    moveCursorDownRow,
    moveCursorByWord,
    historyPrev,
    historyNext,
    clearDraft,
  } = useInputEditing({
    initialText: props.initialInput,
    notify: (text, tone) => noticeChannel.push(text, tone),
    historySource: () => userDrafts(sessionRef.current?.messages ?? []),
    restoreAttachments: (images, assetIds) => {
      setPastedImages(images);
      setRestoredAssetIds(assetIds);
    },
  });
  const typeIntoDraft = handingOff ? () => {} : insertAtCursor;
  const [menuIndex, setMenuIndex] = useState(0);
  useEffect(() => {
    setMenuIndex(0);
  }, [input]);
  const [fileIndex, setFileIndex] = useState<FileEntry[] | null>(null);
  const [mentionOff, setMentionOff] = useState(false);
  useEffect(() => {
    setMentionOff(false);
  }, [input, cursor]);

  const slash = input.startsWith("/") && !input.includes("\n") && !input.includes(" ");
  const hints: CommandHint[] = slash ? matchCommandHints(input.slice(1)) : [];
  const mention = slash || mentionOff ? null : extractMention(input, cursor);
  const fileMatches = mention && fileIndex ? rankPaths(mention.query, fileIndex) : [];
  const scanningFiles = mention != null && fileIndex == null;
  const menuCount = slash ? hints.length : fileMatches.length;
  const menuWant = slash ? hints.length : fileMatches.length + (scanningFiles ? 1 : 0);
  const menuItems: MenuItem[] = slash
    ? hints.map((hint) => ({
        key: hint.name,
        label: hint.label,
        hint:
          hint.needsIdle === true && activity === "working"
            ? `${t("cmd.menuNeedsIdle")} · ${hint.description}`
            : hint.description,
      }))
    : fileMatches.map((entry) => ({
        key: entry.path,
        label: entry.kind === "directory" ? `${entry.path}/` : entry.path,
      }));

  useEffect(() => {
    if (mention == null) return;
    const session = sessionRef.current;
    if (!session) return;
    let alive = true;
    void (async () => {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const listed = await session.listWorkspaceFiles().catch(() => null);
        if (!alive) return;
        if (listed === null) {
          setFileIndex([]);
          return;
        }
        if (listed.state !== "scanning") {
          setFileIndex(listed.entries);
          return;
        }
        setFileIndex(null);
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      if (alive) setFileIndex([]);
    })();
    return () => {
      alive = false;
    };
  }, [mention == null, ready]);

  const completeMentionSelection = () => {
    if (!mention || fileMatches.length === 0) return;
    const entry = fileMatches[Math.max(0, Math.min(menuIndex, fileMatches.length - 1))];
    if (!entry) return;
    replaceRange(mention.start, mention.end, mentionInsertText(entry));
  };

  const pasteClipboard = async () => {
    const result = await deps.readClipboardImage({}, Number.POSITIVE_INFINITY);
    if (result.kind === "image") {
      setPastedImages((list) => [...list, result.image]);
      noticeChannel.push(
        t("notice.imagePasted", { n: pastedImages.length + restoredAssetIds.length + 1 }),
      );
      return;
    }

    const pasted = await deps.readClipboardText();
    if (pasted.kind === "unavailable") {
      noticeChannel.push(t("notice.clipboardUnavailable"), "error");
      return;
    }
    if (pasted.kind === "too-large") {
      noticeChannel.push(
        t("notice.textTooLarge", {
          size: Math.round(pasted.bytes / 1024),
          limit: MAX_CLIPBOARD_TEXT_BYTES / 1024,
        }),
        "error",
      );
      return;
    }
    if (pasted.text.length === 0) {
      noticeChannel.push(t("notice.clipboardEmpty"));
      return;
    }
    typeIntoDraft(normalizePastedText(pasted.text));
  };

  const clearNoticesOnSend = () => {
    noticeChannel.clear();
    const sessionId = sessionRef.current?.sessionId;
    if (!sessionId) return;
    void clearSessionNotices(deps.connection, sessionId).catch(() => {});
  };

  const runSubmit = async (text: string, options: { asMessage?: boolean } = {}) => {
    const trimmed = text.trim();
    if (!trimmed || !sessionRef.current) return;
    if (handingOff) {
      noticeChannel.push(t("notice.handoffBlocksInput"));
      return;
    }
    const ownsWorking = !working;
    clearDraft();
    scrollToBottom();
    setActiveAgentId("main");
    clearNoticesOnSend();

    const command = options.asMessage ? null : parseCommandInput(trimmed);
    if (command) {
      const name = command.name;
      const blocksInput = commandBlocksInput(name) && ownsWorking;
      if (blocksInput) setBlockingCommand(name);
      try {
        await runCommand(name, trimmed, {
          session: sessionRef.current!,
          api: deps.connection.api,
          workspaceHost: props.workspaceHost,
          logger: deps.logger,
          notice: (text, tone) => noticeChannel.push(text, tone),
          clearTranscript,
          exit,
          suspendTerminal,
          openWizard: async (step) => {
            await openWizard(step);
          },
          openKeyEditor,
          ensureKey: async (endpointId: string) => {
            const closed = await openWizard({ kind: "edit", field: "apiKey", endpointId });
            if (!closed?.dirty) return false;
            const { config } = await deps.connection.api.config.get.query();
            return endpointHasKey(config, endpointId);
          },
          doExit,
          pick: (title, items) => pushPicker(title, items),
          askForm: (title, schema) => pushForm({ message: title, requestedSchema: schema }),
          newSession: () => deps.sessions.newSegment(),
          liveSessions: deps.sessions.list(),
          dropSession: (sessionId) => deps.sessions.drop(sessionId),
          expectOwnRemoval: () => deps.sessions.expectOwnRemoval(),
          setInputText,
          refreshLocale: () => bumpLocale((n) => n + 1),
          showDetail: (title, lines) => pushDetail(title, lines),
        });
      } finally {
        if (blocksInput) setBlockingCommand(null);
      }
      return;
    }

    const base = sessionRef.current!.messages.filter((m) => m.role === AgentNS.Role.User).length;
    const images = pastedImages;
    const restored = restoredAssetIds;
    setPastedImages([]);
    setRestoredAssetIds([]);
    if (ownsWorking) setPendingUser({ text: trimmed, base, images });
    const session = sessionRef.current!;
    try {
      if (session.outputPaused === true) {
        try {
          await session.resumeInboxOutput();
        } catch (error) {
          noticeChannel.push(t("notice.resumeFailed", { error: failureText(error) }), "error");
          return;
        }
      }
      await session.send(trimmed, images, [...restored]);
      await session.waitForReply();
    } finally {
      if (ownsWorking) setPendingUser(null);
    }
  };
  const doExit = () => {
    exit("done");
  };

  const subAgentViews = sessionRef.current?.subAgents ?? [];
  const subAgentStates = subAgentViews.map((item) => ({
    fact: item,
    status: subAgentStatusOf(item, sessionRef.current?.subAgentMessages(item.toolCallId) ?? []),
  }));
  const subAgentStateSignature = subAgentStates
    .map(({ fact, status }) => `${fact.toolCallId}:${status}`)
    .join(",");
  useEffect(() => {
    for (const { fact } of subAgentStates) {
      const ending = subAgentEndingOf(
        fact,
        sessionRef.current?.subAgentMessages(fact.toolCallId) ?? [],
      );
      if (!ending) continue;
      if (!markSubAgentEndingSpoken(ending.key)) continue;
      if (ending.ending === "error") {
        noticeChannel.push(
          ending.reason === undefined
            ? t("notice.subAgentFailed", { name: fact.name })
            : t("notice.subAgentFailedWhy", { name: fact.name, error: ending.reason }),
          "error",
        );
      } else if (ending.ending === "abort") {
        noticeChannel.push(t("notice.subAgentAborted", { name: fact.name }));
      } else {
        noticeChannel.push(t("notice.subAgentDone", { name: fact.name }));
      }
    }
  }, [subAgentStateSignature]);
  useEffect(() => {
    if (activity !== "working" && activeAgentId !== "main") setActiveAgentId("main");
  }, [activity, activeAgentId]);

  const switchAgentView = (dir: -1 | 1) => {
    if (activity !== "working") return;
    const ids = ["main", ...subAgentViews.map((item) => item.toolCallId)];
    const current = Math.max(0, ids.indexOf(activeAgentId));
    setActiveAgentId(ids[(current + dir + ids.length) % ids.length]!);
    scrollToBottom();
  };

  const scrollKeys = { scrollByWheel, scrollByPage, scrollByLine };
  const ctrlDExit = {
    lastAt: ctrlDAtRef,
    notify: () => noticeChannel.push(t("notice.pressCtrlDAgain")),
    exit: doExit,
  };

  const clearNotices = () => {
    noticeChannel.clear();
    const sessionId = sessionRef.current?.sessionId;
    if (!sessionId) return;
    void clearSessionNotices(deps.connection, sessionId).catch((error: unknown) => {
      noticeChannel.push(t("notice.deleteAllFailed", { error: failureText(error) }), "error");
    });
  };
  const clearNoticesKeys = { clear: clearNotices };

  const clearAllNotices = async () => {
    let all: readonly NoticeView[];
    try {
      all = await deps.connection.api.notice.list.query({});
    } catch (error) {
      noticeChannel.push(
        t("notice.deleteAllAllListFailed", { error: failureText(error) }),
        "error",
      );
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
      await deps.connection.api.notice.deleteAll.mutate({});
    } catch (error) {
      noticeChannel.push(t("notice.deleteAllAllFailed", { error: failureText(error) }), "error");
      return;
    }
    noticeChannel.clear();
    noticeChannel.push(t("notice.deleteAllAllDone", { n: all.length }));
  };
  const clearAllNoticesKeys = { ask: () => void clearAllNotices() };

  const openImage = async () => {
    const images = openableImages(sessionRef.current?.messages ?? []);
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
      payload = await deps.connection.api.asset.get.query({ assetId: image.assetId });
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
  const openImageKeys = { open: () => void openImage() };

  useInput(
    (char, key) => {
      keyDebug(char, key);
      const paste = pasteRef.current!.feed(char);
      if (paste.kind === "pending") return;
      if (paste.kind === "text") {
        if (paste.text.length > 0) typeIntoDraft(paste.text);
        return;
      }
      if (bootError) {
        if (char === "k" || char === "K") {
          void openWizard({ kind: "menu" });
          return;
        }
        if (key.return || key.escape) exit("done");
        return;
      }
      if (handleScrollKey(char, key, scrollKeys)) return;
      if (key.return && (key.ctrl || key.shift)) {
        typeIntoDraft("\n");
        return;
      }
      if (char === "c" && key.ctrl) {
        if (working) sessionRef.current?.abort();
        else if (input.length > 0) {
          setInputText("");
          noticeChannel.push(t("notice.inputCleared"));
        } else void doExit();
        return;
      }
      if (char === "d" && key.ctrl && input.length > 0) {
        deleteAfterCursor();
        return;
      }
      if (handleCtrlDExit(char, key, ctrlDExit)) return;
      if (handleClearNoticesKey(char, key, clearNoticesKeys)) return;
      if (handleClearAllNoticesKey(char, key, clearAllNoticesKeys)) return;
      if (handleOpenImageKey(char, key, openImageKeys)) return;
      if (char === "r" && key.ctrl) {
        const current = sessionRef.current;
        if (current?.outputPaused === true) {
          void current.resumeInboxOutput().catch((error: unknown) => {
            noticeChannel.push(t("notice.resumeFailed", { error: failureText(error) }), "error");
          });
        }
        return;
      }
      if (char === "l" && key.ctrl) {
        clearTranscript();
        return;
      }
      if (char === "u" && key.ctrl) {
        deleteToStartOfLine();
        return;
      }
      if (char === "k" && key.ctrl) {
        deleteToEndOfLine();
        return;
      }
      if (char === "w" && key.ctrl) {
        deletePrevWhitespace();
        return;
      }
      if (char === "y" && key.ctrl) {
        yank();
        return;
      }
      if ((char === "_" && key.ctrl) || (char === "-" && key.ctrl && key.shift)) {
        undoEdit();
        return;
      }
      if (char === "s" && key.ctrl) {
        toggleStash();
        return;
      }
      if ((char === "v" && key.ctrl) || (key.super && (char === "v" || char === "V"))) {
        void pasteClipboard();
        return;
      }
      if (char === "a" && key.ctrl) {
        moveCursorToLineStart();
        return;
      }
      if (char === "e" && key.ctrl) {
        moveCursorToLineEnd();
        return;
      }
      if (char === "j" && key.ctrl) {
        typeIntoDraft("\n");
        return;
      }
      if ((char === "p" && key.ctrl) || (char === "n" && key.ctrl)) {
        const up = char === "p";
        if (menuCount > 0) {
          setMenuIndex((i) => (up ? (i + 1) % menuCount : (i - 1 + menuCount) % menuCount));
          return;
        }
        if (up) historyPrev();
        else historyNext();
        return;
      }
      if (key.backspace && (key.ctrl || key.super)) {
        deleteWordBeforeCursor();
        return;
      }
      if (key.delete && (key.ctrl || key.super)) {
        deleteWordAfterCursor();
        return;
      }
      if (key.return) {
        if (mention && fileMatches.length > 0) {
          completeMentionSelection();
          return;
        }
        void runSubmit(resolveSubmitText(input, hints, menuIndex));
        return;
      }
      if (key.tab && menuCount > 0) {
        if (mention) {
          completeMentionSelection();
          return;
        }
        const name = hints[menuIndex]?.name;
        if (name !== undefined) setInputText(`/${name} `);
        return;
      }
      if (key.upArrow || key.downArrow) {
        if (key.shift) {
          scrollByLine(key.upArrow ? -1 : 1);
          return;
        }
        if (menuCount > 0) {
          setMenuIndex((i) =>
            key.upArrow ? (i + 1) % menuCount : (i - 1 + menuCount) % menuCount,
          );
          return;
        }
        const wrapWidth = Math.max(4, (columns ?? 80) - 4);
        if (key.upArrow ? moveCursorUpRow(wrapWidth) : moveCursorDownRow(wrapWidth)) return;
        if (key.upArrow) historyPrev();
        else historyNext();
        return;
      }
      if ((key.leftArrow || key.rightArrow) && input.length === 0 && subAgentViews.length > 0) {
        switchAgentView(key.leftArrow ? -1 : 1);
        return;
      }
      if (key.leftArrow) {
        if (key.ctrl || key.super) moveCursorByWord(-1);
        else moveCursor(-1);
        return;
      }
      if (key.rightArrow) {
        if (key.ctrl || key.super) moveCursorByWord(1);
        else moveCursor(1);
        return;
      }
      if (key.home) {
        moveCursorToLineStart();
        return;
      }
      if (key.end) {
        moveCursorToLineEnd();
        return;
      }
      if (key.escape) {
        if (handingOff) {
          sessionRef.current?.abort();
          noticeChannel.push(t("notice.handoffAborted"));
          return;
        }
        if (mention && menuWant > 0) {
          setMentionOff(true);
          return;
        }
        if (working) {
          sessionRef.current?.abort();
          return;
        }
        if (pastedImages.length > 0 || restoredAssetIds.length > 0) {
          setPastedImages([]);
          setRestoredAssetIds([]);
          noticeChannel.push(t("notice.imagesCleared"));
          return;
        }
        setInputText("");
        scrollToBottom();
        return;
      }
      if (key.backspace) {
        if (handingOff) return;
        deleteBeforeCursor();
        return;
      }
      if (key.delete) {
        if (handingOff) return;
        deleteAfterCursor();
        return;
      }
      if (char && !key.ctrl && !key.meta && !key.super) {
        typeIntoDraft(char);
      }
    },
    { isActive: !pickerState && !formState && !detailState && !wizardStep },
  );

  if (wizardStep && wizardConfig && wizardAgents && wizardServers) {
    return (
      <ConfigWizard
        host={{ api: deps.connection.api }}
        workspaceId={session?.workspaceId ?? props.workspaceId ?? ""}
        config={wizardConfig}
        agents={wizardAgents.agents}
        servers={wizardServers}
        sessionsByAgent={wizardSessionsByAgent}
        initialStep={wizardStep}
        closeOnSave={wizardStep.kind !== "menu"}
        onClose={closeWizard}
      />
    );
  }

  if (bootError) {
    setCursorPosition(undefined);
    return (
      <Box flexDirection="column" paddingX={1}>
        <Text color={theme.error} wrap="truncate">
          {t("chat.bootFailed", { error: bootError })}
        </Text>
        <Text color={theme.dim} wrap="truncate">
          {t("chat.bootHint")}
        </Text>
      </Box>
    );
  }

  const cols = columns ?? 80;
  const pickerRows = pickerCapacity(rows ?? 24);
  const formRowsMax = pickerRows;
  const detailLines = detailState ? detailWindow(detailState.lines, cols) : [];

  const messages = session?.messages ?? [];
  const subAgents = session?.subAgents ?? [];
  const generating = activity === "working";
  const working = generating || blockingCommand !== null;
  const subAgentsSettled = !generating;
  const phaseFacts: PhaseFacts = {
    status: activity,
    messages,
    openedMessageId: session?.openedMessageId ?? null,
    handingOff,
  };
  const activeSub = subAgentsSettled
    ? null
    : (subAgents.find((item) => item.toolCallId === activeAgentId) ?? null);

  const userCount = messages.filter((m) => m.role === AgentNS.Role.User).length;
  const showPending = !activeSub && pendingUser != null && userCount <= pendingUser.base;

  const subTranscript = activeSub ? (session?.subAgentMessages(activeSub.toolCallId) ?? []) : [];
  const transcriptStart = transcriptFrom > messages.length ? 0 : transcriptFrom;
  const transcript = transcriptLines(
    activeSub ? subTranscript : messages.slice(transcriptStart),
    cols,
  );
  const showWelcome = !activeSub && !showPending && messages.length === 0;
  if (showWelcome) transcript.unshift(...welcomeLines({ columns: cols }));
  if (showPending) {
    const images = pendingUser!.images ?? [];
    transcript.push(
      ...messageToLines(
        {
          id: "__pending_user",
          createdAt: Date.now(),
          role: AgentNS.Role.User,
          content:
            images.length > 0
              ? [
                  { type: "text" as const, text: pendingUser!.text },
                  ...images.map(() => ({ type: "image_url" as const, image_url: { url: "" } })),
                ]
              : pendingUser!.text,
        },
        cols,
      ),
    );
  }

  const noticeBar = noticeBarContent(notices, cols);

  const agentTabs: AgentTab[] =
    subAgents.length > 0 && !subAgentsSettled
      ? [
          { id: "main", label: t("agentTabs.main") },
          ...subAgentStates.map(({ fact, status }) => ({
            id: fact.toolCallId,
            label: fact.name,
            status,
          })),
        ]
      : [];
  const activeTabId = activeSub ? activeSub.toolCallId : "main";
  const agentTabLines = agentTabs.length > 0 ? AGENT_TABS_LINES : 0;

  const statusProps: StatusBarProps = {
    blocks: session?.blocks ?? [],
    hint: !ready
      ? t("input.hint.initializing")
      : working
        ? t("input.hint.working")
        : session?.outputPaused === true && !handingOff
          ? t("input.hint.paused")
          : viewTop != null
            ? t("input.hint.scrolling")
            : t("input.hint.ready"),
    columns: cols,
  };
  const statusRows = statusBarRows(statusProps, cols);

  const attachmentCount = pastedImages.length + restoredAssetIds.length;
  const attachmentLines = attachmentCount > 0 ? 1 : 0;

  const phaseText = working || handingOff ? workingSpinnerLabel(phaseFacts, blockingCommand) : null;
  const phaseLines = phaseText ? 1 : 0;

  const inboxItems = session?.inbox ?? [];
  const inboxLines = inboxAreaLines(inboxItems.length);

  const layout = computeChatLayout({
    columns: cols,
    rows: usableFrameRows(rows ?? 24),
    transcript,
    input,
    hintCount: menuWant,
    noticeCount: noticeBar.height,
    attachmentLines,
    phaseLines,
    inboxLines,
    agentTabLines,
    overlay: pickerState ? "picker" : formState ? "form" : detailState ? "detail" : "none",
    pickerItems: pickerState ? Math.min(pickerState.items.length, pickerRows) : 0,
    formRows: formState
      ? Math.min(schemaRows(formState.schema, formState.buttons) + 1, formRowsMax)
      : 0,
    detailRows: detailState ? Math.min(detailLines.length, pickerRows) : 0,
    viewTop,
    statusBarLines: statusRows.length,
    anchor: showWelcome ? "center" : undefined,
  });
  layoutRef.current = layout;
  const isPlaceholder = input.length === 0;
  const inputLayout = layoutInput(
    isPlaceholder ? t("input.placeholder") : input,
    isPlaceholder ? 0 : cursor,
    Math.max(4, cols - 4),
  );
  const bodyLines = inputLayout.lines;
  const inputWin = inputWindow(bodyLines.length, inputLayout.cursorRow);
  const shownLines = bodyLines.slice(inputWin.from, inputWin.to);

  const cursorRowIndex = inputLayout.cursorRow - inputWin.from;
  const cursorRowChars = graphemes(shownLines[cursorRowIndex] ?? "");
  const cursorColInRow = Math.min(inputLayout.cursorCol, cursorRowChars.length);
  const cursorBefore = cursorRowChars.slice(0, cursorColInRow).join("");
  const cursorAt = cursorRowChars[cursorColInRow] ?? " ";
  const cursorAfter = cursorRowChars.slice(cursorColInRow + 1).join("");
  const cursorKey = `${cursorRowIndex}\u0000${cursorBefore}\u0000${cursorAt}\u0000${cursorAfter}`;
  const onCursorMeasure = (position: CursorPosition) => {
    setImePosition((prev) =>
      prev && prev.position.x === position.x && prev.position.y === position.y
        ? prev
        : { key: cursorKey, position },
    );
  };

  if (!pickerState && !formState && !detailState) {
    const measured = imePosition && imePosition.key === cursorKey ? imePosition.position : null;
    setCursorPosition(
      measured ??
        computeInputCursorPosition({
          transcriptLines: layout.lines.length,
          agentTabCount: agentTabLines,
          noticeCount: noticeBar.height,
          attachmentCount: attachmentLines,
          hintCount: layout.hintRows,
          phaseCount: phaseLines,
          inboxCount: inboxLines,
          cursorRow: cursorRowIndex,
          cursorCol: inputLayout.cursorCol,
          lineText: bodyLines[inputLayout.cursorRow] ?? "",
          placeholder: isPlaceholder,
        }),
    );
  } else {
    setCursorPosition(undefined);
  }

  animatingRef.current =
    activity === "working" || agentTabs.some((tab) => tab.status === "working");

  return (
    <AnimationClock.Provider value={tick}>
      <Box flexDirection="column" width={cols}>
        {layout.lines.map((line) => (
          <LineView key={line.key} line={line} />
        ))}

        {pickerState ? (
          <PickerOverlay
            title={pickerState.title}
            items={pickerState.items}
            columns={cols}
            maxRows={pickerRows}
            onPick={answerPicker}
          />
        ) : formState ? (
          <FormOverlay
            title={formState.title}
            schema={formState.schema}
            maxRows={formRowsMax}
            buttons={formState.buttons}
            onAnswer={answerForm}
          />
        ) : detailState ? (
          <DetailOverlay
            title={detailState.title}
            lines={detailLines}
            maxRows={pickerRows}
            onClose={closeDetail}
          />
        ) : (
          <Box flexDirection="column">
            {agentTabs.length > 0 ? <AgentTabs tabs={agentTabs} activeId={activeTabId} /> : null}
            <NoticeBar lines={noticeBar.lines} hint={noticeBar.hint} />

            {attachmentLines > 0 ? <PastedImagesBar count={attachmentCount} /> : null}

            {menuWant > 0 ? (
              <BottomMenu
                items={menuItems}
                selected={menuIndex}
                maxRows={layout.hintRows}
                columns={cols}
                topLine={scanningFiles ? t("mention.scanning") : undefined}
              />
            ) : null}

            {phaseText ? <PhaseLine label={phaseText} /> : null}

            <InboxArea items={inboxItems} />
            <Box paddingX={1}>
              <Text color={theme.border} wrap="truncate">
                {"─".repeat(Math.max(1, cols - 2))}
              </Text>
            </Box>
            <Box flexDirection="column" paddingX={1}>
              {shownLines.map((line, i) => {
                const prompt =
                  i === 0 && inputWin.from === 0 ? (
                    <Text color={theme.brand[0]} bold>
                      {"❯ "}
                    </Text>
                  ) : (
                    <Text>{"  "}</Text>
                  );
                if (isPlaceholder) {
                  return (
                    <Text key={i} wrap="truncate">
                      {prompt}
                      <Text color={theme.faint}>{line}</Text>
                    </Text>
                  );
                }
                if (i === cursorRowIndex) {
                  return (
                    <CursorInputRow
                      key={i}
                      firstLine={i === 0}
                      before={cursorBefore}
                      at={cursorAt}
                      after={cursorAfter}
                      onMeasure={onCursorMeasure}
                    />
                  );
                }
                return (
                  <Text key={i} wrap="truncate">
                    {prompt}
                    <Text>{line}</Text>
                  </Text>
                );
              })}
            </Box>
          </Box>
        )}

        <StatusBar {...statusProps} />
      </Box>
    </AnimationClock.Provider>
  );
}
