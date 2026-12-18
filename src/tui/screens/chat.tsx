/**
 * 会话主屏：一屏之内把「一段会话此刻的样子」画出来，并把按键接到该去的地方。
 *
 * 为什么这一个文件这么大、而且不拆：它管的是一件**节奏**的事 —— 哪一格变了要立刻上屏、哪一格可以等
 * 60ms、输入框与转录谁先算、按下的键此刻是「输入」还是「中断」。这些判断彼此咬着（阶段行占几行决定
 * 输入框摆在哪、忙闲决定 Ctrl+C 是中止还是清草稿），拆成两半就得把同一批状态各存一份。
 *
 * 保证四件：
 *
 * 1. **读口只读会话那一面**：忙闲、两道闸、交接、排队区、子代理栏全部从 `ChatSession` 的 getter 现读
 *    （那几格是镜像派生），屏里不存第二份「这一段在不在跑」；状态栏那五块由 `sessionStatusOf(...)`
 *    每帧现算（配置那一份由这一屏持有 —— 写完配置自己重读，见 {@link Chat.readConfig}）；
 * 2. **合帧归屏**：`ChatSession` 每来一片就叫一次听众（那是**事实**），什么时候上屏是这一层的意见
 *    —— 连续来的字走 60ms 合帧（`FrameBuffer`），换了消息 / 状态翻了 / 这一段没了这三种当场画
 *    （{@link stepOf}）。会话那一面不提供「立刻」位，也不该提供：那一格是对渲染节流的意见；
 * 3. **会话的生死不归屏**：卸载只摘听众（`sessions.detach`），不 `dispose`、不 `abort` —— 切走的那一段
 *    还在后台跑。换到哪一段、删了之后去哪儿都由命令层与登记表决定，这一屏只照它们说的退出或重挂；
 * 4. **不兜底**：配置读不到就把那一句说出来（`chat.configReadFailed`），投递失败把宿主那一句原样上屏，
 *    从不拿一个猜出来的值把界面填满。
 *
 * 从不：自己订流（镜像已经订了那一条）、自己算状态栏那五块（`sessionStatusOf` 一处算）、自己查
 * `tool_calls` 认子代理的名字（镜像那一栏自带 `name`）、把 `image_url` 写回正文（那一格是出网那一刻的
 * 形状，见 `dev-docs/ledger/SESSION-SURFACE.md` §五）。
 *
 * 三件旧版有、今天没有的东西，这一屏里按新形状写（不是兼容层）：全局事件流（「这一段没了」= 这一段的
 * 流最后一片 `_session { session: null }`，落在快照上）、`onChange(immediate)`（见第 2 条）、
 * `live` 那一层（`session.open` 的整行已经平铺在镜像上）。
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import {
  Box,
  Text,
  measureElement,
  useApp,
  useCursor,
  useInput,
  useWindowSize,
  type DOMElement,
} from "ink";
import { AgentNS } from "@ai-zen/agents-core";
import { keyDebug } from "../key-debug.js";
import { theme } from "../theme.js";
import {
  AnimationClock,
  StatusBar,
  spinnerGlyph,
  BottomMenu,
  PastedImagesBar,
  InboxArea,
  type MenuItem,
  type StatusBarProps,
  type StatusBlock,
} from "../components.js";
import { graphemes, layoutInput, usableFrameRows, wrapText } from "../text.js";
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
import type { ChatSession, FileEntry } from "../../session.js";
import type { SessionSink, SessionHub } from "../../sessions-registry.js";
import {
  markSubAgentEndingSpoken,
  subAgentEndingOf,
  subAgentStatusOf,
} from "../../subagent-status.js";
import { rememberWorkspace, workspaceHost } from "../../workspace.js";
import type { HostHandles, SessionMirrorSnapshot } from "../../server-client/index.js";
import {
  CommandHint,
  commandBlocksInput,
  matchCommandHints,
  parseCommandInput,
} from "../../commands/registry.js";
import { moveAfterGone, runCommand } from "../../commands/index.js";
import type { ChatCommandHost, CommandExitValue } from "../../commands/handlers.js";
import type { CommandApi, WizardEntryStep } from "../../commands/types.js";
import { ConfigWizard } from "../config-wizard/index.js";
import {
  MAX_CLIPBOARD_TEXT_BYTES,
  readClipboardImage,
  readClipboardText,
  type ClipboardImage,
} from "../../clipboard.js";
import { normalizePastedText, PasteAssembler } from "../paste.js";
import { extractMention, mentionInsertText, rankPaths } from "../mention.js";
import { userDrafts } from "../chat-history.js";
import { chatInputWidth, inputWindow } from "./input.js";
import { TRANSCRIPT_GAP_LINES, computeChatLayout, pickerCapacity } from "./layout.js";
import { FrameBuffer } from "./frame-buffer.js";
import { LineView } from "./render.js";
import { messageToLines, transcriptLines } from "./messages-view.js";
import { welcomeLines } from "./welcome.js";
import { DetailOverlay, FormOverlay, PickerOverlay, detailWindow } from "./overlays.js";
import { CursorInputRow, type CursorPosition } from "./input-row.js";
import { NoticeChannel, noticeBarContent, type Notice } from "./notice.js";
import { NoticeBar } from "./notice-bar.js";
import { AgentTabs, type AgentTab } from "./agent-tabs.js";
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
  /** 这一条连接：地址那一格用来判「连的是不是本机」，`api` 给配置向导读快照 */
  connection: HostHandles;
  /**
   * 命令层那张调用口。
   *
   * 比 `connection.api` 多一颗模块表（`upgrades`：`host.upgrade` 从核心表搬进了模块表）——
   * 那一张是按同一条连接派生的，入口建一次传进来，不在这里再建第二次。
   */
  commandApi: CommandApi;
  sessions: SessionHub;
  /** 本机那些话往哪儿写（`/lang` 写偏好失败那一句、记不住记忆文件那一句）；它不上屏 */
  logger: (line: string) => void;
  readClipboardImage: typeof readClipboardImage;
  readClipboardText: typeof readClipboardText;
  openPath: (file: string) => Promise<OpenFileResult>;
  writeTempImage: (base64: string, mime: string) => Promise<string>;
}

