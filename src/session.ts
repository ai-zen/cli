import { AgentNS, ZERO_USAGE, addUsage } from "@ai-zen/agents-core";
import type {
  AssetRow,
  FormAnswer,
  SessionUpdateFrame,
  SessionView,
  TitleOutcome,
} from "@ai-zen/agents-sdk";
import { isTRPCClientError } from "@ai-zen/agents-sdk/server-client";

import { SessionMirror } from "./server-client/index.js";
import { t } from "./i18n/index.js";
import type {
  HostHandles,
  MessageStream,
  SessionMirrorSnapshot,
  SessionOpenView,
  StreamEnd,
} from "./server-client/index.js";

export type SessionState = "working" | "pending" | "idle";

interface ImageInput {
  readonly mime: string;
  readonly base64: string;
}

export interface SendOptions {
  readonly images?: readonly ImageInput[];
  readonly assetIds?: readonly string[];
  readonly priority?: "high" | "low";
  readonly source?: string;
  readonly idempotencyKey?: string;
}

export interface SendReceipt {
  readonly sessionId: string;
  readonly messageId: string;
  readonly warnings: readonly string[];
}

interface GateOptions {
  readonly inputPaused?: boolean;
  readonly outputPaused?: boolean;
}

interface HandoffOptions {
  readonly kind?: "document" | "swap";
  readonly mode?: "self" | "summary";
}

type FormRow = SessionMirrorSnapshot["forms"][number];

export interface UploadFile {
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
}

export interface UploadOutcome {
  readonly assets: readonly AssetRow[];
  readonly warnings: readonly string[];
}

export interface InboxItem {
  readonly messageId: string;
  readonly createdAt: number;
  readonly priority: "high" | "low";
  readonly source: AgentNS.MessageSource;
  readonly preview: string;
}

export interface FileEntry {
  readonly path: string;
  readonly name: string;
  readonly kind: "file";
}

interface WorkspaceFiles {
  readonly state: "scanning" | "ready";
  readonly entries: readonly FileEntry[];
}

export class ChatSession {
  private mirror: SessionMirror;
  private stream: { unsubscribe(): void } | undefined;
  private readonly client: HostHandles["client"];
  private disposed = false;
  private generation = 0;
  private reattachingGen: number | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retryWake: (() => void) | undefined;
  private baseline: ReadonlySet<string> | null = null;
  private readonly waiters = new Set<() => void>();
  private handoffSinceValue: number | null = null;

  private constructor(
    private readonly host: HostHandles,
    readonly sessionId: string,
    private readonly onUpdate: (snapshot: SessionMirrorSnapshot) => void,
  ) {
    this.client = host.client;
    this.mirror = new SessionMirror(sessionId);
  }

  // 次序：先整份读当底 → 挂流 → 补读不在 session.open 里的两份。反过来补读到的片会先到、被旧快照压掉
  static async open(
    host: HostHandles,
    sessionId: string,
    onUpdate: (snapshot: SessionMirrorSnapshot) => void,
  ): Promise<ChatSession> {
    const session = new ChatSession(host, sessionId, onUpdate);
    try {
      await session.start();
    } catch (cause) {
      session.dispose();
      throw cause;
    }
    return session;
  }

  get snapshot(): SessionMirrorSnapshot {
    return this.mirror.snapshot();
  }

  get view(): SessionView | null {
    return this.mirror.session;
  }

  get name(): string | null {
    return this.mirror.session?.name ?? null;
  }

  get nameSource(): SessionView["nameSource"] | null {
    return this.mirror.session?.nameSource ?? null;
  }

  get pinned(): boolean | null {
    return this.mirror.session?.pinned ?? null;
  }

  get modelId(): string | null {
    return this.mirror.session?.modelId ?? null;
  }

  get thinkingLevel(): string | null {
    return this.mirror.session?.thinkingLevel ?? null;
  }

  get agentId(): string | null {
    return this.mirror.session?.agentId ?? null;
  }

  get workspaceId(): string | null {
    return this.mirror.session?.workspaceId ?? null;
  }

  get createdAt(): number | null {
    return this.mirror.session?.createdAt ?? null;
  }

  get updatedAt(): number | null {
    return this.mirror.session?.updatedAt ?? null;
  }

