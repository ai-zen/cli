import { AgentNS, addUsage, sumUsage } from "@ai-zen/agents-core";
import type { LogSink } from "@ai-zen/agents-logger";
import { acceptsImages, declarationOf, type AppConfig } from "@ai-zen/agents-sdk";
import { promises as fs } from "node:fs";
import { dirname, join } from "node:path";
import {
  DEFAULT_RECONNECT_POLICY,
  reconnectUntilConnected,
  uploadAssets,
  sessionIdOf,
  type AssetSource,
  type Unsubscribe,
} from "./server-client/index.js";
import type { ClipboardImage } from "./clipboard.js";
import { statusBlocksOf, type StatusBlock } from "./status-blocks.js";
import { cliEnv } from "./env.js";
import { t } from "./i18n/index.js";
import { readMemoryFile } from "./local-memory.js";
import { flushPendingNotices } from "./pending-notices.js";
import { noticeText, noticeTone } from "./session-notice.js";
import { TokenRateMeter, type RateSample } from "./session-rate.js";
import { buildMessageInput, contentOfInput } from "./user-content.js";
import type {
  ChatSessionLike,
  ChatSessionNotifier,
  ChatSessionOptions,
  FileEntry,
  FolderFact,
  HandoffOptions,
  HostConnection,
  HostEvent,
  InboxItem,
  MessageInput,
  ModelState,
  NoticeView,
  FormAnswerView,
  FormRequestView,
  ScopeReloadReport,
  SessionActivity,
  SessionSnapshot,
  ThinkingState,
  WorkspaceFiles,
} from "./session/types.js";

export type OpenRemoteSessionInput = Omit<ChatSessionOptions, "connection">;

const RECONNECT_POLICY = { ...DEFAULT_RECONNECT_POLICY, maxAttempts: 5 };

const WAIT_RECHECK_MS = 500;

function carriesUsage(message: AgentNS.Message): boolean {
  return message.usage !== undefined || message.subAgentUsage !== undefined;
}

export class RemoteChatSession implements ChatSessionLike {
  private readonly connection: HostConnection;
  private readonly notifier: ChatSessionNotifier;
  private readonly formHandler?: (request: FormRequestView) => Promise<FormAnswerView | null>;
  private readonly offs: Unsubscribe[];
  private readonly rate = new TokenRateMeter();
  private mirror: Awaited<ReturnType<HostConnection["open"]>>;
  private readonly sessionIdValue: string;

  private configValue: { config: AppConfig } | null = null;
  private definitionModelId: string | null | undefined = undefined;
  private workspaceCwdValue: string | null = null;
  private formsValue: FormRequestView[] = [];
  private handoffSinceValue: string | null = null;
  private openedMessageIdValue: string | null = null;

  private sentBaseline: Set<string> | null = null;
  private catchingUp: Promise<void> | null = null;
  private readonly waiters: Array<() => void> = [];
  private readonly reportedProblems = new Set<string>();
  private readonly asking = new Set<string>();
  private rateRunning = false;
  private rateCursor = { text: 0, reasoning: 0 };
  private rateBaseline = 0;
  private nextWorkspaceId: string | null = null;
  private disposed = false;

  private constructor(
    connection: HostConnection,
    input: OpenRemoteSessionInput,
    notifier: ChatSessionNotifier,
    opened: OpenedSession,
  ) {
    this.connection = connection;
    this.notifier = notifier;
    this.formHandler = input.onForm;
    this.mirror = opened.mirror;
    this.sessionIdValue = opened.mirror.session.id;
    this.configValue = opened.config;
    this.definitionModelId = opened.definitionModelId;
    this.workspaceCwdValue = opened.workspaceCwd;
    this.handoffSinceValue = opened.mirror.snapshot().handingOff ? new Date().toISOString() : null;

    this.offs = [
      connection.subscribe(
        (event) => this.onEvent(event),
        (error) => this.onStreamError(error),
      ),
    ];
  }