export type ChatDepsInput = Pick<ChatDeps, "connection" | "commandApi" | "sessions" | "logger"> &
  Partial<Omit<ChatDeps, "connection" | "commandApi" | "sessions" | "logger">>;

/**
 * 这一屏退出去时交回来的那一份：命令层那几格（`CommandExitValue`）之外，配置向导在「配置改了、这一屏
 * 要重挂」那一趟还带回一份消息（`/back` 之后转录要接着画的那一份）。
 */
export interface ChatExitValue extends CommandExitValue {
  readonly messages?: readonly AgentNS.Message[];
}

export interface ChatScreenProps {
  agentId?: string;
  deps: ChatDepsInput;
  workspaceId?: string;
  messages?: readonly AgentNS.Message[];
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

/**
 * 这一片要不要当场画（而不是排进 60ms 那一批）。
 *
 * 判据是「屏幕上的东西**跨了一步**」：来了新消息（或者少了一条）、忙闲翻了、交接开了或收了、
 * 排队区与表单条数变了、整行没了。跨步那一下人正等着看它，压 60ms 会让「按下回车」看着像没反应；
 * 而流里那些字是一片片来的，一片一画就是整屏重画（窄终端上会闪）。
 *
 * 为什么不快进到「每一片都给 an immediate」：那正是旧版 `onChange(immediate)` 的用法，而那一格挪到
 * 这一层之后它就成了一个可以在两处各写一遍的判断 —— 写反了的症状只是「有点卡」或者「有点闪」，
 * 谁都不会去查。
 */
function stepOf(previous: SessionMirrorSnapshot | null, next: SessionMirrorSnapshot): boolean {
  if (previous === null) return true;
  if (previous.session === null || next.session === null) return true;
  if (previous.session.id !== next.session.id) return true;
  if (previous.messages.length !== next.messages.length) return true;
  if (previous.status?.state !== next.status?.state) return true;
  if (previous.handingOff !== next.handingOff) return true;
  if (previous.alive !== next.alive) return true;
  if (previous.inputPaused !== next.inputPaused) return true;
  if (previous.outputPaused !== next.outputPaused) return true;
  if (previous.inbox.length !== next.inbox.length) return true;
  if (previous.forms.length !== next.forms.length) return true;
  return previous.notices.length !== next.notices.length;
}

/** 宿主那一条通知的档位换成本地栏位认的那两档（`NoticeTone`） */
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
    ...props.deps,
  };
  /**
   * 这一台宿主装了哪几颗模块（`host.initialize` 那份快照）：斜杠菜单与 `/help` 按它筛入口。
   *
   * 它**不是**可空的那一格，也分不出「还没有快照」那种情形：`HostHandles` 是连上之后才建出来的
   * （`openHost` 那一趟里握手已经做完），而这一屏只在 `settleConnection` 通了之后才挂得起来。
   * 所以这里拿到的恒是一份清单 —— 传 `undefined`（= 全露）那一档在这一屏里不会出现，而拿空数组
   * 顶替更不行：空数组说的是「这一台一颗模块都没装」，那会把整个菜单清空。
   */
  const commandModules: readonly string[] = deps.connection.modules;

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

  const sessionRef = useRef<ChatSession | null>(null);
  const session = sessionRef.current;
  /**
   * 这一段属于哪个项目，**记在行没了之前**。
   *
   * 那一片 `_session { session: null }` 到了之后 `session.workspaceId` 就是 `null`（整行没了），而收尾
   * 那一趟（`moveAfterGone`）要问的正是「这个项目里还有哪几段」—— 现读那一格只会得到「哪儿都没有」，
   * 于是屏幕会一路退回手持连接那一档，而同一个项目里明明还有别的段。
   */
  const workspaceIdRef = useRef<string | null>(props.workspaceId ?? null);
  if (session?.workspaceId != null) workspaceIdRef.current = session.workspaceId;
  // 忙闲那一格是镜像折出来的三档（`working` / `pending` / `idle`）；`null` 是「没有活物」或者
  // 「这条路上看不到这一段了」—— 它不是第三种运行态，所以这里不许有 `else` 把它画成「闲」
  const state = session?.state ?? null;
  // 交接从哪一刻开始：这一格是**会话那一面自己记的**（宿主只报「在不在交接」那个布尔）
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

  /**
   * 状态栏那五块要的那两样配置：`AppConfig`（模型名、收不收图、可选思考档）与这一段跑的那条助手
   * 定义。两样都不在镜像上，所以由这一屏持有 —— 写完配置（配置向导）自己重读一次。
   */
  const [appConfig, setAppConfig] = useState<AppConfig | null>(null);
  const [agentDefinition, setAgentDefinition] = useState<AgentDefinition | undefined>(undefined);

  const readConfig = async (agentId: string | null): Promise<AppConfig> => {
    const parsed = await readSettingsConfig(deps.connection.api);
    setAppConfig(parsed);
    if (agentId !== null) {
      try {
        const read = await deps.connection.api["config.agents.get"].query({ agentId });
        setAgentDefinition(toDefinition(read.definition));
      } catch {
        // 那一条定义读不到（会话挂的助手已经删了、或者这一趟宿主没认）：`sessionStatusOf` 那一处
        // 已经写了「定义没给」怎么办（模型来源算这一段、可选思考档退到全局默认那一台）。那一句
        // 失败在宿主那边另有一句，这里不替它报，也不拿一个猜出来的定义顶上
        setAgentDefinition(undefined);
      }
    }
    return parsed;
  };

  /** 速率那一格：一段一个采样器，喂它一眼就是这一帧（同一帧喂两次第二眼没有新字） */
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
  } = useWizardHost({
    api: deps.connection.api,
    // 这一台装了哪几颗模块（`host.initialize` 的快照）：没装 mcp 那一颗就不去问 `config.mcp.list`
    modules: deps.connection.modules,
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
      // 两件都要重读：这一段的活物（`workspace.reload` 把新配置推给它）与状态栏那两样配置
      //（模型名、可选思考档在配置那一侧）。少读后一件，状态栏会一直显示上一个模型的名字
      void sessionRef.current
        ?.reload()
        .then(() => readConfig(sessionRef.current?.agentId ?? null))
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

    /**
     * 这一段没了（`_session { session: null }`，`session.delete` 那一片到过了）：说一句，换到同项目里
     * 最近的那一段，没有就回手持连接那一档。
     *
     * 不是「本进程删的还是别处删的」两件事了：今天一段会话一条流，而「被删掉了」就是那一条流最后一片
     * 上的 `session: null`（旧版那条全局流上的 `session.removed` 与 `expectOwnRemoval` 都作废）。
     */
    const closeAfterRemoved = async (sessionId: string, workspaceId: string | null) => {
      try {
        await moveAfterGone(
          {
            api: deps.commandApi,
            notice: (text, tone) => noticeChannel.push(text, tone),
            exit: (value?: CommandExitValue) => exit(value),
          },
          {
            gone: [sessionId],
            scope: workspaceId === null ? "anywhere" : { workspaceId },
            notice: t("chat.sessionRemoved"),
            emptyHint: t("cmd.delete.noOtherSession"),
            whenEmpty: "connect",
          },
        );
      } catch {
        exit({ backToConnect: t("chat.sessionRemoved") });
      }
    };

    /** 上一片看的是什么（判「跨了一步」用）；第一片之前是 `null` */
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
      void closeAfterRemoved(current.sessionId, workspaceIdRef.current);
    };

    deps.sessions
      .enter(
        {
          ...(props.agentId === undefined ? {} : { agentId: props.agentId }),
          ...(props.sessionId === undefined ? {} : { sessionId: props.sessionId }),
          ...(props.resume === undefined ? {} : { resume: props.resume }),
          ...(props.workspaceId === undefined ? {} : { workspaceId: props.workspaceId }),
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
      deps.sessions.detach(sink);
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

  // 那两样配置：挂上来读一次，会话那一条定义认出来了（`agentId` 有了）再读一次那一条
  const resolvedAgentId = props.agentId ?? session?.agentId ?? null;
  useEffect(() => {
    if (props.bootError !== undefined) return;
    void readConfig(resolvedAgentId).catch((error: unknown) => {
      noticeChannel.push(t("chat.configReadFailed", { error: failureText(error) }), "error");
    });
  }, [resolvedAgentId, props.bootError]);

  useEffect(() => {
    bumpRate((n) => n + 1);
    if (state !== "working") return;
    const timer = setInterval(() => bumpRate((n) => n + 1), 250);
    return () => clearInterval(timer);
  }, [state]);

  /**
   * 叫停没送到宿主：把那句原话上屏（`session.cancel` 那一条的失败是 `ClientError`，它自己带着成品句子）。
   * 不吞：吞掉的症状是「按了 Esc，这一轮还在跑，界面上什么都没说」。
   */
  const reportAbortFailed = (error: unknown) => {
    noticeChannel.push(failureText(error), "error");
  };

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
  const [fileIndex, setFileIndex] = useState<readonly FileEntry[] | null>(null);
  const [mentionOff, setMentionOff] = useState(false);
  useEffect(() => {
    setMentionOff(false);
  }, [input, cursor]);

  const slash = input.startsWith("/") && !input.includes("\n") && !input.includes(" ");
  // 菜单按「这一台装了哪几颗模块」筛（`Handles.modules` 那份快照）—— 与 `/help` 是同一份清单：
  // 只补一处就会变成「菜单里没有、`/help` 里写着」（或者反过来）。那几颗的装法是运行期的事实，
  // 所以筛在这里、读快照也在这里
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
        // 目录那一档宿主今天不报（`FileEntry.kind` 恒为 `"file"`）：所以这里不再按目录拼尾斜杠。
        // `mentionInsertText` 那一处仍然认目录 —— 宿主补上那一档时这一行跟着改回来
        label: entry.path,
      }));

  useEffect(() => {
    if (mention == null) return;
    const current = sessionRef.current;
    // 还没有项目（这一段没挂到任何项目上）：`@` 补全问不出候选。这一格**要说清原因**，不能空着 ——
    // 空着与「这个项目里没有文件」在屏幕上长得一样，而两件事的下一步不同（一个先去进项目，一个去建文件）。
    // 这一句是 PRD `08-client.md` 的 G19，旧版由会话那一面推（今天会话那一面只在「整行没了」时抛，
    // 所以那句话搬到这一层来说）
    if (current === null || current.workspaceId == null) {
      setFileIndex([]);
      noticeChannel.push(t("notice.mentionNoWorkspace"));
      return;
    }
    let alive = true;
    void (async () => {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const listed = await current.listWorkspaceFiles().catch(() => null);
        if (!alive) return;
        if (listed === null) {
          // 读不到清单（宿主拒了、或者这一段没了）：空清单，`@` 那一栏不弹 —— 但也不假装还在扫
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
    void clearSessionNotices({ api: deps.connection.api }, sessionId).catch(() => {});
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
        await runCommand(name, trimmed, commandHost(sessionRef.current!));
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
    const current = sessionRef.current!;
    // 闸关着时「这一句就是继续」，但**投递在前、开闸在后**：先压进队列再放行，开闸那一刻
    // 宿主一次取干，这一句与先前压着的那几条进同一批。
    // 反过来（先开闸再投递）的话，开闸那一拍宿主只取走当时队里已有的那几条，这一句落在下一批 ——
    // 用户按了发送，先跑起来的却是旧的那一条，新的一句要等它整轮答完，界面上就是「只发出去一条、
    // 队列里还堵着一条」。
    const paused = current.outputPaused === true;
    try {
      await current.send(trimmed, { images, assetIds: [...restored] });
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
      // 投递失败不再变成一条通知由会话那一面自己造（旧版那样做，调用方以为发出去了）：原话上屏
      noticeChannel.push(failureText(error), "error");
    } finally {
      if (ownsWorking) setPendingUser(null);
    }
  };
  const doExit = () => {
    exit("done");
  };

  // 「上次进的是哪个项目」记在哪一格、以及能不能拿本进程的目录去登记项目：都在这一份上
  const hostKey = workspaceHost(deps.connection);

  /** 命令层要的那一张宿主（一行一列都是这一屏此刻的事实） */
  const commandHost = (current: ChatSession): ChatCommandHost => ({
    session: current,
    api: deps.commandApi,
    ...(commandModules === undefined ? {} : { modules: commandModules }),
    logger: deps.logger,
    notice: (text, tone) => noticeChannel.push(text, tone),
    clearTranscript,
    exit: (value?: CommandExitValue) => exit(value),
    suspendTerminal,
    openWizard: async (step: WizardEntryStep) => {
      await openWizard(step);
    },
    openKeyEditor,
    ensureKey: async (endpointId: string) => {
      const closed = await openWizard({ kind: "edit", field: "apiKey", endpointId });
      if (!closed?.dirty) return false;
      // 只要端点那一份清单（这一处从前绕开了 `readConfig`，直接问 `config.get`）：问 `models.endpoints.list`
      const { endpoints } = await deps.connection.api["models.endpoints.list"].query();
      return endpointHasKey(parseConfigDocument({ endpoints }), endpointId);
    },
    doExit,
    pick: (title, items) => pushPicker(title, items),
    askForm: (title, schema) => pushForm({ message: title, requestedSchema: schema }),
    newSession: () => deps.sessions.newSegment(),
    liveSessions: deps.sessions.list().map((live) => ({
      sessionId: live.sessionId,
      // 名字那一格今天可以是 `null`（这一行还没起名）：命令层要的是一行字，交 id 而不是编一个名字
      name: live.name ?? live.sessionId,
      state: live.state,
      alive: live.alive,
      phaseText: live.phaseText,
      inboxPending: live.inboxPending,
    })),
    dropSession: (sessionId) => deps.sessions.drop(sessionId),
    setInputText,
    refreshLocale: () => bumpLocale((n) => n + 1),
    showDetail: (title, lines) => pushDetail(title, lines),
    // 本机那一台（含回环地址上那一条）才拿本进程的目录去登记项目：判据在 `workspaceHost` 一处
    localHost: hostKey.local,
    hostMode: deps.connection.mode,
    ...(deps.connection.launcher === undefined ? {} : { hostLauncher: deps.connection.launcher }),
    enterWorkspace: async (workspaceId) => {
      deps.sessions.selectWorkspace(workspaceId);
      await rememberWorkspace(hostKey, workspaceId, deps.logger);
    },
  });

  const subAgentViews = session?.subAgents ?? [];
  const subAgentStates = subAgentViews.map((item) => ({
    fact: item,
    status: subAgentStatusOf(item, session?.subAgentMessages(item.toolCallId) ?? []),
  }));
  /** 那一栏叫给用户听的名字：宿主给的名字认不出来（`null`）就用它自己的 id，不编一个 */
  const subAgentName = (item: { toolCallId: string; name: string | null }): string =>
    item.name ?? item.toolCallId;
  const subAgentStateSignature = subAgentStates
    .map(({ fact, status }) => `${fact.toolCallId}:${status}`)
    .join(",");
  useEffect(() => {
    for (const { fact } of subAgentStates) {
      const ending = subAgentEndingOf(fact, session?.subAgentMessages(fact.toolCallId) ?? []);
      if (!ending) continue;
      if (!markSubAgentEndingSpoken(ending.key)) continue;
      const name = subAgentName(fact);
      if (ending.ending === "error") {
        noticeChannel.push(
          ending.reason === undefined
            ? t("notice.subAgentFailed", { name })
            : t("notice.subAgentFailedWhy", { name, error: ending.reason }),
          "error",
        );
      } else if (ending.ending === "abort") {
        noticeChannel.push(t("notice.subAgentAborted", { name }));
      } else {
        noticeChannel.push(t("notice.subAgentDone", { name }));
      }
    }
  }, [subAgentStateSignature]);
  useEffect(() => {
    if (state !== "working" && activeAgentId !== "main") setActiveAgentId("main");
  }, [state, activeAgentId]);

  const switchAgentView = (dir: -1 | 1) => {
    if (state !== "working") return;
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
    void clearSessionNotices({ api: deps.connection.api }, sessionId).catch((error: unknown) => {
      noticeChannel.push(t("notice.deleteAllFailed", { error: failureText(error) }), "error");
    });
  };
  const clearNoticesKeys = { clear: clearNotices };

  const clearAllNotices = async () => {
    let all: readonly NoticeView[];
    try {
      all = (await deps.connection.api["notice.list"].query({})).notices;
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
      // 不带 `sessionId` 就是清整个库（含全局的与其他会话的）：那一句确认在上面问过
      await deps.connection.api["notice.clear"].mutate({});
    } catch (error) {
      noticeChannel.push(t("notice.deleteAllAllFailed", { error: failureText(error) }), "error");
      return;
    }
    noticeChannel.clear();
    noticeChannel.push(t("notice.deleteAllAllDone", { n: all.length }));
  };
  const clearAllNoticesKeys = { ask: () => void clearAllNotices() };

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
      payload = await deps.connection.api["asset.get"].query({ assetId: image.assetId });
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

  /**
   * 宿主停在这一段名下的通知上屏。
   *
   * 它们进了镜像之后就一直在那几行里（`notice.clear` 不上流、`_notice` 是「这一条」那一格的事），所以
   * 这一屏按 id 认一次：同一条只说一次；清栏位是本地这一栏的事（清完宿主那一边也清，下一次留下的就是
   * 新的那几条）。
   */
  const shownNoticeIds = useRef(new Set<string>());
  const hostNotices = session?.notices;
  useEffect(() => {
    for (const row of hostNotices ?? []) {
      if (shownNoticeIds.current.has(row.id)) continue;
      shownNoticeIds.current.add(row.id);
      noticeChannel.push(row.message, toneOfNotice(row.level));
    }
  }, [hostNotices]);

  /**
   * 挂着等人填的表（镜像 `forms` 那一栏）：面板那一刻该画哪几张就是它。
   *
   * 旧版走的是登记表递进来的 `onForm` 回调；今天表在镜像里（`form.list` + `_form` 那一片整份换），
   * 答走 `answerForm(formId, answer)`（`form.answer`）。一张一条：同一张不弹第二次（按 id 认），
   * 答完就没了 —— 下一张轮到它。
   */
  const presentedForms = useRef(new Set<string>());
  const forms = session?.forms ?? [];
  const formSignature = forms.map((form) => form.id).join(",");
  useEffect(() => {
    const next = forms.find((form) => !presentedForms.current.has(form.id));
    if (next === undefined) return;
    presentedForms.current.add(next.id);
    const current = sessionRef.current;
    if (current === null) return;
    void (async () => {
      const answer = await pushForm({
        message: next.message,
        requestedSchema: next.requestedSchema,
        ...(next.buttons === undefined ? {} : { buttons: next.buttons }),
      });
      try {
        await current.answerForm(next.id, answer);
      } catch (error) {
        // 作答没送到宿主：宿主给的那一句原样上屏（那一张表还在镜像里，用户能再答一次）
        noticeChannel.push(failureText(error), "error");
        presentedForms.current.delete(next.id);
      }
    })();
  }, [formSignature]);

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
          void sessionRef.current?.abort().catch(reportAbortFailed);
          noticeChannel.push(t("notice.handoffAborted"));
          return;
        }
        if (mention && menuWant > 0) {
          setMentionOff(true);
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

  /**
   * 底下那几块占几行、转录区剩几行 —— **量出来的**，不是按内容预演出来的。
   *
   * 三格各是什么：`transcript` = 转录区（`flexGrow` 的那个盒子）此刻的高，它同时就是一屏能放几行；
   * `bottom` = 底部那一整列（通知栏 + 排队区 + 输入块 + 键位提示…）自然排下来占的高；`foot` = 其中
   * 「输入块 + 键位提示」那一截 —— 候选浮层的下沿就贴在它的上沿（输入块的上沿）。
   * 菜单能吃几行 = 整帧行数 − 底部那一整列：从输入块上沿往上，最远到转录区的顶。
   *
   * 为什么不按内容算：输入折几行、通知折几行、状态栏折几行都得跟 ink 各算一遍，两边一分叉就出事。
   * 这里只量 ink 排完的结果。
   */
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

  if (wizardStep && wizardConfig && wizardAgents && wizardServers) {
    return (
      <ConfigWizard
        // `modules` 是宿主那一份握手快照（`host.initialize` 的 `modules`）：菜单里露不露 MCP 那一项
        // 看的就是它（`HostHandles.modules`）
        host={{ api: deps.connection.api, modules: deps.connection.modules }}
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
          {t("按 k 打开配置中心（设置 API Key 与端点地址）· Enter 或 Esc 退出")}
        </Text>
      </Box>
    );
  }

  const cols = columns ?? 80;
  const frameRows = usableFrameRows(rows ?? 24);
  const pickerRows = pickerCapacity(rows ?? 24);
  const formRowsMax = pickerRows;
  const detailLines = detailState ? detailWindow(detailState.lines, cols) : [];
  /** 浮层是否开着。它不再吃排版的账（面板浮在整屏上），只决定两件事：快捷键菜单让位、光标藏起来 */
  const overlayOpen = pickerState !== null || formState !== null || detailState !== null;

  const messages = session?.messages ?? [];
  const subAgents = session?.subAgents ?? [];
  const generating = state === "working";
  const working = generating || blockingCommand !== null;
  const subAgentsSettled = !generating;
  const phaseFacts: PhaseFacts = {
    status: state,
    messages,
    openedMessageId: session?.openedMessageId ?? null,
    handingOff,
  };
  const activeSub = subAgentsSettled
    ? null
    : (subAgents.find((item) => item.toolCallId === activeAgentId) ?? null);

  const userCount = messages.filter((m) => m.role === AgentNS.Role.User).length;
  const showPending = !activeSub && pendingUser != null && userCount <= pendingUser.base;

  const subTranscript: readonly AgentNS.Message[] = activeSub
    ? (session?.subAgentMessages(activeSub.toolCallId) ?? [])
    : [];
  const transcriptStart = transcriptFrom > messages.length ? 0 : transcriptFrom;
  const transcript = transcriptLines(
    [...(activeSub ? subTranscript : messages.slice(transcriptStart))],
    cols,
    // 正在写的那一条的字在镜像的增量那一格上，不在消息对象上（`messages-view.ts` 文件头写着
    // 为什么那一条读增量、定稿之后读整条）。子代理那一栏不读：那几栏的消息是整条整条来的，
    // 这条流上没有它们的片。
    activeSub || session === null ? undefined : (id: string) => session.streamOf(id),
  );
  // 欢迎块（logo + 标语 + 版本）什么时候摆出来：**转录区一行都画不出来**的时候 —— 不是
  // 「`messages` 是空的」那一格。真实会话开局那两条 `system`（助手定义那句提示词 + 一条
  // `hidden` 的用户级记忆，见 `session.test.ts`）就摆在 `messages` 里，它们渲染成 0 行；
  // 按条数判的话空会话永远落不到欢迎块上，屏幕上是一片空白。`/clear` 之后（`transcriptFrom`
  // 推到末尾）与整段都是 `hidden` 的会话是同一个空法，这一条判据一并覆盖。
  const showWelcome = !activeSub && !showPending && transcript.length === 0;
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
                  // 这一句还没投出去，素材也还没上传：`assetId` 空着就是「还没有 id」——
                  // 占位行因此报「尺寸：未知」，而不是拿一张假的 id 去编一句话。
                  // `image_url` 那一支已经删了（那是出网那一刻的形状，历史与线上都不带它）
                  ...images.map(() => ({ type: "image" as const, assetId: "" })),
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
            label: subAgentName(fact),
            status,
          })),
        ]
      : [];
  const activeTabId = activeSub ? activeSub.toolCallId : "main";

  // 状态栏那五块：每帧现算一次（`sessionStatusOf` 是纯函数，无缓存）。会话那一面**原样**交进去 ——
  // 那四样里带的「这一段读过什么」全从镜像派生，这里不另存一份，也不自己配一份配置。
  //
  // 两样还不知道时不算：配置还没读回来（`appConfig` 是 `null`），或者这一段还没开出来。那时 `blocks`
  // 是空的（状态栏只剩那一条快捷键提示），不是「五块都空」—— 空块会被读成「这一段什么都没有」。
  const status =
    appConfig === null || session === null
      ? null
      : sessionStatusOf({
          session,
          config: appConfig,
          definition: agentDefinition,
          rate: samplerRef.current!.sample(session),
        });

  const statusProps: StatusBarProps = {
    blocks: status?.blocks ?? [],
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
  // 阶段那一格：此刻在干什么（`思考中…`、`调用工具 read_file…`）。它从前是输入块上面单独一行
  // （`PhaseLine`），现在并进状态栏、排在速率后面 —— 手上的活与跑得多快本来就是同一件事的两面，
  // 分两处写要占两行。转圈那个字符由动画钟取一格，当数据交下去（状态栏那几段是数据，不是组件）。
  const phaseText = working || handingOff ? workingSpinnerLabel(phaseFacts, blockingCommand) : null;
  const phaseBlock: StatusBlock | null =
    phaseText === null
      ? null
      : { id: "phase", facts: { spinner: spinnerGlyph(tick), label: phaseText } };
  // 状态栏拆两处放：模型/用量/阶段那几块进输入块（opencode 的元信息就在块里），键位提示单独一行在块下面
  const metaBlocks: StatusBlock[] = [
    ...statusProps.blocks.filter((block) => block.id !== "keys"),
    ...(phaseBlock === null ? [] : [phaseBlock]),
  ];
  // 元信息那一行坐在块里（块内宽：整屏宽减两侧 2 列留白、1 列竖线、两侧 2 列内边距）
  const metaColumns = Math.max(12, cols - 6);
  // 键位提示在块下面、终端底色上：宽度是整屏减两侧留白，再减它自己那一列内边距
  const hintLines =
    statusProps.hint === undefined ? [] : wrapText(statusProps.hint, Math.max(8, cols - 6));
  // 键位提示前面垫一个空行（把上面那块底块与这一行分开）
  const hintPadLines = hintLines.length > 0 ? 1 : 0;

  const attachmentCount = pastedImages.length + restoredAssetIds.length;

  const inboxItems = session?.inbox ?? [];

  // 转录区能放几行是**量出来的**（`chrome.transcript`）：首帧还没量到就当 0 行，量完自动重排一次
  const layout = computeChatLayout({ transcript, viewTop, visibleRows: chrome.transcript });
  layoutRef.current = layout;
  // 候选浮层能吃几行：底部那一列上面还剩几行（整帧 − 底部实测）。它浮在正文上，不占排版的行
  const menuCapacity = Math.max(1, frameRows - chrome.bottom);
  const isPlaceholder = input.length === 0;
  const inputLayout = layoutInput(
    isPlaceholder ? t("input.placeholder") : input,
    isPlaceholder ? 0 : cursor,
    chatInputWidth(cols),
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
    // 光标那一格的位置是 `CursorInputRow` **量**出来的（`measureElement`）：从前这里还按「转录几行 + 各块
    // 几行 + 输入块内偏移」预演一遍当兜底，那是第二套账（与实画分叉就偏）。量到之前就不摆硬件光标。
    const measured = imePosition && imePosition.key === cursorKey ? imePosition.position : null;
    setCursorPosition(measured ?? undefined);
  } else {
    setCursorPosition(undefined);
  }

  animatingRef.current = state === "working" || agentTabs.some((tab) => tab.status === "working");

  /**
   * 输入框那个箭头的颜色随状态走：闲时品牌青、生成中蓝、收信那一闸拉上时黄。
   *
   * 它取代了旧版分隔线上那一条「现在是什么态」的隐式信号：没有线了，就只能靠颜色说。
   */
  const promptTone = working
    ? theme.running
    : session?.outputPaused === true
      ? theme.warn
      : theme.brand[0];

  // 浮层是一个**浮在整屏上**的方块：底下的界面照画，它压在最上面居中。旧版是把底部那一块换成它
  // （占掉 `pickerLines` 行，整屏对话被顶上去）—— 那不像弹窗，像换了一屏。
  const overlay = pickerState ? (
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
      {/*
       * 高度给死（不是按内容算）：浮层是绝对定位的，它要一个确定的坐标系 —— root 的高度若由内容顶出来，
       * 内容一短，居中那一块就被底面裁掉一部分。`frameRows` 就是排版层给这一屏算好的行数。
       */}
      <Box flexDirection="column" width={cols} height={frameRows} overflowY="hidden">
        {/* 整屏左右各留 2 列：opencode 的会话面就是 paddingLeft/Right=2，内容不贴终端边 */}
        <Box flexDirection="column" width={cols} paddingX={2} height={frameRows}>
          {/*
           * 转录区：`flexGrow` 吃掉底部那几块（按自然高度排）排完之后剩下的行 —— 剩余高度是 flex 排出来
           * 的，不再按内容预演（从前那一串「输入折几行 + 通知折几行 + …」跟 ink 折行算两遍，一分叉就多
           * 几行空行）。放不下的由 `overflowY="hidden"` 裁掉；欢迎块居中时这里居中。
           */}
          <Box
            ref={transcriptBoxRef}
            flexDirection="column"
            flexGrow={1}
            flexShrink={1}
            // yoga 的 flex 子项默认 `min-height: auto`（不许缩到内容高以下）—— 不给 0 的话这一块
            // 缩不下去，底部那几块会被顶出屏幕。`minHeight={0}` 才真的"剩几行占几行"
            minHeight={0}
            overflowY="hidden"
            justifyContent={showWelcome ? "center" : undefined}
          >
            {layout.lines.map((line) => (
              <LineView key={line.key} line={line} dim={overlayOpen} />
            ))}
          </Box>

          {/* 滚动区与底部那几块之间空一行 */}
          {TRANSCRIPT_GAP_LINES > 0 ? <Box height={TRANSCRIPT_GAP_LINES} /> : null}

          {/*
           * 编排照 opencode 来：**没有通栏的底色带，也没有分隔线**。底部这几块全站在终端底色上；只有
           * 输入块自己有一层底（比终端底色只亮一档）+ 左边一条 1 列的竖线（颜色说的是此刻什么状态），
           * 底边用 `▀` 半块收口 —— 块的下沿不是一刀切平的。
           *
           * 浮层开着时底下这整片压暗：ink 没有 alpha，压暗是 opencode 那个半透明 scrim 的等价物。
           */}
          <Box ref={bottomBoxRef} flexDirection="column" flexShrink={0}>
            {agentTabs.length > 0 ? (
              <AgentTabs tabs={agentTabs} activeId={activeTabId} dim={overlayOpen} />
            ) : null}
            <NoticeBar
              lines={noticeBar.lines}
              hint={noticeBar.hint}
              columns={cols}
              dim={overlayOpen}
            />

            {attachmentCount > 0 ? (
              <PastedImagesBar count={attachmentCount} dim={overlayOpen} />
            ) : null}

            <InboxArea items={inboxItems} columns={cols} dim={overlayOpen} />

            {/*
             * 输入块（照 opencode 的 Prompt）：左边一条实心色块当竖线（颜色说的是此刻什么状态），右边是
             * 比终端底色只亮一档的底块，块内左右各 2 列、上下各 1 行内边距；模型/用量那几格就在块里
             * （opencode 的 PromptFooter 也在块里）。块下面不画收边字符 —— 底色块的边自己就是边。
             *
             * 输入块与键位提示包成一截（`footBoxRef`）：那两样实测加起来有多高，候选浮层的下沿就量到
             * 哪儿（`bottom={chrome.foot}` = 输入块的上沿）。
             */}
            <Box ref={footBoxRef} flexDirection="column">
              <Box flexDirection="row" width={cols - 4}>
                <Box width={1} flexShrink={0} backgroundColor={promptTone} />
                <Box
                  flexDirection="column"
                  width={cols - 5}
                  paddingLeft={2}
                  paddingRight={2}
                  paddingTop={1}
                  paddingBottom={1}
                  backgroundColor={theme.surface}
                >
                  {shownLines.map((line, i) => {
                    if (isPlaceholder) {
                      return (
                        <Text key={i} wrap="truncate" dimColor={overlayOpen}>
                          <Text color={theme.dim} dimColor={overlayOpen}>
                            {line}
                          </Text>
                        </Text>
                      );
                    }
                    if (i === cursorRowIndex) {
                      return (
                        <CursorInputRow
                          key={i}
                          tone={promptTone}
                          dim={overlayOpen}
                          before={cursorBefore}
                          at={cursorAt}
                          after={cursorAfter}
                          onMeasure={onCursorMeasure}
                        />
                      );
                    }
                    return (
                      <Text key={i} color={theme.assistant} wrap="truncate" dimColor={overlayOpen}>
                        {line}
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

              {/* 键位提示在块下面、终端底色上（opencode 最下面那行  esc interrupt …  ctrl+p commands），
                  与上面那块之间空一行 —— 上面是「块」，这一行是「块外面的话」，不留一行分不开 */}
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

        {/*
         * 候选浮层（`/` 的命令提示与 `@` 的文件提示）：绝对定位在输入块的上沿（`bottom={chrome.foot}`
         * 量的是「输入块 + 键位提示」那一截的实测高），往上生长。
         *
         * 为什么不摆在底部那一列里：那一列的每一行都从转录区的口袋里掏 —— 候选一弹出来，正文就被顶走
         * 几行。浮在正文上、不进排版账，写的时候看的是同一条消息、同一条命令。
         * 它与选择器 / 表单 / 详情那层浮层互斥（那几层开着时候选让位），所以写在它们前面。
         */}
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

        {/* 浮层写在最后：ink 按渲染次序往格子坐标上盖字，后写的压住先写的 */}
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
