import { useEffect, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { AgentNS } from "@ai-zen/agents-core";
import type { CommandHint } from "../../../commands/registry.js";
import {
  commandBlocksInput,
  matchCommandHints,
  parseCommandInput,
} from "../../../commands/registry.js";
import { runCommand } from "../../../commands/index.js";
import type { ChatCommandHost, CommandExitValue } from "../../../commands/handlers.js";
import type { WizardEntryStep } from "../../../commands/types.js";
import { endpointHasKey } from "../../../config-editor.js";
import { parseConfigDocument } from "../../../config.js";
import type { ChatSession, FileEntry, SessionState } from "../../../session.js";
import { t } from "../../../i18n/index.js";
import { failureText } from "../../../failure.js";
import { MAX_CLIPBOARD_TEXT_BYTES, type ClipboardImage } from "../../../clipboard.js";
import { normalizePastedText } from "../../paste.js";
import { extractMention, mentionInsertText, rankPaths } from "../../mention.js";
import type { MenuItem } from "../../components.js";
import type { NoticeChannel } from "../notice.js";
import type { MessageViewMode } from "../messages-view.js";
import { MENTION_POLL_ATTEMPTS, MENTION_POLL_INTERVAL_MS } from "./support.js";
import type {
  AppControls,
  ChatDeps,
  ChatOverlays,
  PendingAssistant,
  PendingUser,
  WizardHostState,
} from "./types.js";

export function createPasteClipboard(options: {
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

export function useChatMention(options: {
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

export function useChatSubmit(options: {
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

export function createCommandHost(options: {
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