  static async open(
    connection: HostConnection,
    input: OpenRemoteSessionInput,
    notifier: ChatSessionNotifier,
    logger: LogSink,
  ): Promise<RemoteChatSession> {
    const opened = await openSession(connection, input, logger);
    const session = new RemoteChatSession(connection, input, notifier, opened);
    if (input.remember !== false) {
      await rememberSession(opened.mirror.session.workspaceId, opened.mirror.session.id, logger);
    }
    await session.refreshForms();
    await session.flushNotices();
    return session;
  }

  get attachmentLimits(): ChatSessionLike["attachmentLimits"] {
    return null;
  }

  get agentId(): string {
    return this.mirror.session.agentId;
  }
  get sessionId(): string {
    return this.sessionIdValue;
  }
  get workspaceId(): string {
    return this.mirror.session.workspaceId;
  }
  get currentWorkspaceId(): string {
    return this.nextWorkspaceId ?? this.mirror.session.workspaceId;
  }
  get name(): string {
    return this.mirror.session.name;
  }
  get folder(): FolderFact {
    const workspace = this.workspaceCwdValue;
    return { cwd: workspace ?? "", exists: null };
  }
  get messages(): AgentNS.Message[] {
    return [...this.mirror.messages];
  }
  get subAgents(): ChatSessionLike["subAgents"] {
    return this.mirror.roster;
  }

  get status(): SessionActivity | null {
    return this.mirror.snapshot().status;
  }
  get inputPaused(): boolean | null {
    return this.mirror.snapshot().inputPaused;
  }
  get outputPaused(): boolean | null {
    return this.mirror.snapshot().outputPaused;
  }
  get alive(): boolean | null {
    return this.mirror.snapshot().alive;
  }
  get openedMessageId(): string | null {
    return this.openedMessageIdValue;
  }

  get handoffSince(): string | null {
    return this.mirror.snapshot().handingOff ? (this.handoffSinceValue ?? "") : null;
  }

  get blocks(): StatusBlock[] {
    const snapshot = this.mirror.snapshot();
    return statusBlocksOf({
      model: this.model,
      thinking: this.thinking,
      rate: this.rate.snapshot(),
      working: snapshot.status === "working",
      status: snapshot.status,
      inputPaused: snapshot.inputPaused,
      outputPaused: snapshot.outputPaused,
      alive: snapshot.alive,
      lastTokens: this.lastTotalTokens(),
      totalTokens: this.totalTokens(),
    });
  }

  get model(): ModelState {
    const modelId = this.mirror.session.modelId;
    const row =
      modelId === null ? undefined : this.configValue?.config.models.find((m) => m.id === modelId);
    return {
      modelId,
      name: row?.name ?? modelId ?? "",
      vision:
        row === undefined
          ? false
          : acceptsImages(
              declarationOf(
                row,
                this.configValue?.config.endpoints?.find((item) => item.id === row.endpointId),
              ),
            ),
      source: modelId !== null && modelId === this.definitionModelId ? "agent" : "session",
    };
  }

  get thinking(): ThinkingState {
    const effective = this.mirror.session.modelId ?? this.definitionModelId ?? null;
    const model =
      effective === null
        ? undefined
        : this.configValue?.config.models.find((m) => m.id === effective);
    const levels = [...(model?.reasoningLevels ?? [])];
    const selected = this.mirror.session.thinkingLevel;
    if (levels.length === 0) {
      return { levels, selected, source: "not_adjustable", params: {} };
    }
    return {
      levels,
      selected,
      source: selected === null ? "following_default" : "manual",
      params: {},
    };
  }

  get view(): SessionSnapshot {
    return this.mirror.session;
  }

  get modelId(): string | null {
    return this.mirror.session.modelId;
  }

  get inbox(): readonly InboxItem[] {
    return this.mirror.snapshot().inbox;
  }

  get inboxPending(): number {
    return this.inbox.length;
  }

