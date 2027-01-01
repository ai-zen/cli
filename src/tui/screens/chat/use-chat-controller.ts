import { useRef, useState } from "react";
import { useApp, useCursor, useStdin, useWindowSize } from "ink";
import { AgentNS } from "@ai-zen/agents-core";
import { theme } from "../../../theme.js";
import { tildePath } from "../../../workspace.js";
import { t } from "../../../i18n/index.js";
import { failureText } from "../../../failure.js";
import { sessionStatusOf, SessionRateSampler } from "../../../session-status.js";
import type { PhaseFacts } from "../../../session-phase.js";
import type { ChatSession } from "../../../session.js";
import { userDrafts } from "../../../chat-history.js";
import { type ClipboardImage, readClipboardImage, readClipboardText } from "../../../clipboard.js";
import { openFileWithSystemApp, writeTempImageFile } from "../../../system-editor.js";
import {
  DEFAULT_TERMINAL_COLUMNS,
  DEFAULT_TERMINAL_ROWS,
  HINT_INSET,
  HINT_ROW_MIN_COLUMNS,
  MIN_CONTENT_COLUMNS,
} from "../../layout-constants.js";
import { spinnerGlyph, type StatusBlock } from "../../components.js";
import { wrapHintLine } from "../../text.js";
import { ringBell } from "../../bell.js";
import { useChatViewport } from "../use-chat-viewport.js";
import { useChatOverlays } from "../use-overlays.js";
import { useInputEditing } from "../use-input-editing.js";
import { computeChatLayout, pickerCapacity } from "../layout.js";
import { detailWindow } from "../overlays.js";
import { noticeLines } from "../notice.js";
import { EMPTY_MESSAGE_STREAM, ReasoningClock } from "../messages-view.js";
import { buildInputRows, buildTranscript, workingSpinnerLabel } from "./support.js";
import {
  useAnimationClock,
  useBootState,
  useChatConfig,
  useChatForms,
  useChatNoticeAndImages,
  useChatSessionSubscription,
  useChatWizardHost,
  useIdleBell,
  useMeasuredChrome,
  usePendingAssistant,
  useRateTicker,
  useTranscriptWindow,
  useViewMode,
} from "./use-chat-session.js";
import {
  createCommandHost,
  createPasteClipboard,
  useChatMention,
  useChatSubmit,
} from "./use-chat-input.js";
import { useChatKeymap } from "./use-chat-keymap.js";
import type { ChatDeps, ChatScreenProps, PendingUser } from "./types.js";