  get status(): SessionMirrorSnapshot["status"] {
    return this.mirror.status;
  }

  get state(): SessionState | null {
    if (this.alive !== true) return null;
    const reported = this.mirror.status?.state;
    if (reported === "running") return "working";
    if (reported === "pending") return "pending";
    return this.mirror.inbox.length > 0 ? "pending" : "idle";
  }

  get alive(): boolean | null {
    return this.mirror.alive;
  }

  get inputPaused(): boolean | null {
    return this.mirror.inputPaused;
  }

  get outputPaused(): boolean | null {
    return this.mirror.outputPaused;
  }

  get handingOff(): boolean {
    return this.mirror.handingOff;
  }

  get handoffSince(): number | null {
    return this.mirror.handingOff ? this.handoffSinceValue : null;
  }

  get messages(): readonly AgentNS.Message[] {
    return this.mirror.messages;
  }

  streamOf(messageId: string): MessageStream {
    return this.mirror.streamOf(messageId);
  }

  get inbox(): readonly InboxItem[] {
    return this.mirror.inbox.map(inboxItemOf);
  }

  get inboxPending(): number {
    return this.mirror.inbox.length;
  }

  get forms(): readonly FormRow[] {
    return this.mirror.forms;
  }

  get notices(): SessionMirrorSnapshot["notices"] {
    return this.mirror.notices;
  }

  get openedMessageId(): string | null {
    return this.mirror.openRequest;
  }

  get totalTokens(): number | null {
    const main = this.mirror.messages;
    let total = { ...ZERO_USAGE };
    for (const message of main) if (message.usage) total = addUsage(total, message.usage);
    return main.some(carriesUsage) ? total.total_tokens : null;
  }