  get forms(): readonly FormRequestView[] {
    return this.formsValue;
  }
  get rateSample(): RateSample {
    return this.rate.snapshot();
  }

  async send(
    input: string,
    images: readonly ClipboardImage[] = [],
    assetIds: readonly string[] = [],
  ): Promise<void> {
    try {
      const built = await buildMessageInput({
        text: input,
        images,
        upload: (sources: readonly AssetSource[]) => uploadAssets(this.connection, sources),
      });
      for (const warning of built.warnings) this.notifier.onNotice(warning, "info");
      const content = withRestoredAssets(built.input, assetIds);

      if (this.alive !== true) {
        try {
          await this.wake();
        } catch (error: unknown) {
          this.sentBaseline = null;
          this.notifier.onNotice(t("notice.startFailed", { error: messageOf(error) }), "error");
          return;
        }
      }

      this.sentBaseline = new Set(this.mirror.messages.map((message) => message.id));

      const messageId = newMessageId();
      await this.connection.api.runtime.agent.send.mutate({
        workspaceId: this.mirror.session.workspaceId,
        agentId: this.mirror.session.agentId,
        content,
        messageId,
        sessionId: this.sessionIdValue,
      });

      this.rate.begin();
      this.rateRunning = true;
      this.rateCursor = { text: 0, reasoning: 0 };
      this.rateBaseline = this.completionTokens();

      this.notifyChange(true);
    } catch (error) {
      this.rateRunning = false;
      this.rate.finish();
      this.sentBaseline = null;
      this.notifier.onNotice(messageOf(error), "error");
    }
  }

  async wake(): Promise<void> {
    await this.connection.api.runtime.agent.wake.mutate({ sessionId: this.sessionIdValue });
    this.notifyChange(true);
  }

  async pauseInboxOutput(): Promise<void> {
    await this.connection.api.runtime.agent.pauseInboxOutput.mutate({
      sessionId: this.sessionIdValue,
    });
    this.notifyChange(true);
  }

  async resumeInboxOutput(): Promise<void> {
    await this.connection.api.runtime.agent.resumeInboxOutput.mutate({
      sessionId: this.sessionIdValue,
    });
    this.notifyChange(true);
  }

  async waitForReply(): Promise<void> {
    for (;;) {
      if (this.hasReply()) {
        if (this.catchingUp) await this.catchingUp;
        return;
      }
      await this.nextSignal();
    }
  }

  abort(): void {
    void this.connection.api.runtime.agent.abort
      .mutate({ sessionId: this.sessionIdValue })
      .catch((error: unknown) => this.notifier.onNotice(messageOf(error), "error"));
  }

  selectWorkspace(workspaceId: string): void {
    this.nextWorkspaceId = workspaceId;
  }

  async reload(): Promise<ScopeReloadReport> {
    const report = await this.connection.api.runtime.scope.reload.mutate();
    await this.refreshModelFacts();
    await this.refreshForms();
    this.notifyChange(true);
    return report;
  }

  async updateModel(modelId: string | null): Promise<void> {
    if (modelId === null) {
      throw new Error(
        "宿主这一版没有「回到助手定义上那个模型」的入口（`session.updateModel` 只收 id）",
      );
    }
    await this.connection.api.session.updateModel.mutate({
      sessionId: this.sessionIdValue,
      modelId,
    });
    await this.resync();
    this.notifyChange(true);
  }

  async rename(name: string): Promise<void> {
    await this.connection.api.session.rename.mutate({ sessionId: this.sessionIdValue, name });
    await this.resync();
    this.notifyChange(true);
  }

  async pin(pinned: boolean): Promise<void> {
    await this.connection.api.session.pin.mutate({ sessionId: this.sessionIdValue, pinned });
    await this.resync();
    this.notifyChange(true);
  }

