import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  Box,
  Text,
  measureElement,
  useApp,
  useCursor,
  useInput,
  useStdin,
  useWindowSize,
  type DOMElement,
} from "ink";
import { AgentNS } from "@ai-zen/agents-core";
import { keyDebug } from "../key-debug.js";
import { theme } from "../../theme.js";
import {
  AnimationClock,
  StatusBar,
  spinnerGlyph,
  BottomMenu,
  PastedImagesBar,
  InboxArea,
  AsyncTasksLine,
  type MenuItem,
  type StatusBlock,
} from "../components.js";
import { clipCells, displayWidth, graphemes, layoutInput, wrapHintLine } from "../text.js";
import type { NoticeView } from "../../types/index.js";
import { toDefinition } from "../../agents-store.js";
import type { AgentDefinition, AppConfig } from "../../config.js";
import { parseConfigDocument } from "../../config.js";
import { readConfig as readSettingsConfig } from "../../settings.js";
import { endpointHasKey } from "../../config-editor.js";
import { t } from "../../i18n/index.js";
import { failureText } from "../../failure.js";
import { clearSessionNotices } from "../../pending-notices.js";
import { phaseLine, type PhaseFacts } from "../../session-phase.js";
import { SessionRateSampler, sessionStatusOf } from "../../session-status.js";
import type { ChatSession, FileEntry, SessionState } from "../../session.js";
import type { SessionRegistry, SessionSink } from "../../sessions-registry.js";
import { tildePath } from "../../workspace.js";
import type {
  HostHandles,
  MessageStream,
  SessionMirrorSnapshot,
} from "../../server-client/index.js";
import {
  CommandHint,
  commandBlocksInput,
  matchCommandHints,
  parseCommandInput,
} from "../../commands/registry.js";
import { moveAfterGone, runCommand } from "../../commands/index.js";
import type { ChatCommandHost, CommandExitValue } from "../../commands/handlers.js";
import type { CommandClient, WizardEntryStep } from "../../commands/types.js";
import { ConfigWizard } from "../config-wizard/index.js";
import {
  MAX_CLIPBOARD_TEXT_BYTES,
  readClipboardImage,
  readClipboardText,
  type ClipboardImage,
} from "../../clipboard.js";
import { normalizePastedText, PasteAssembler } from "../paste.js";
import { BELL_IDLE_MS, ringBell } from "../bell.js";
import { extractMention, mentionInsertText, rankPaths } from "../mention.js";
import { userDrafts } from "../../chat-history.js";
import { chatInputWidth, chatInputInnerWidth, chatInputRowWidth, inputWindow } from "./input.js";
import { TRANSCRIPT_GAP_LINES, computeChatLayout, pickerCapacity } from "./layout.js";
import {
  CHAT_INPUT_BAR_WIDTH,
  CHAT_INPUT_PADDING_X,
  DEFAULT_TERMINAL_COLUMNS,
  DEFAULT_TERMINAL_ROWS,
  HINT_INSET,
  HINT_ROW_MIN_COLUMNS,
  MIN_CONTENT_COLUMNS,
  innerColumns,
} from "../layout-constants.js";
import { FrameBuffer } from "./frame-buffer.js";
import { LineView } from "./render.js";
import {
  EMPTY_MESSAGE_STREAM,
  ReasoningClock,
  messageToLines,
  transcriptLines,
  type MessageViewMode,
} from "./messages-view.js";
import { welcomeLines } from "./welcome.js";
import { DetailOverlay, FormOverlay, PickerOverlay, detailWindow } from "./overlays.js";
import { CursorAnchor, CursorInputRow, type CursorPosition } from "./input-row.js";
import { NoticeChannel, noticeLines, type Notice } from "./notice.js";
import { subscribeFatalNotices } from "../fatal-notices.js";
import { NoticeBar } from "./notice-bar.js";
import { useChatViewport } from "./use-chat-viewport.js";
import { useChatOverlays } from "./use-overlays.js";
import { useWizardHost } from "./use-wizard-host.js";
import { useInputEditing } from "./use-input-editing.js";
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
  connection: HostHandles;
  commandApi: CommandClient;
  sessions: SessionRegistry;
  logger: (line: string) => void;
  readClipboardImage: typeof readClipboardImage;
  readClipboardText: typeof readClipboardText;
  openPath: (file: string) => Promise<OpenFileResult>;
  writeTempImage: (base64: string, mime: string) => Promise<string>;
  ringBell: () => void;
}