export function useChatController(props: ChatScreenProps) {
  const animatingRef = useRef(false);
  const tick = useAnimationClock(animatingRef);

  const deps: ChatDeps = {
    readClipboardImage,
    readClipboardText,
    openPath: (file) => openFileWithSystemApp(file),
    writeTempImage: (base64, mime) => writeTempImageFile(base64, mime),
    ringBell: () => ringBell(),
    ...props.deps,
  };
  const commandModules: readonly string[] = deps.connection.modules;

  const { exit, suspendTerminal } = useApp();
  const { setCursorPosition } = useCursor();
  const { stdin } = useStdin();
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

  const sessionRef = useRef<ChatSession | null>(null);
  const session = sessionRef.current;
  const workspaceIdRef = useRef<string | null>(props.workspace_id ?? null);
  if (session?.workspace_id != null) workspaceIdRef.current = session.workspace_id;
  const state = session?.state ?? null;
  const handing_off = session?.handing_off ?? false;
  const messages = session?.messages ?? [];
  const assistantIds = messages
    .filter((m) => m.role === AgentNS.Role.Assistant)
    .map((m) => m.id ?? "");

  const { noticeChannel, notices, clearNotices, clearAllNotices, openImage } =
    useChatNoticeAndImages(deps, sessionRef, session, pushPicker);
  const { workspaceCwd, appConfig, agentDefinition, readConfig } = useChatConfig(
    deps.connection.client,
    props,
    session,
    (text, tone) => noticeChannel.push(text, tone),
  );
  const { ready, setReady, setBootError } = useBootState(props.bootError, noticeChannel);
  const { viewTop, layoutRef, scrollByPage, scrollByLine, scrollByWheel, scrollToBottom } =
    useChatViewport();

  const [blockingCommand, setBlockingCommand] = useState<string | null>(null);
  const generating = state === "working";
  const working = generating || blockingCommand !== null;
  const model_id = session?.model_id ?? "";
  const [, bumpLocale] = useState(0);
  const [, bumpTheme] = useState(0);
  const [, setTick] = useState(0);
  const forceRender = () => setTick((n) => n + 1);
  const doExit = () => {
    exit("done");
  };
  const [imePosition, setImePosition] = useState<{
    key: string;
    position: { x: number; y: number };
  } | null>(null);
  const [pendingUser, setPendingUser] = useState<PendingUser | null>(null);
  const { pendingAssistant, setPendingAssistant, hasNewAssistant } = usePendingAssistant(
    state,
    handing_off,
    assistantIds,
  );
  const [pastedImages, setPastedImages] = useState<readonly ClipboardImage[]>([]);
  const [restoredAssetIds, setRestoredAssetIds] = useState<readonly string[]>(
    () => props.initialAssetIds ?? [],
  );
  const [transcriptFrom, setTranscriptFrom] = useState(0);
  const { view_mode, viewModeRef, toggleViewMode } = useViewMode(
    props.initialViewMode ?? "detailed",
    deps.connection,
    exit,
    sessionRef,
  );
  const reasoningClockRef = useRef<ReasoningClock | null>(null);
  if (reasoningClockRef.current == null) reasoningClockRef.current = new ReasoningClock();

  const ringIfIdle = useIdleBell(stdin, state, appConfig?.bell_on_idle ?? true, deps.ringBell);

  const samplerRef = useRef<SessionRateSampler | null>(null);
  if (samplerRef.current == null) samplerRef.current = new SessionRateSampler();

  const {
    wizardStep,
    wizardConfig,
    wizardAgents,
    wizardServers,
    wizardSessionsByAgent,
    openWizard,
    openKeyEditor,
    closeWizard,
  } = useChatWizardHost({
    deps,
    props,
    model_id,
    session,
    sessionRef,
    viewModeRef,
    exit,
    readConfig,
    noticeChannel,
  });

  useRateTicker(state);

  // 不吞：吞了的症状是「按了 Esc，这一轮还在跑，界面什么都不说」
  const reportAbortFailed = (error: unknown) => {
    noticeChannel.push(failureText(error), "error");
  };
  const { clearTranscript } = useTranscriptWindow(sessionRef, setTranscriptFrom, noticeChannel);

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
    restoreAttachments: (images, asset_ids) => {
      setPastedImages(images);
      setRestoredAssetIds(asset_ids);
    },
  });
  const typeIntoDraft = handing_off ? () => {} : insertAtCursor;
  const {
    menuIndex,
    setMenuIndex,
    hints,
    mention,
    fileMatches,
    scanningFiles,
    menuCount,
    menuWant,
    menuItems,
    completeMentionSelection,
    dismissMention,
  } = useChatMention({
    input,
    cursor,
    commandModules,
    state,
    sessionRef,
    ready,
    noticeChannel,
    replaceRange,
  });

  const pasteClipboard = createPasteClipboard({
    deps,
    pastedImages,
    restoredAssetIds,
    setPastedImages,
    noticeChannel,
    typeIntoDraft,
  });
  const commandHost = createCommandHost({
    deps,
    commandModules,
    noticeChannel,
    clearTranscript,
    toggleViewMode,
    exit,
    viewModeRef,
    suspendTerminal,
    openWizard,
    openKeyEditor,
    doExit,
    pushPicker,
    pushDetail,
    setInputText,
    refreshLocale: () => bumpLocale((n) => n + 1),
    refreshTheme: () => bumpTheme((n) => n + 1),
    workspace_id: props.workspace_id,
  });
  const runSubmit = useChatSubmit({
    sessionRef,
    working,
    handing_off,
    clearDraft,
    scrollToBottom,
    clearNotices,
    commandHost,
    pastedImages,
    restoredAssetIds,
    setPastedImages,
    setRestoredAssetIds,
    setPendingUser,
    setPendingAssistant,
    setBlockingCommand,
    assistantIds,
    noticeChannel,
  });

  useChatKeymap({
    isActive: !pickerState && !formState && !detailState && !wizardStep,
    working,
    handing_off,
    input,
    columns,
    sessionRef,
    noticeChannel,
    scrollByWheel,
    scrollByPage,
    scrollByLine,
    scrollToBottom,
    typeIntoDraft,
    reportAbortFailed,
    doExit,
    clearTranscript,
    clearNotices,
    clearAllNotices,
    openImage,
    pasteClipboard,
    setInputText,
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
    runSubmit,
    hints,
    menuIndex,
    setMenuIndex,
    menuCount,
    menuWant,
    mention,
    fileMatches,
    completeMentionSelection,
    dismissMention,
    pastedImages,
    restoredAssetIds,
    setPastedImages,
    setRestoredAssetIds,
  });
  useChatForms(session, sessionRef, ringIfIdle, pushForm, noticeChannel);
  useChatSessionSubscription({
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
  });

  const { transcriptBoxRef, bottomBoxRef, footBoxRef, chrome } = useMeasuredChrome();

  if (wizardStep && wizardConfig && wizardAgents && wizardServers) {
    return {
      wizard: {
        host: { client: deps.connection.client, modules: deps.connection.modules },
        workspace_id: session?.workspace_id ?? props.workspace_id ?? "",
        config: wizardConfig,
        agents: wizardAgents.agents,
        servers: wizardServers,
        sessionsByAgent: wizardSessionsByAgent,
        initialStep: wizardStep,
        closeOnSave: wizardStep.kind !== "menu",
        onClose: closeWizard,
      },
      chat: null,
    };
  }

  const cols = columns ?? DEFAULT_TERMINAL_COLUMNS;
  const frameRows = Math.max(1, rows ?? DEFAULT_TERMINAL_ROWS);
  const pickerRows = pickerCapacity(rows ?? DEFAULT_TERMINAL_ROWS);
  const detailLines = detailState ? detailWindow(detailState.lines, cols) : [];
  const overlayOpen = pickerState !== null || formState !== null || detailState !== null;

  const streamOf = (id: string) => (session === null ? EMPTY_MESSAGE_STREAM : session.streamOf(id));
  const phaseFacts: PhaseFacts = {
    status: state,
    messages,
    opened_message_id: session?.opened_message_id ?? null,
    handing_off,
    streamOf,
  };
  const { transcript, showWelcome } = buildTranscript({
    messages,
    transcriptFrom,
    cols,
    streamOf,
    view_mode,
    working,
    generating,
    reasoningClock: reasoningClockRef.current!,
    opened_message_id: phaseFacts.opened_message_id,
    aborted_strategy: appConfig?.aborted_strategy ?? "keep",
    pendingUser,
    pendingAssistant,
    hasNewAssistant,
    handing_off,
    state,
  });

  const noticeLinesShown = noticeLines(notices, cols);

  const status =
    appConfig === null || session === null
      ? null
      : sessionStatusOf({
          session,
          config: appConfig,
          definition: agentDefinition,
          rate: samplerRef.current!.sample(session),
        });

  const hint = !ready
    ? t("input.hint.initializing")
    : session === null
      ? t("chat.noSession")
      : working
        ? t("input.hint.working")
        : session?.output_paused === true && !handing_off
          ? t("input.hint.paused")
          : viewTop != null
            ? t("input.hint.scrolling")
            : t("input.hint.ready");
  const phaseText =
    working || handing_off ? workingSpinnerLabel(phaseFacts, blockingCommand) : null;
  const phaseBlock: StatusBlock | null =
    phaseText === null
      ? null
      : { id: "phase", facts: { spinner: spinnerGlyph(tick), label: phaseText } };
  const metaBlocks: StatusBlock[] = [
    ...(status?.blocks ?? []).filter((block) => block.id !== "keys"),
    ...(phaseBlock === null ? [] : [phaseBlock]),
  ];
  const metaColumns = Math.max(HINT_ROW_MIN_COLUMNS, cols - HINT_INSET);
  const hintWidth = Math.max(MIN_CONTENT_COLUMNS, cols - HINT_INSET);
  const hintLines = [
    ...wrapHintLine(workspaceCwd === null ? null : tildePath(workspaceCwd), hint, hintWidth),
    ...(noticeLinesShown.length === 0
      ? []
      : wrapHintLine(null, t("notice.deleteAllHint"), hintWidth)),
  ];
  const hintPadLines = hintLines.length > 0 ? 1 : 0;

  const attachmentCount = pastedImages.length + restoredAssetIds.length;

  const inboxItems = session?.inbox ?? [];
  const asyncTasks = session?.async_tasks ?? [];

  const layout = computeChatLayout({ transcript, viewTop, visibleRows: chrome.transcript });
  layoutRef.current = layout;
  const menuCapacity = Math.max(1, frameRows - chrome.bottom);
  const { isPlaceholder, inputWidth, shownRows, shownCursorIndex, cursorKey } = buildInputRows(
    input,
    cursor,
    cols,
  );
  const onCursorMeasure = (position: { x: number; y: number }) => {
    setImePosition((prev) =>
      prev && prev.position.x === position.x && prev.position.y === position.y
        ? prev
        : { key: cursorKey, position },
    );
  };

  if (!pickerState && !formState && !detailState) {
    const measured = imePosition && imePosition.key === cursorKey ? imePosition.position : null;
    setCursorPosition(measured ?? undefined);
  } else {
    setCursorPosition(undefined);
  }

  animatingRef.current = state === "working";

  const promptTone = working
    ? theme.running
    : session?.output_paused === true
      ? theme.warn
      : theme.brand[0];

  const overlay = pickerState
    ? { kind: "picker" as const, state: pickerState }
    : formState
      ? { kind: "form" as const, state: formState }
      : detailState
        ? { kind: "detail" as const, state: detailState, lines: detailLines }
        : null;

  return {
    wizard: null,
    chat: {
      tick,
      cols,
      frameRows,
      pickerRows,
      overlayOpen,
      transcriptBoxRef,
      bottomBoxRef,
      footBoxRef,
      chrome,
      layout,
      showWelcome,
      noticeLinesShown,
      attachmentCount,
      inboxItems,
      asyncTasks,
      promptTone,
      isPlaceholder,
      inputWidth,
      shownRows,
      shownCursorIndex,
      onCursorMeasure,
      metaBlocks,
      metaColumns,
      hintPadLines,
      hintLines,
      menuWant,
      menuItems,
      menuIndex,
      menuCapacity,
      scanningFiles,
      overlay,
      answerPicker,
      answerForm,
      closeDetail,
    },
  };
}

type ChatController = ReturnType<typeof useChatController>;
export type ChatViewState = Extract<ChatController, { wizard: null }>["chat"];