  async updateThinkingLevel(level: string | null): Promise<void> {
    await this.connection.api.session.updateThinkingLevel.mutate({
      sessionId: this.sessionIdValue,
      level,
    });
    await this.resync();
    this.notifyChange(true);
  }

  async rewind(beforeMessageId: string): Promise<MessageInput> {
    const { content } = await this.connection.api.session.rewind.mutate({
      sessionId: this.sessionIdValue,
      messageId: beforeMessageId,
    });
    await this.resync();
    this.notifyChange(true);
    return { content, assetIds: assetIdsOfContent(content) };
  }

  async handoff(options: HandoffOptions = {}): Promise<void> {
    if (this.alive !== true) await this.wake();
    await this.connection.api.handoff.start.mutate({
      sessionId: this.sessionIdValue,
      ...(options.mode === undefined ? {} : { mode: options.mode }),
      ...(options.kind === undefined ? {} : { kind: options.kind }),
    });
    this.notifyChange(true);
  }

  async listWorkspaceFiles(query = ""): Promise<WorkspaceFiles> {
    const workspaceId = this.mirror.session.workspaceId;
    if (!workspaceId) {
      this.notifier.onNotice(t("notice.mentionNoWorkspace"), "info");
      return { state: "unavailable", entries: [] };
    }
    try {
      const listed = await this.connection.api.workspace.files.query({
        workspaceId,
        ...(query === "" ? {} : { query }),
      });
      if (listed.state === "scanning") return { state: "scanning", entries: [] };
      return { state: "ready", entries: listed.files.map(toFileEntry) };
    } catch (error) {
      this.notifier.onNotice(messageOf(error), "error");
      return { state: "unavailable", entries: [] };
    }
  }

  async clearInbox(): Promise<number> {
    const { cleared } = await this.connection.api.runtime.agent.clearInbox.mutate({
      sessionId: this.sessionIdValue,
    });
    return cleared;
  }