type ChatDepsInput = Pick<ChatDeps, "connection" | "commandApi" | "sessions" | "logger"> &
  Partial<Omit<ChatDeps, "connection" | "commandApi" | "sessions" | "logger">>;

export interface ChatExitValue extends CommandExitValue {
  readonly messages?: readonly AgentNS.Message[];
  readonly view_mode?: MessageViewMode;
  readonly reconnectHost?: string;
}

export interface ChatScreenProps {
  agent_id?: string;
  deps: ChatDepsInput;
  workspace_id?: string;
  messages?: readonly AgentNS.Message[];
  session_id?: string;
  resume?: boolean;
  initialInput?: string;
  initialAssetIds?: readonly string[];
  initialPrompt?: string;
  initialNotice?: string;
  bootError?: string;
  initialViewMode?: MessageViewMode;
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

// 旋转器单独按 80ms 刷；消息流批处理帧是 60ms（frame-buffer.ts STREAM_FRAME_MS）
const ANIMATION_TICK_MS = 80;
const RATE_TICK_MS = 250;
const MENTION_POLL_ATTEMPTS = 20;
const MENTION_POLL_INTERVAL_MS = 500;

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

// 跨步的变化（新消息 / 忙闲 / 交接 / 排队与表单条数）当场画，不等 60ms 批：压着会看着像按了没反应
function stepOf(previous: SessionMirrorSnapshot | null, next: SessionMirrorSnapshot): boolean {
  if (previous === null) return true;
  if (previous.session === null || next.session === null) return true;
  if (previous.session.id !== next.session.id) return true;
  if (previous.messages.length !== next.messages.length) return true;
  if (previous.status?.state !== next.status?.state) return true;
  if (previous.handing_off !== next.handing_off) return true;
  if (previous.alive !== next.alive) return true;
  if (previous.input_paused !== next.input_paused) return true;
  if (previous.output_paused !== next.output_paused) return true;
  if (previous.inbox.length !== next.inbox.length) return true;
  if (previous.forms.length !== next.forms.length) return true;
  if (previous.async_tasks.length !== next.async_tasks.length) return true;
  return previous.notices.length !== next.notices.length;
}

function toneOfNotice(level: NoticeView["level"]): Notice["tone"] {
  return level === "error" ? "error" : level === "warning" ? "warn" : "info";
}

export function Chat(props: ChatScreenProps) {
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
    position: CursorPosition;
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
    return (
      <ConfigWizard
        host={{ client: deps.connection.client, modules: deps.connection.modules }}
        workspace_id={session?.workspace_id ?? props.workspace_id ?? ""}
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

  const cols = columns ?? DEFAULT_TERMINAL_COLUMNS;
  const frameRows = Math.max(1, rows ?? DEFAULT_TERMINAL_ROWS);
  const pickerRows = pickerCapacity(rows ?? DEFAULT_TERMINAL_ROWS);
  const formRowsMax = pickerRows;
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
  const onCursorMeasure = (position: CursorPosition) => {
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

  const overlay = pickerState ? (
    <PickerOverlay
      title={pickerState.title}
      items={pickerState.items}
      columns={cols}
      maxRows={pickerRows}
      initialValue={pickerState.initialValue}
      onPick={answerPicker}
    />
  ) : formState ? (
    <FormOverlay
      title={formState.title}
      schema={formState.schema}
      columns={cols}
      maxRows={formRowsMax}
      buttons={formState.buttons}
      onAnswer={answerForm}
    />
  ) : detailState ? (
    <DetailOverlay
      title={detailState.title}
      lines={detailLines}
      columns={cols}
      maxRows={pickerRows}
      onClose={closeDetail}
    />
  ) : null;

  return (
    <AnimationClock.Provider value={tick}>
      <Box flexDirection="column" width={cols} height={frameRows} overflowY="hidden">
        <Box flexDirection="column" width={cols} paddingX={2} height={frameRows}>
          <Box
            ref={transcriptBoxRef}
            flexDirection="column"
            flexGrow={1}
            flexShrink={1}
            minHeight={0}
            overflowY="hidden"
            justifyContent={showWelcome ? "center" : undefined}
          >
            {layout.lines.map((line) => (
              <LineView key={line.key} line={line} dim={overlayOpen} />
            ))}
          </Box>

          {TRANSCRIPT_GAP_LINES > 0 ? <Box height={TRANSCRIPT_GAP_LINES} /> : null}

          <Box ref={bottomBoxRef} flexDirection="column" flexShrink={0}>
            <NoticeBar lines={noticeLinesShown} columns={cols} dim={overlayOpen} />

            {attachmentCount > 0 ? (
              <PastedImagesBar count={attachmentCount} dim={overlayOpen} />
            ) : null}

            <InboxArea items={inboxItems} columns={cols} dim={overlayOpen} />

            <AsyncTasksLine tasks={asyncTasks} columns={cols} dim={overlayOpen} />

            <Box ref={footBoxRef} flexDirection="column">
              <Box flexDirection="row" width={chatInputRowWidth(cols)}>
                <Box width={CHAT_INPUT_BAR_WIDTH} flexShrink={0} backgroundColor={promptTone} />
                <Box
                  flexDirection="column"
                  width={chatInputInnerWidth(cols)}
                  paddingLeft={CHAT_INPUT_PADDING_X}
                  paddingRight={CHAT_INPUT_PADDING_X}
                  paddingTop={1}
                  paddingBottom={1}
                  backgroundColor={theme.surface}
                >
                  {shownRows.map((row, i) => {
                    if (isPlaceholder) {
                      const placeholderRow = (
                        <Text dimColor={overlayOpen}>
                          <Text color={theme.dim} dimColor={overlayOpen}>
                            {clipCells(row.text, inputWidth)}
                          </Text>
                        </Text>
                      );
                      return i === shownCursorIndex ? (
                        <CursorAnchor key={i} onMeasure={onCursorMeasure}>
                          {placeholderRow}
                        </CursorAnchor>
                      ) : (
                        <Box key={i} flexShrink={0}>
                          {placeholderRow}
                        </Box>
                      );
                    }
                    if (i === shownCursorIndex) {
                      return (
                        <CursorInputRow
                          key={i}
                          tone={promptTone}
                          dim={overlayOpen}
                          before={row.before ?? ""}
                          at={row.at ?? " "}
                          after={row.after ?? ""}
                          onMeasure={onCursorMeasure}
                        />
                      );
                    }
                    return (
                      <Text key={i} color={theme.assistant} dimColor={overlayOpen}>
                        {clipCells(row.text, inputWidth)}
                      </Text>
                    );
                  })}
                  <StatusBar
                    blocks={metaBlocks}
                    columns={metaColumns}
                    dim={overlayOpen}
                    inset={0}
                  />
                </Box>
              </Box>

              {hintPadLines > 0 ? <Box height={1} /> : null}
              {hintLines.map((line, i) => (
                <Box key={i} paddingX={1}>
                  <Text color={theme.dim} wrap="truncate" dimColor={overlayOpen}>
                    {line}
                  </Text>
                </Box>
              ))}
            </Box>
          </Box>
        </Box>

        {!overlayOpen && menuWant > 0 ? (
          <Box position="absolute" left={2} bottom={chrome.foot}>
            <BottomMenu
              items={menuItems}
              selected={menuIndex}
              maxRows={menuCapacity}
              columns={cols}
              tone={promptTone}
              topLine={scanningFiles ? t("mention.scanning") : undefined}
            />
          </Box>
        ) : null}

        {overlay === null ? null : (
          <Box
            position="absolute"
            top={0}
            left={0}
            width={cols}
            height={frameRows}
            alignItems="center"
            justifyContent="center"
          >
            {overlay}
          </Box>
        )}
      </Box>
    </AnimationClock.Provider>
  );
}

type ChatOverlays = ReturnType<typeof useChatOverlays>;
type WizardHostState = ReturnType<typeof useWizardHost>;
type AppControls = ReturnType<typeof useApp>;
type PendingUser = { text: string; base: number; images?: readonly ClipboardImage[] };
type PendingAssistant = { base: readonly string[]; armed: boolean };

function useChatWizardHost(options: {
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

function useBootState(initialBootError: string | undefined, noticeChannel: NoticeChannel) {
  const [bootError, setBootError] = useState<string | null>(initialBootError ?? null);
  const [ready, setReady] = useState(initialBootError !== undefined);
  // 起不来的那一格（没有可用助手、会话打不开…）：摆成一句提示，面板与命令照旧可用
  useEffect(() => {
    if (bootError === null) return;
    noticeChannel.push(t("chat.bootFailed", { error: bootError }), "error");
  }, [bootError]);
  return { ready, setReady, setBootError };
}

function useRateTicker(state: SessionState | null): void {
  const [, bumpRate] = useState(0);
  useEffect(() => {
    bumpRate((n) => n + 1);
    if (state !== "working") return;
    const timer = setInterval(() => bumpRate((n) => n + 1), RATE_TICK_MS);
    return () => clearInterval(timer);
  }, [state]);
}

function useTranscriptWindow(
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

function useViewMode(
  initialViewMode: MessageViewMode,
  connection: ChatDeps["connection"],
  exit: AppControls["exit"],
  sessionRef: RefObject<ChatSession | null>,
) {
  const [view_mode, setViewMode] = useState<MessageViewMode>(initialViewMode);
  const viewModeRef = useRef<MessageViewMode>(initialViewMode);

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
    setViewMode(next);
    return next;
  };
  return { view_mode, viewModeRef, toggleViewMode };
}

function usePendingAssistant(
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

function buildTranscript(options: {
  messages: readonly AgentNS.Message[];
  transcriptFrom: number;
  cols: number;
  streamOf: (id: string) => MessageStream;
  view_mode: MessageViewMode;
  working: boolean;
  generating: boolean;
  reasoningClock: ReasoningClock;
  opened_message_id: string | null;
  aborted_strategy: string;
  pendingUser: PendingUser | null;
  pendingAssistant: PendingAssistant | null;
  hasNewAssistant: boolean;
  handing_off: boolean;
  state: SessionState | null;
}) {
  const {
    messages,
    transcriptFrom,
    cols,
    streamOf,
    view_mode,
    working,
    generating,
    reasoningClock,
    opened_message_id,
    aborted_strategy,
    pendingUser,
    pendingAssistant,
    hasNewAssistant,
    handing_off,
    state,
  } = options;
  const userCount = messages.filter((m) => m.role === AgentNS.Role.User).length;
  const showPending = pendingUser != null && userCount <= pendingUser.base;
  const showPendingAssistant =
    pendingAssistant != null &&
    !hasNewAssistant &&
    !handing_off &&
    !(pendingAssistant.armed && (state === "idle" || state === null));
  const transcriptStart = transcriptFrom > messages.length ? 0 : transcriptFrom;
  reasoningClock.observe(messages, streamOf, generating, Date.now());
  const transcript = transcriptLines([...messages.slice(transcriptStart)], cols, streamOf, {
    mode: view_mode,
    working,
    reasoningSecondsOf: (id) => reasoningClock.secondsOf(id),
    opened_message_id,
    aborted_strategy,
  });
  const showWelcome = !showPending && !showPendingAssistant && transcript.length === 0;
  if (showWelcome) transcript.unshift(...welcomeLines({ columns: cols }));
  if (showPending) {
    const images = pendingUser!.images ?? [];
    transcript.push(
      ...messageToLines(
        {
          id: "__pending_user",
          created_at: Date.now(),
          role: AgentNS.Role.User,
          content:
            images.length > 0
              ? [
                  { type: "text" as const, text: pendingUser!.text },
                  ...images.map(() => ({ type: "asset" as const, asset_id: "" })),
                ]
              : pendingUser!.text,
        },
        cols,
      ),
    );
  }
  if (showPendingAssistant) {
    transcript.push(
      ...messageToLines(
        {
          id: "__pending_assistant",
          created_at: Date.now(),
          role: AgentNS.Role.Assistant,
          status: AgentNS.MessageStatus.Pending,
        },
        cols,
        undefined,
        { mode: view_mode, opened_message_id },
      ),
    );
  }
  return { transcript, showWelcome };
}

function useMeasuredChrome() {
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

function useChatConfig(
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

function useIdleBell(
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

function useChatNoticeAndImages(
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

function useChatForms(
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

function createPasteClipboard(options: {
  deps: ChatDeps;
  pastedImages: readonly ClipboardImage[];
  restoredAssetIds: readonly string[];
  setPastedImages: Dispatch<SetStateAction<readonly ClipboardImage[]>>;
  noticeChannel: NoticeChannel;
  typeIntoDraft: (text: string) => void;
}): () => Promise<void> {
  const { deps, pastedImages, restoredAssetIds, setPastedImages, noticeChannel, typeIntoDraft } =
    options;
  return async () => {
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
}

function useChatMention(options: {
  input: string;
  cursor: number;
  commandModules: readonly string[];
  state: SessionState | null;
  sessionRef: RefObject<ChatSession | null>;
  ready: boolean;
  noticeChannel: NoticeChannel;
  replaceRange: (start: number, end: number, text: string) => void;
}) {
  const { input, cursor, commandModules, state, sessionRef, ready, noticeChannel, replaceRange } =
    options;
  const [menuIndex, setMenuIndex] = useState(0);
  useEffect(() => {
    setMenuIndex(0);
  }, [input]);
  const [fileIndex, setFileIndex] = useState<readonly FileEntry[] | null>(null);
  const [mentionOff, setMentionOff] = useState(false);
  useEffect(() => {
    setMentionOff(false);
  }, [input, cursor]);

  const slash = input.startsWith("/") && !input.includes("\n") && !input.includes(" ");
  const hints: CommandHint[] = slash ? matchCommandHints(input.slice(1), commandModules) : [];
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
          hint.needsIdle === true && state === "working"
            ? `${t("cmd.menuNeedsIdle")} · ${hint.description}`
            : hint.description,
      }))
    : fileMatches.map((entry) => ({
        key: entry.path,
        label: entry.path,
      }));

  useEffect(() => {
    if (mention == null) return;
    const current = sessionRef.current;
    if (current === null || current.workspace_id == null) {
      setFileIndex([]);
      noticeChannel.push(t("notice.mentionNoWorkspace"));
      return;
    }
    let alive = true;
    void (async () => {
      for (let attempt = 0; attempt < MENTION_POLL_ATTEMPTS; attempt += 1) {
        const listed = await current.listWorkspaceFiles().catch(() => null);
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
        await new Promise((resolve) => setTimeout(resolve, MENTION_POLL_INTERVAL_MS));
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

  return {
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
    dismissMention: () => setMentionOff(true),
  };
}

function useChatSubmit(options: {
  sessionRef: RefObject<ChatSession | null>;
  working: boolean;
  handing_off: boolean;
  clearDraft: () => void;
  scrollToBottom: () => void;
  clearNotices: () => void;
  commandHost: (current: ChatSession | null) => ChatCommandHost;
  pastedImages: readonly ClipboardImage[];
  restoredAssetIds: readonly string[];
  setPastedImages: Dispatch<SetStateAction<readonly ClipboardImage[]>>;
  setRestoredAssetIds: Dispatch<SetStateAction<readonly string[]>>;
  setPendingUser: Dispatch<SetStateAction<PendingUser | null>>;
  setPendingAssistant: Dispatch<SetStateAction<PendingAssistant | null>>;
  setBlockingCommand: Dispatch<SetStateAction<string | null>>;
  assistantIds: readonly string[];
  noticeChannel: NoticeChannel;
}): (text: string, options?: { asMessage?: boolean }) => Promise<void> {
  const {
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
  } = options;
  return async (text: string, submitOptions: { asMessage?: boolean } = {}) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (handing_off) {
      noticeChannel.push(t("notice.handoffBlocksInput"));
      return;
    }
    const ownsWorking = !working;
    clearDraft();
    scrollToBottom();
    clearNotices();

    const command = submitOptions.asMessage ? null : parseCommandInput(trimmed);
    if (command) {
      const name = command.name;
      const blocksInput = commandBlocksInput(name) && ownsWorking;
      if (blocksInput) setBlockingCommand(name);
      try {
        await runCommand(name, trimmed, commandHost(sessionRef.current));
      } finally {
        if (blocksInput) setBlockingCommand(null);
      }
      return;
    }

    if (sessionRef.current === null) {
      noticeChannel.push(t("chat.noSession"), "error");
      return;
    }

    const base = sessionRef.current.messages.filter((m) => m.role === AgentNS.Role.User).length;
    const images = pastedImages;
    const restored = restoredAssetIds;
    setPastedImages([]);
    setRestoredAssetIds([]);
    if (ownsWorking) {
      setPendingUser({ text: trimmed, base, images });
      setPendingAssistant({ base: assistantIds, armed: false });
    }
    const current = sessionRef.current!;
    const paused = current.output_paused === true;
    try {
      await current.send(trimmed, { images, asset_ids: [...restored] });
      if (paused) {
        try {
          await current.resumeInboxOutput();
        } catch (error) {
          noticeChannel.push(t("notice.resumeFailed", { error: failureText(error) }), "error");
          return;
        }
      }
      await current.waitForReply();
    } catch (error) {
      noticeChannel.push(failureText(error), "error");
    } finally {
      if (ownsWorking) {
        setPendingUser(null);
        setPendingAssistant(null);
      }
    }
  };
}

function createCommandHost(options: {
  deps: ChatDeps;
  commandModules: readonly string[];
  noticeChannel: NoticeChannel;
  clearTranscript: () => void;
  toggleViewMode: () => MessageViewMode;
  exit: AppControls["exit"];
  viewModeRef: RefObject<MessageViewMode>;
  suspendTerminal: AppControls["suspendTerminal"];
  openWizard: WizardHostState["openWizard"];
  openKeyEditor: WizardHostState["openKeyEditor"];
  doExit: () => void;
  pushPicker: ChatOverlays["pushPicker"];
  pushDetail: ChatOverlays["pushDetail"];
  setInputText: (text: string) => void;
  refreshLocale: () => void;
  refreshTheme: () => void;
  workspace_id: string | undefined;
}): (current: ChatSession | null) => ChatCommandHost {
  const {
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
    refreshLocale,
    refreshTheme,
    workspace_id,
  } = options;
  return (current: ChatSession | null) => ({
    session: current,
    client: deps.commandApi,
    modules: commandModules,
    logger: deps.logger,
    notice: (text, tone) => noticeChannel.push(text, tone),
    clearTranscript,
    toggleViewMode,
    exit: (value?: CommandExitValue) =>
      exit(value === undefined ? undefined : { ...value, view_mode: viewModeRef.current }),
    suspendTerminal,
    openWizard: async (step: WizardEntryStep) => {
      await openWizard(step);
    },
    openKeyEditor,
    ensureKey: async (endpoint_id: string) => {
      const closed = await openWizard({ kind: "edit", field: "api_key", endpoint_id });
      if (!closed?.dirty) return false;
      const { endpoints } = await deps.connection.client.models.endpoints.list.query();
      return endpointHasKey(parseConfigDocument({ endpoints }), endpoint_id);
    },
    doExit,
    pick: (title, items, pickOptions) => pushPicker(title, items, pickOptions),
    newSession: () => deps.sessions.newSegment(workspace_id),
    liveSessions: deps.sessions.list().map((live) => ({
      session_id: live.session_id,
      name: live.name ?? live.session_id,
      state: live.state,
      alive: live.alive,
      errored: live.errored,
      phaseText: live.phaseText,
      inboxPending: live.inboxPending,
    })),
    dropSession: (session_id) => deps.sessions.drop(session_id),
    setInputText,
    refreshLocale,
    refreshTheme,
    showDetail: (title, lines) => pushDetail(title, lines),
    hostMode: deps.connection.mode,
    hostLauncher: deps.connection.launcher,
  });
}

interface ChatKeymapOptions {
  isActive: boolean;
  working: boolean;
  handing_off: boolean;
  input: string;
  columns: number | undefined;
  sessionRef: RefObject<ChatSession | null>;
  noticeChannel: NoticeChannel;
  scrollByWheel: (dir: -1 | 1) => void;
  scrollByPage: (dir: -1 | 1) => void;
  scrollByLine: (dir: -1 | 1) => void;
  scrollToBottom: () => void;
  typeIntoDraft: (text: string) => void;
  reportAbortFailed: (error: unknown) => void;
  doExit: () => void;
  clearTranscript: () => void;
  clearNotices: () => void;
  clearAllNotices: () => Promise<void>;
  openImage: () => Promise<void>;
  pasteClipboard: () => Promise<void>;
  setInputText: (text: string) => void;
  deleteBeforeCursor: () => void;
  deleteAfterCursor: () => void;
  deleteWordBeforeCursor: () => void;
  deleteWordAfterCursor: () => void;
  deleteToStartOfLine: () => void;
  deleteToEndOfLine: () => void;
  deletePrevWhitespace: () => void;
  yank: () => void;
  undoEdit: () => void;
  toggleStash: () => void;
  moveCursor: (delta: number) => void;
  moveCursorToLineStart: () => void;
  moveCursorToLineEnd: () => void;
  moveCursorUpRow: (width: number) => boolean;
  moveCursorDownRow: (width: number) => boolean;
  moveCursorByWord: (dir: -1 | 1) => void;
  historyPrev: () => void;
  historyNext: () => void;
  runSubmit: (text: string, options?: { asMessage?: boolean }) => Promise<void>;
  hints: CommandHint[];
  menuIndex: number;
  setMenuIndex: Dispatch<SetStateAction<number>>;
  menuCount: number;
  menuWant: number;
  mention: ReturnType<typeof extractMention>;
  fileMatches: readonly FileEntry[];
  completeMentionSelection: () => void;
  dismissMention: () => void;
  pastedImages: readonly ClipboardImage[];
  restoredAssetIds: readonly string[];
  setPastedImages: Dispatch<SetStateAction<readonly ClipboardImage[]>>;
  setRestoredAssetIds: Dispatch<SetStateAction<readonly string[]>>;
}

function useChatKeymap(options: ChatKeymapOptions): void {
  const {
    isActive,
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
  } = options;
  const pasteRef = useRef<PasteAssembler | null>(null);
  if (pasteRef.current == null) pasteRef.current = new PasteAssembler();
  const ctrlDAtRef = useRef(0);
  const ctrlDExit = {
    lastAt: ctrlDAtRef,
    notify: () => noticeChannel.push(t("notice.pressCtrlDAgain")),
    exit: doExit,
  };
  const clearNoticesKeys = { clear: clearNotices };
  const clearAllNoticesKeys = { ask: () => void clearAllNotices() };
  const openImageKeys = { open: () => void openImage() };
  const scrollKeys = { scrollByWheel, scrollByPage, scrollByLine };

  const resumeOutput = () => {
    const current = sessionRef.current;
    if (current?.output_paused === true) {
      void current.resumeInboxOutput().catch((error: unknown) => {
        noticeChannel.push(t("notice.resumeFailed", { error: failureText(error) }), "error");
      });
    }
  };
  const stepMenuOrHistory = (up: boolean) => {
    if (menuCount > 0) {
      setMenuIndex((i) => (up ? (i + 1) % menuCount : (i - 1 + menuCount) % menuCount));
      return;
    }
    if (up) historyPrev();
    else historyNext();
  };
  const ctrlCharActions: Record<string, () => void> = {
    r: resumeOutput,
    l: clearTranscript,
    u: deleteToStartOfLine,
    k: deleteToEndOfLine,
    w: deletePrevWhitespace,
    y: yank,
    s: toggleStash,
    v: () => void pasteClipboard(),
    a: moveCursorToLineStart,
    e: moveCursorToLineEnd,
    j: () => typeIntoDraft("\n"),
    p: () => stepMenuOrHistory(true),
    n: () => stepMenuOrHistory(false),
  };

  useInput(
    (char, key) => {
      keyDebug(char, key);
      const paste = pasteRef.current!.feed(char);
      if (paste.kind === "pending") return;
      if (paste.kind === "text") {
        if (paste.text.length > 0) typeIntoDraft(paste.text);
        return;
      }
      if (handleScrollKey(char, key, scrollKeys)) return;
      if (key.return && (key.ctrl || key.shift)) {
        typeIntoDraft("\n");
        return;
      }
      if (char === "c" && key.ctrl) {
        if (working) void sessionRef.current?.abort().catch(reportAbortFailed);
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
      if ((char === "_" && key.ctrl) || (char === "-" && key.ctrl && key.shift)) {
        undoEdit();
        return;
      }
      if (key.ctrl && char !== "") {
        const action = ctrlCharActions[char];
        if (action !== undefined) {
          action();
          return;
        }
      }
      if (key.super && (char === "v" || char === "V")) {
        void pasteClipboard();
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
        const wrapWidth = innerColumns(columns ?? DEFAULT_TERMINAL_COLUMNS);
        if (key.upArrow ? moveCursorUpRow(wrapWidth) : moveCursorDownRow(wrapWidth)) return;
        if (key.upArrow) historyPrev();
        else historyNext();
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
        if (handing_off) {
          void sessionRef.current?.abort().catch(reportAbortFailed);
          noticeChannel.push(t("notice.handoffAborted"));
          return;
        }
        if (mention && menuWant > 0) {
          dismissMention();
          return;
        }
        if (working) {
          void sessionRef.current?.abort().catch(reportAbortFailed);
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
        if (handing_off) return;
        deleteBeforeCursor();
        return;
      }
      if (key.delete) {
        if (handing_off) return;
        deleteAfterCursor();
        return;
      }
      if (char && !key.ctrl && !key.meta && !key.super) {
        typeIntoDraft(char);
      }
    },
    { isActive },
  );
}

function useChatSessionSubscription(options: {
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

interface InputRowView {
  readonly text: string;
  readonly cursor: boolean;
  readonly before?: string;
  readonly at?: string;
  readonly after?: string;
}

function buildInputRows(input: string, cursor: number, columns: number) {
  const isPlaceholder = input.length === 0;
  const inputWidth = chatInputWidth(columns);
  const inputLayout = layoutInput(
    isPlaceholder ? t("input.placeholder") : input,
    isPlaceholder ? 0 : cursor,
    inputWidth,
  );
  const bodyLines = inputLayout.lines;
  const cursorRowChars = graphemes(bodyLines[inputLayout.cursorRow] ?? "");
  const cursorColInRow = Math.min(inputLayout.cursorCol, cursorRowChars.length);
  const cursorAtEnd = cursorColInRow >= cursorRowChars.length;
  // 光标在行尾且这行已满：光标块放不下，单占一行（不挤掉行首的字）
  const cursorOwnRow =
    !isPlaceholder &&
    cursorAtEnd &&
    displayWidth(bodyLines[inputLayout.cursorRow] ?? "") >= inputWidth;
  const inputRows: InputRowView[] = bodyLines.map((line, index) => {
    if (isPlaceholder || index !== inputLayout.cursorRow || cursorOwnRow) {
      return { text: line, cursor: false };
    }
    return {
      text: line,
      cursor: true,
      before: cursorRowChars.slice(0, cursorColInRow).join(""),
      at: cursorRowChars[cursorColInRow] ?? " ",
      after: cursorRowChars.slice(cursorColInRow + 1).join(""),
    };
  });
  let cursorRowIndex = isPlaceholder
    ? inputLayout.cursorRow
    : inputRows.findIndex((row) => row.cursor);
  if (cursorOwnRow) {
    inputRows.splice(inputLayout.cursorRow + 1, 0, {
      text: "",
      cursor: true,
      before: "",
      at: " ",
      after: "",
    });
    cursorRowIndex = inputLayout.cursorRow + 1;
  }
  const inputWin = inputWindow(inputRows.length, cursorRowIndex);
  const shownRows = inputRows.slice(inputWin.from, inputWin.to);
  const shownCursorIndex = cursorRowIndex - inputWin.from;
  const cursorRow = inputRows[cursorRowIndex];
  const cursorBefore = cursorRow?.before ?? "";
  const cursorAt = cursorRow?.at ?? " ";
  const cursorAfter = cursorRow?.after ?? "";
  const cursorKey = `${shownCursorIndex}\u0000${cursorBefore}\u0000${cursorAt}\u0000${cursorAfter}`;
  return { isPlaceholder, inputWidth, shownRows, shownCursorIndex, cursorKey };
}