  get lastTokens(): number | null {
    const messages = this.mirror.messages;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]!;
      if (message.role !== AgentNS.Role.Assistant) continue;
      const used = message.usage?.total_tokens;
      if (typeof used === "number" && Number.isFinite(used)) return used;
    }
    return null;
  }

  async send(content: AgentNS.MessageContent, options: SendOptions = {}): Promise<SendReceipt> {
    const images = options.images ?? [];
    const uploaded: UploadOutcome =
      images.length === 0
        ? { assets: [], warnings: [] }
        : await this.upload(images.map(uploadFileOf));
    const assetIds = [...(options.assetIds ?? []), ...uploaded.assets.map((asset) => asset.id)];
    const sections = withAssets(content, assetIds);
    this.baseline = new Set(
      this.mirror.messages
        .map((message) => message.id)
        .filter((id): id is string => id !== undefined),
    );
    const receipt = await this.client.session.push.mutate({
      sessionId: this.sessionId,
      content: sections,
      ...(options.priority === undefined ? {} : { priority: options.priority }),
      ...(options.source === undefined ? {} : { source: options.source }),
      ...(options.idempotencyKey === undefined ? {} : { idempotencyKey: options.idempotencyKey }),
    });
    return {
      sessionId: receipt.sessionId,
      messageId: receipt.messageId,
      warnings: uploaded.warnings,
    };
  }

  async waitForReply(): Promise<void> {
    for (;;) {
      if (this.disposed || this.replyLanded()) return;
      await this.nextSignal();
    }
  }

  async abort(): Promise<void> {
    const { session } = await this.client.session.cancel.mutate({ sessionId: this.sessionId });
    this.applyView(session);
  }

  async close(): Promise<void> {
    const { session } = await this.client.session.close.mutate({ sessionId: this.sessionId });
    this.applyView(session);
  }

  async wake(): Promise<void> {
    await this.client.session.wake.mutate({ sessionId: this.sessionId });
    this.generation += 1;
    this.cancelRetry();
    this.stream?.unsubscribe();
    this.stream = undefined;
    this.mirror = new SessionMirror(this.sessionId);
    this.baseline = null;
    this.handoffSinceValue = null;
    await this.start();
  }

  async resumeInboxOutput(): Promise<void> {
    const { session } = await this.client.session.continue.mutate({ sessionId: this.sessionId });
    this.applyView(session);
  }

  async gates(request: GateOptions): Promise<void> {
    const { session } = await this.client.session.gates.mutate({
      sessionId: this.sessionId,
      ...(request.inputPaused === undefined ? {} : { inputPaused: request.inputPaused }),
      ...(request.outputPaused === undefined ? {} : { outputPaused: request.outputPaused }),
    });
    this.applyView(session);
  }

  async setModel(request: { modelId?: string; thinkingLevel?: string | null }): Promise<void> {
    const { session } = await this.client.session.setModel.mutate({
      sessionId: this.sessionId,
      ...(request.modelId === undefined ? {} : { modelId: request.modelId }),
      ...(request.thinkingLevel === undefined ? {} : { thinkingLevel: request.thinkingLevel }),
    });
    this.applyView(session);
  }

  async rename(name: string): Promise<void> {
    const { session } = await this.client.session.rename.mutate({
      sessionId: this.sessionId,
      name,
    });
    this.applyView(session);
  }

  async pin(pinned?: boolean): Promise<void> {
    const { session } = await this.client.session.pin.mutate({
      sessionId: this.sessionId,
      ...(pinned === undefined ? {} : { pinned }),
    });
    this.applyView(session);
  }

  async retitle(): Promise<TitleOutcome> {
    const { session, why } = await this.client.session.retitle.mutate({
      sessionId: this.sessionId,
    });
    this.applyView(session);
    return why === undefined ? { name: session.name, nameSource: "auto" } : { name: null, why };
  }

  async rewind(
    messageId: string,
  ): Promise<{ content: AgentNS.MessageContent; removed: number; assetIds: readonly string[] }> {
    const receipt = await this.client.session.rewind.mutate({
      sessionId: this.sessionId,
      messageId,
    });
    return { ...receipt, assetIds: assetIdsOf(receipt.content) };
  }

  async cost(): Promise<{ messages: number; assets: number }> {
    return await this.client.session.cost.query({ sessionId: this.sessionId });
  }

  async remove(): Promise<{ messages: number; assets: number; inbox: number; sessions: number }> {
    return await this.client.session.delete.mutate({ sessionId: this.sessionId });
  }

  async handoffStart(request: HandoffOptions = {}): Promise<SessionView> {
    const { session } = await this.client.handoff.start.mutate({
      sessionId: this.sessionId,
      ...(request.kind === undefined ? {} : { kind: request.kind }),
      ...(request.mode === undefined ? {} : { mode: request.mode }),
    });
    this.applyView(session);
    return session;
  }

  async handoffCancel(): Promise<SessionView> {
    const { session } = await this.client.handoff.cancel.mutate({ sessionId: this.sessionId });
    this.applyView(session);
    return session;
  }

  async handoffStatus(): Promise<SessionView> {
    const { session } = await this.client.handoff.status.query({ sessionId: this.sessionId });
    this.applyView(session);
    return session;
  }

  async clearInbox(): Promise<number> {
    const { cleared } = await this.client.session.clearInbox.mutate({ sessionId: this.sessionId });
    return cleared;
  }

  async reload(): Promise<WorkspaceReload> {
    return await this.client.workspace.reload.mutate({ workspaceId: this.requireWorkspaceId() });
  }

  async listWorkspaceFiles(query = ""): Promise<WorkspaceFiles> {
    const listed = await this.client.workspace.files.query({
      workspaceId: this.requireWorkspaceId(),
      ...(query === "" ? {} : { query }),
    });
    if (listed.state === "scanning") return { state: "scanning", entries: [] };
    return { state: "ready", entries: listed.files.map(fileEntryOf) };
  }

  async upload(files: readonly UploadFile[]): Promise<UploadOutcome> {
    const assets: AssetRow[] = [];
    const warnings: string[] = [];
    for (const file of files) {
      try {
        const { asset } = await this.client.asset.upload.mutate({
          name: file.name,
          mime: file.mime,
          base64: Buffer.from(file.bytes).toString("base64"),
          sessionId: this.sessionId,
        });
        assets.push(asset);
      } catch (cause) {
        // 连接断了或已被判死时每个文件都会报同一个错：那不是这一个文件的事，直接抛上去
        if (hostCodeOf(cause) === undefined) throw cause;
        warnings.push(`${file.name}：${messageOf(cause)}`);
      }
    }
    return { assets, warnings };
  }

  async answerForm(formId: string, answer: FormAnswer): Promise<void> {
    await this.client.form.answer.mutate({ formId, answer });
    this.applyForms(this.mirror.forms.filter((form) => form.id !== formId));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation += 1;
    this.cancelRetry();
    this.stream?.unsubscribe();
    this.stream = undefined;
    this.signalAll();
  }

  private async start(): Promise<void> {
    const gen = this.generation;
    // tRPC 客户端类型按 JSON 算：宿主上的类实例过线只剩字段，这里收回 SDK 的声明类型。
    this.mirror.applyOpen(
      (await this.client.session.open.query({ sessionId: this.sessionId })) as SessionOpenView,
    );
    this.notify();
    await this.attach(gen);
    this.applyForms((await this.client.form.list.query({ sessionId: this.sessionId })).forms);
    const { notices } = await this.client.notice.list.query({ sessionId: this.sessionId });
    for (const notice of notices) {
      this.mirror.apply({
        sessionId: this.sessionId,
        update: { sessionUpdate: "_notice", notice },
      });
    }
    this.notify();
  }

  // 订不上就 wake 再订一次：打开一段没唤醒的会话必然被拒（not-found / session-missing），这是常态
  private async attach(gen: number): Promise<void> {
    const refused = await this.tryAttach(gen);
    if (refused === undefined) return;
    if (hostCodeOf(refused) !== "session-missing") throw refused;
    await this.client.session.wake.mutate({ sessionId: this.sessionId });
    if (this.disposed || gen !== this.generation) throw supersededError();
    this.mirror.applyOpen(
      (await this.client.session.open.query({ sessionId: this.sessionId })) as SessionOpenView,
    );
    this.notify();
    const again = await this.tryAttach(gen);
    if (again !== undefined) throw again;
  }

  // 探路那次尝试的收场不写进镜像：写进去会把好好的该会话记成收场态（SessionMirror.end 只记第一次）
  private async tryAttach(gen: number): Promise<unknown> {
    let ended: StreamEnd | undefined;
    // 不能只听 onStarted：被拒的流要等第一片或当场收场才判得出挂没挂上
    let firstOutcome: () => void = () => {};
    const outcome = new Promise<void>((resolve) => {
      firstOutcome = resolve;
    });
    let settled = false;
    let subscription: { unsubscribe(): void } | undefined;
    let sawDisconnect = false;

    const finish = (next: StreamEnd, live: () => void): void => {
      if (ended !== undefined) return;
      ended = next;
      firstOutcome();
      if (settled) live();
    };

    subscription = this.client.session.update.subscribe(
      { sessionId: this.sessionId },
      {
        onData: (frame) => {
          this.mirror.apply(frame as SessionUpdateFrame);
          this.notify();
          firstOutcome();
        },
        onError: (cause) => {
          finish({ kind: "lost", cause }, () => {
            if (this.stream !== subscription) return;
            this.stream = undefined;
            this.handleStreamLost(cause);
          });
        },
        onComplete: () => {
          const now: StreamEnd = this.host.gone
            ? { kind: "lost", cause: disconnectedError() }
            : { kind: "completed" };
          finish(now, () => {
            if (this.stream !== subscription) return;
            this.stream = undefined;
            if (now.kind === "lost") {
              this.handleStreamLost(now.cause);
              return;
            }
            this.mirror.end("completed");
            this.notify();
          });
        },
        // 连接自己恢复（tRPC 重连并把订阅重发上去）时，补读一份整快照，把断线窗口里漏掉的更新接上
        onConnectionStateChange: (state) => {
          if (!settled || this.stream !== subscription) return;
          if (state.state === "connecting") {
            sawDisconnect = true;
            return;
          }
          if (state.state === "pending" && sawDisconnect) {
            sawDisconnect = false;
            void this.refreshSnapshot(gen);
          }
        },
      },
    );
    await outcome;
    settled = true;

    if (ended === undefined) {
      if (this.disposed || gen !== this.generation) {
        subscription.unsubscribe();
        throw supersededError();
      }
      this.stream = subscription;
      return undefined;
    }
    subscription.unsubscribe();
    if (ended.kind === "lost") return ended.cause;
    return new Error(t("session.subscribeClosed", { id: this.sessionId }));
  }

  private handleStreamLost(cause: unknown): void {
    if (this.disposed) return;
    if (this.host.gone) {
      this.markLost(cause ?? disconnectedError());
      return;
    }
    this.scheduleReattach();
  }

  private markLost(cause: unknown): void {
    if (this.disposed) return;
    this.mirror.end("lost", cause);
    this.notify();
  }

  private scheduleReattach(): void {
    if (this.disposed || this.stream !== undefined) return;
    if (this.reattachingGen === this.generation) return;
    const gen = this.generation;
    this.reattachingGen = gen;
    void this.reattachLoop(gen).finally(() => {
      if (this.reattachingGen === gen) this.reattachingGen = undefined;
    });
  }

  private async reattachLoop(gen: number): Promise<void> {
    let attempt = 0;
    while (!this.disposed && gen === this.generation && this.stream === undefined) {
      const delay = REATTACH_DELAYS_MS[Math.min(attempt, REATTACH_DELAYS_MS.length - 1)]!;
      await this.waitRetry(delay);
      if (this.disposed || gen !== this.generation || this.stream !== undefined) return;
      if (this.host.gone) {
        this.markLost(disconnectedError());
        return;
      }
      try {
        await this.resync(gen);
        if (this.disposed || gen !== this.generation || this.stream !== undefined) return;
        if (this.mirror.ended !== null) return;
      } catch (cause) {
        if (this.disposed || gen !== this.generation) return;
        if (this.host.gone) {
          this.markLost(cause ?? disconnectedError());
          return;
        }
      }
      attempt += 1;
    }
  }

  private async resync(gen: number): Promise<void> {
    let opened: SessionOpenView;
    try {
      opened = (await this.client.session.open.query({
        sessionId: this.sessionId,
      })) as SessionOpenView;
    } catch (cause) {
      if (hostCodeOf(cause) === "session-missing") {
        if (this.disposed || gen !== this.generation) return;
        this.mirror.apply({
          sessionId: this.sessionId,
          update: { sessionUpdate: "_session", session: null },
        });
        this.mirror.end("completed");
        this.notify();
        return;
      }
      throw cause;
    }
    if (this.disposed || gen !== this.generation) return;
    this.mirror.applyOpen(opened);
    this.notify();
    await this.attach(gen);
    if (this.disposed || gen !== this.generation) return;
    // 表单与通知不在 session.open 里：补读失败不挡订阅恢复
    try {
      this.applyForms((await this.client.form.list.query({ sessionId: this.sessionId })).forms);
    } catch {}
    try {
      const { notices } = await this.client.notice.list.query({ sessionId: this.sessionId });
      for (const notice of notices) {
        this.mirror.apply({
          sessionId: this.sessionId,
          update: { sessionUpdate: "_notice", notice },
        });
      }
      this.notify();
    } catch {}
  }

  private async refreshSnapshot(gen: number): Promise<void> {
    try {
      const opened = (await this.client.session.open.query({
        sessionId: this.sessionId,
      })) as SessionOpenView;
      if (this.disposed || gen !== this.generation || this.stream === undefined) return;
      this.mirror.applyOpen(opened);
      this.notify();
    } catch {
      // 连接又断了或会话没在跑：留给下一次重订/恢复时补
    }
  }

  private waitRetry(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const finish = (): void => {
        if (this.retryTimer !== undefined) clearTimeout(this.retryTimer);
        this.retryTimer = undefined;
        if (this.retryWake === finish) this.retryWake = undefined;
        resolve();
      };
      this.retryWake = finish;
      this.retryTimer = setTimeout(finish, ms);
      this.retryTimer.unref?.();
    });
  }

  private cancelRetry(): void {
    this.retryWake?.();
  }

  private replyLanded(): boolean {
    const baseline = this.baseline;
    if (baseline === null) return true;
    if (this.state === null) return false;
    if (this.state === "working") return false;
    const messages = this.mirror.messages;
    if (!messages.some((message) => message.id !== undefined && !baseline.has(message.id))) {
      return false;
    }
    return !messages.some(
      (message) =>
        message.role === AgentNS.Role.Assistant &&
        (message.status === AgentNS.MessageStatus.Pending ||
          message.status === AgentNS.MessageStatus.Writing),
    );
  }

  private nextSignal(): Promise<void> {
    return new Promise<void>((resolve) => {
      const finish = (): void => {
        clearTimeout(timer);
        this.waiters.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, WAIT_RECHECK_MS);
      this.waiters.add(finish);
    });
  }

  private signalAll(): void {
    for (const finish of [...this.waiters]) finish();
  }

  private requireWorkspaceId(): string {
    const workspaceId = this.mirror.session?.workspaceId;
    if (workspaceId === undefined) {
      throw new Error(t("session.goneNoWorkspace", { id: this.sessionId }));
    }
    return workspaceId;
  }

  private applyView(view: SessionView): void {
    this.mirror.apply({
      sessionId: this.sessionId,
      update: { sessionUpdate: "_session", session: view },
    });
    this.notify();
  }

  private applyForms(forms: readonly FormRow[]): void {
    this.mirror.apply({
      sessionId: this.sessionId,
      update: { sessionUpdate: "_form", forms: [...forms] },
    });
    this.notify();
  }

  private notify(): void {
    if (this.disposed) return;
    this.noteHandoffSince();
    this.signalAll();
    this.onUpdate(this.mirror.snapshot());
  }

  // handoffSince 盖在 notify 不盖 dispatch：两处都盖会盖两次，后一次把真正的开始时刻顶掉
  private noteHandoffSince(): void {
    if (!this.mirror.handingOff) {
      this.handoffSinceValue = null;
      return;
    }
    this.handoffSinceValue ??= Date.now();
  }
}