  subAgentMessages(toolCallId: string): AgentNS.Message[] {
    return [...this.mirror.subAgent(toolCallId)];
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const off of this.offs.splice(0)) off();
    this.connection.closeMirror(this.sessionIdValue);
    this.signal();
  }

  private onEvent(event: HostEvent): void {
    if (this.disposed) return;
    if (event.type === "notice") {
      if (event.notice.sessionId !== null && event.notice.sessionId !== this.sessionIdValue) return;
      this.showNotice(event.notice);
      return;
    }
    if (event.type === "notice.cleared") {
      if (event.sessionId !== undefined && event.sessionId !== this.sessionIdValue) return;
      this.signal();
      this.notifyChange(true);
      return;
    }
    if (event.type === "form.requested") {
      if (event.sessionId !== this.sessionIdValue) return;
      void this.onForm(event.request);
      return;
    }
    if (event.type === "form.answered") {
      if (event.sessionId !== this.sessionIdValue) return;
      this.formsValue = this.formsValue.filter((item) => item.id !== event.formId);
      this.signal();
      this.notifyChange(true);
      return;
    }
    if (sessionIdOf(event) !== this.sessionIdValue) return;

    let contentOnly = false;
    switch (event.type) {
      case "agent.status":
        if (event.status === "idle") this.scheduleCatchUp();
        break;
      case "message.added":
      case "message.changed":
        this.reportProblem(event.message);
        if (event.type === "message.changed") this.sampleRate(event.message);
        contentOnly = true;
        break;
      case "session.handoff":
        this.handoffSinceValue = event.handingOff ? new Date().toISOString() : null;
        break;
      case "agent.request-open":
        this.openedMessageIdValue = event.messageId;
        break;
      default:
        break;
    }

    this.signal();
    this.notifyChange(!contentOnly);
  }

  private onStreamError(error: unknown): void {
    if (this.disposed) return;
    void reconnectUntilConnected(this.connection, { policy: RECONNECT_POLICY })
      .then(() => this.resync())
      .catch((failure: unknown) => {
        this.notifier.onNotice(
          `与宿主的连接断了，重连 ${RECONNECT_POLICY.maxAttempts} 次仍未成功：${messageOf(failure)}`,
          "error",
        );
      });
    void error;
  }

  private async onForm(request: FormRequestView): Promise<void> {
    this.replaceForm(request);
    this.notifyChange(true);
    if (this.disposed) return;
    if (this.asking.has(request.id)) return;

    const handler = this.formHandler;
    if (!handler) {
      this.notifier.onNotice(request.message, "info");
      return;
    }
    this.asking.add(request.id);
    try {
      const answer = await handler(request);
      if (answer === null) {
        this.notifier.onNotice(request.message, "info");
        return;
      }
      await this.connection.api.form.answer.mutate({ formId: request.id, answer });
      this.formsValue = this.formsValue.filter((item) => item.id !== request.id);
      this.notifyChange(true);
    } catch (error) {
      this.notifier.onNotice(messageOf(error), "error");
    } finally {
      this.asking.delete(request.id);
    }
  }

  private scheduleCatchUp(): void {
    if (this.catchingUp) return;
    this.catchingUp = this.catchUp().finally(() => {
      this.catchingUp = null;
      this.signal();
    });
  }

  private async catchUp(): Promise<void> {
    await this.resync();
    this.finishRate();
    this.sentBaseline = null;
    this.signal();
    this.notifyChange(true);
  }

  private hasReply(): boolean {
    const baseline = this.sentBaseline;
    if (baseline === null) return true;
    const snapshot = this.mirror.snapshot();
    if (snapshot.status === null) return false;
    if (snapshot.status === "working") return false;
    const messages = snapshot.messages;
    if (!messages.some((message) => !baseline.has(message.id))) return false;
    return !messages.some(
      (message) =>
        message.role === AgentNS.Role.Assistant &&
        (message.status === AgentNS.MessageStatus.Pending ||
          message.status === AgentNS.MessageStatus.Writing),
    );
  }

  private nextSignal(): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => finish(), WAIT_RECHECK_MS);
      const finish = () => {
        clearTimeout(timer);
        const index = this.waiters.indexOf(finish);
        if (index >= 0) this.waiters.splice(index, 1);
        resolve();
      };
      this.waiters.push(finish);
    });
  }

  private signal(): void {
    if (this.waiters.length === 0) return;
    for (const finish of this.waiters.splice(0)) finish();
  }

  private sampleRate(message: AgentNS.Message): void {
    if (!this.rateRunning) return;
    const text = typeof message.content === "string" ? message.content : "";
    const reasoning = message.reasoning?.text ?? "";
    const { text: fromText, reasoning: fromReasoning } = this.rateCursor;
    const added =
      text.slice(text.length > fromText ? fromText : text.length) +
      reasoning.slice(reasoning.length > fromReasoning ? fromReasoning : reasoning.length);
    if (added) this.rate.addDelta(added);
    this.rateCursor = { text: text.length, reasoning: reasoning.length };
  }

  private finishRate(): void {
    if (!this.rateRunning) return;
    this.rateRunning = false;
    this.rate.setExact(this.completionTokens() - this.rateBaseline);
    this.rate.finish();
  }

  private completionTokens(): number {
    let total = 0;
    for (const message of this.mirror.messages) {
      const used = message.usage?.completion_tokens;
      if (typeof used === "number" && Number.isFinite(used)) total += used;
    }
    return total;
  }

  private lastTotalTokens(): number | null {
    const messages = this.mirror.messages;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i]!;
      if (message.role !== AgentNS.Role.Assistant) continue;
      const used = message.usage?.total_tokens;
      if (typeof used === "number" && Number.isFinite(used)) return used;
    }
    return null;
  }

  private totalTokens(): number | null {
    const main = this.mirror.messages;
    let total = sumUsage(main);
    let seen = main.some(carriesUsage);

    const accounted = new Set<string>();
    for (const message of main) {
      if (message.subAgentUsage && message.tool_call_id) accounted.add(message.tool_call_id);
    }
    for (const column of this.mirror.snapshot().subAgents) {
      if (accounted.has(column.toolCallId)) continue;
      for (const message of column.messages) {
        if (!carriesUsage(message)) continue;
        seen = true;
        if (message.usage) total = addUsage(total, message.usage);
      }
    }

    return seen ? total.total_tokens : null;
  }

  private async resync(): Promise<void> {
    try {
      this.mirror = await this.connection.resync(this.sessionIdValue);
    } catch (error) {
      this.notifier.onNotice(messageOf(error), "error");
    }
  }

  private async refreshModelFacts(): Promise<void> {
    try {
      this.configValue = await this.connection.api.config.get.query();
    } catch {}
    this.definitionModelId = await definitionModelOf(this.connection, this.mirror.session.agentId);
  }

  private async refreshForms(): Promise<void> {
    try {
      const forms = await this.connection.api.form.list.query({
        sessionId: this.sessionIdValue,
      });
      this.formsValue = forms;
    } catch (error) {
      this.notifier.onNotice(t("notice.formsReadFailed", { error: messageOf(error) }), "error");
    }
  }

  private async flushNotices(): Promise<void> {
    if (this.disposed) return;
    try {
      await flushPendingNotices({
        connection: this.connection,
        sessionId: this.sessionIdValue,
        onNotice: (notice) => this.showNotice(notice),
      });
    } catch (error) {
      this.notifier.onNotice(
        t("notice.noticesCatchupFailed", { error: messageOf(error) }),
        "error",
      );
    }
  }

  private showNotice(notice: NoticeView): boolean {
    if (this.disposed) return false;
    this.notifier.onNotice(noticeText(notice), noticeTone(notice.level), noticeOrigin(notice));
    return true;
  }

  private reportProblem(message: AgentNS.Message): void {
    const problem = message.error;
    if (!problem) return;
    const key = `${message.id}\u0000${problem.code}\u0000${problem.message}`;
    if (this.reportedProblems.has(key)) return;
    this.reportedProblems.add(key);
    this.notifier.onNotice(problem.message, "error");
  }

  private replaceForm(request: FormRequestView): void {
    const others = this.formsValue.filter((item) => item.id !== request.id);
    this.formsValue = [...others, request];
  }

  private notifyChange(immediate: boolean): void {
    if (this.disposed) return;
    this.notifier.onChange(immediate);
  }
}

function noticeOrigin(notice: NoticeView): "log" | "app" {
  return notice.code.startsWith("log.") ? "log" : "app";
}

export async function createRemoteChatSession(
  options: ChatSessionOptions,
  notifier: ChatSessionNotifier,
  logger: LogSink,
): Promise<ChatSessionLike> {
  const { connection, ...input } = options;
  return await RemoteChatSession.open(connection, input, notifier, logger);
}

interface OpenedSession {
  mirror: Awaited<ReturnType<HostConnection["open"]>>;
  config: { config: AppConfig } | null;
  definitionModelId: string | null;
  workspaceCwd: string | null;
}

async function openSession(
  connection: HostConnection,
  input: OpenRemoteSessionInput,
  logger: LogSink,
): Promise<OpenedSession> {
  if (input.sessionId) return await loadSession(connection, input.sessionId);

  const workspaceId = input.workspaceId;
  if (workspaceId === undefined) {
    throw new Error("还没有进入工作区：先用 /ws 选一个（远端宿主上的目录只有你知道）");
  }
  if (input.resume) {
    const remembered = await recallSession(workspaceId, logger);
    if (remembered) {
      try {
        return await loadSession(connection, remembered);
      } catch (error) {
        logger.warn(`没能续接上一次那一段（${remembered}）：${messageOf(error)}（这次开一段新的）`);
      }
    }
  }

  const agentId = input.agentId ?? (await defaultAgentId(connection));
  const { session } = await connection.api.session.create.mutate({ workspaceId, agentId });
  return await loadSession(connection, session.id);
}