export type WorkspaceReload = Awaited<
  ReturnType<HostHandles["client"]["workspace"]["reload"]["mutate"]>
>;

const WAIT_RECHECK_MS = 500;
const REATTACH_DELAYS_MS = [250, 500, 1_000, 2_000, 4_000, 5_000];

function disconnectedError(): Error {
  return new Error(t("session.disconnected"));
}

function supersededError(): Error {
  return new Error("the session subscription was superseded");
}

// 宿主自己拒的错带着 hostCode；没带的那一种是这条连接出了问题（断了或已被判死）
function hostCodeOf(cause: unknown): string | undefined {
  if (!isTRPCClientError(cause)) return undefined;
  const data: unknown = cause.data;
  if (typeof data !== "object" || data === null) return undefined;
  const code = (data as { hostCode?: unknown }).hostCode;
  return typeof code === "string" ? code : undefined;
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function inboxItemOf(entry: SessionMirrorSnapshot["inbox"][number]): InboxItem {
  const content = entry.content;
  const text =
    typeof content === "string"
      ? content
      : content
          .map((section) => {
            if (section.type === "text") return section.text;
            return section.type === "image" ? "[图片]" : "[文件]";
          })
          .join(" ");
  const collapsed = text.replace(/\s+/g, " ").trim();
  return {
    messageId: entry.messageId,
    createdAt: entry.createdAt,
    priority: entry.priority,
    source: entry.source ?? { kind: "user" },
    preview: collapsed.length > 120 ? `${collapsed.slice(0, 120)}…` : collapsed,
  };
}

function uploadFileOf(image: ImageInput, index: number): UploadFile {
  const slash = image.mime.indexOf("/");
  const ext = slash < 0 ? "png" : image.mime.slice(slash + 1);
  return {
    name: `pasted-${index + 1}.${ext}`,
    mime: image.mime,
    bytes: Buffer.from(image.base64, "base64"),
  };
}

function withAssets(
  content: AgentNS.MessageContent,
  assetIds: readonly string[],
): AgentNS.MessageContent {
  if (assetIds.length === 0) return content;
  const sections: AgentNS.MessageContentSection[] =
    typeof content === "string"
      ? content === ""
        ? []
        : [{ type: "text", text: content }]
      : [...content];
  for (const assetId of assetIds) sections.push({ type: "image", assetId });
  return sections;
}

function assetIdsOf(content: AgentNS.MessageContent): readonly string[] {
  if (typeof content === "string") return [];
  const ids: string[] = [];
  for (const section of content) {
    if (section.type === "image") ids.push(section.assetId);
  }
  return ids;
}

function fileEntryOf(path: string): FileEntry {
  const at = path.lastIndexOf("/");
  return { path, name: at < 0 ? path : path.slice(at + 1), kind: "file" };
}

function carriesUsage(message: AgentNS.Message): boolean {
  return message.usage !== undefined;
}