async function loadSession(connection: HostConnection, sessionId: string): Promise<OpenedSession> {
  const mirror = await connection.open(sessionId);
  const config = await readConfig(connection);
  const definitionModelId = await definitionModelOf(connection, mirror.session.agentId);
  const workspaceCwd = await readWorkspaceCwd(connection, mirror.session.workspaceId);
  return { mirror, config, definitionModelId, workspaceCwd };
}

async function definitionModelOf(
  connection: HostConnection,
  agentId: string,
): Promise<string | null> {
  try {
    const { definition } = await connection.api.config.agents.get.query({ agentId });
    return definition.modelId ?? null;
  } catch {
    return null;
  }
}

async function readWorkspaceCwd(
  connection: HostConnection,
  workspaceId: string,
): Promise<string | null> {
  try {
    const workspaces = await connection.api.workspace.list.query();
    return workspaces.find((workspace) => workspace.id === workspaceId)?.cwd ?? null;
  } catch {
    return null;
  }
}

async function readConfig(connection: HostConnection): Promise<{ config: AppConfig } | null> {
  try {
    return await connection.api.config.get.query();
  } catch {
    return null;
  }
}

async function defaultAgentId(connection: HostConnection): Promise<string> {
  const { config } = await connection.api.config.get.query();
  const agentId = config.defaultAgent;
  if (!agentId) {
    throw new Error("宿主配置里没有默认助手（`config.defaultAgent`）：先配置一个助手再开会话");
  }
  return agentId;
}

function memoryPath(): string {
  return join(cliEnv().aiZenDir, "cli", "last-session.json");
}

async function recallSession(workspaceId: string, logger: LogSink): Promise<string | null> {
  const read = await readMemoryFile(memoryPath(), logger);
  if (read.kind !== "value") return null;
  const value = read.entries[workspaceId];
  return typeof value === "string" && value.length > 0 ? value : null;
}

async function rememberSession(
  workspaceId: string,
  sessionId: string,
  logger: LogSink,
): Promise<void> {
  const path = memoryPath();
  const read = await readMemoryFile(path, logger);
  if (read.kind === "broken") return;
  const entries = read.kind === "value" ? read.entries : {};
  try {
    await fs.mkdir(dirname(path), { recursive: true });
    await fs.writeFile(path, JSON.stringify({ ...entries, [workspaceId]: sessionId }, null, 2));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logger.warn(`记不住 ${path}：${reason}（下次在这个项目里不续接那一段）`);
  }
}

function newMessageId(): string {
  return `cli-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function toFileEntry(path: string): FileEntry {
  return { path, name: path.slice(path.lastIndexOf("/") + 1), kind: "file" };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const ASSET_ID_KEY = "__asset_id";

function assetIdsOfContent(content: AgentNS.MessageContent | undefined): string[] {
  if (content === undefined || typeof content === "string") return [];
  const ids: string[] = [];
  for (const section of content) {
    const assetId = (section as { [ASSET_ID_KEY]?: unknown })[ASSET_ID_KEY];
    if (typeof assetId === "string" && assetId.length > 0) ids.push(assetId);
  }
  return ids;
}

function withRestoredAssets(
  content: AgentNS.MessageContent,
  assetIds: readonly string[],
): AgentNS.MessageContent {
  if (assetIds.length === 0) return content;
  if (typeof content === "string") return contentOfInput({ content, assetIds: [...assetIds] });
  const assets = contentOfInput({ content: "", assetIds: [...assetIds] });
  const assetSections = typeof assets === "string" ? [] : assets;
  const firstAssetAt = content.findIndex((section) => section.type !== "text");
  const cut = firstAssetAt < 0 ? content.length : firstAssetAt;
  return [...content.slice(0, cut), ...assetSections, ...content.slice(cut)];
}
