/**
 * 一台假宿主：按过程名回答、把每一次调用记下来、按会话推 `session.update` 的片。
 *
 * 为什么还要它（`src/session.test.ts` 那一册走的是**真宿主** + 假端点）：那一册钉的是「协议那一层
 * 一格都不 mock 也对得上」。这一册要钉的是另一件事 —— 这一层发了哪几条过程、什么次序、入参里省掉
 * 了哪一格、来的片落到哪一格，以及那些**只有在特定时刻才会出现的片**：流收了场（`lost`）、一段被
 * 别处删掉（`_session { session: null }`）、起手那两份补读失败。用真宿主要么造不出来（宿主不会按你
 * 的意思说谎），要么得起一次真的模型调用。
 *
 * 说得了谎的部分照宿主的口径做（没有活物的那一段订不上流、`session.open` 认不出那一段就是
 * `not-found`、`session.create` 建出来的那一段没有活物），说不了的部分由用例在 `reply` 里给。
 *
 * 从不：替用例编一个回执 —— 没备好的那一条过程一律抛一句「假宿主没备这一条」，不返回 `undefined`
 *（后者在调用方那边会变成 `Cannot read properties of undefined`，那句话说的是别的事）；也不模拟
 * 重连（流只有「还挂着」与「收场了」两态，`endStream` 就是后者）。
 */
import { ClientError } from "@ai-zen/agents-sdk";
import type { SessionUpdate, SessionUpdateFrame } from "@ai-zen/agents-sdk";

import type { HostHandles, SessionMirrorSnapshot } from "../server-client/index.js";

/** 一段会话的整行（`session.open` 的 `session` 与 `_session` 那一片逐格同形） */
export type FakeSessionRow = NonNullable<SessionMirrorSnapshot["session"]>;

/** 一份等人填的表（`form.list` 的一行与 `_form` 那一片逐格同形） */
export type FakeFormRow = SessionMirrorSnapshot["forms"][number];

/** 一条通知（`notice.list` 的一行与 `_notice` 那一片逐格同形） */
export type FakeNoticeRow = SessionMirrorSnapshot["notices"][number];

/** 一次调用（按发生次序记下来） */
export interface FakeCall {
  readonly procedure: string;
  readonly verb: "query" | "mutate" | "subscribe";
  readonly params: unknown;
}

export interface FakeHostOptions {
  /** 库里预先有哪几段（默认一段 `sess-1`） */
  sessions?: readonly FakeSessionRow[];
  /** 按过程名覆盖缺省回执；回一个 `Error` 就是宿主拒了这一次调用（以它失败） */
  reply?: (procedure: string, params: unknown) => unknown;
  /** `session.create` 建出来的那一段叫什么（默认 `sess-new`） */
  newSessionId?: string;
}

export interface FakeHost {
  /** 交给 `ChatSession.open` / `SessionRegistry` 的那一份 */
  readonly handles: HostHandles;
  readonly calls: readonly FakeCall[];
  /** 只看过程名（按发生次序） */
  procedures(): string[];
  /** 推一片给订了这一段的那一条流（没有谁订着就是一次空操作） */
  emit(sessionId: string, update: SessionUpdate): void;
  /** 让那一条流收场：`lost` 是路断了（`cause` 原样交给 `onEnd`）、`completed` 是对端跑完 */
  endStream(sessionId: string, kind: "lost" | "completed", cause?: unknown): void;
  /** 此刻挂着哪几条流（判「订阅真的解了」） */
  streams(): string[];
  /** 宿主那边此刻那一段的行 */
  row(sessionId: string): FakeSessionRow | undefined;
  /** 换掉/加一行（用例改一格，下一次 `session.open` 就读回来） */
  putRow(row: FakeSessionRow): void;
}

/** 一段会话的行（`session.open` / `_session` 逐格同形），用例按需改几格 */
export function sessionRow(id = "sess-1", overrides: Partial<FakeSessionRow> = {}): FakeSessionRow {
  return {
    id,
    sessionId: id,
    workspaceId: "ws-1",
    name: "会话一",
    nameSource: "default",
    pinned: false,
    agentId: "default",
    modelId: "test-model",
    thinkingLevel: null,
    lineage: null,
    // 时间一律 epoch 毫秒（宿主的口径）
    createdAt: Date.parse("2026-01-01T00:00:00.000Z"),
    updatedAt: Date.parse("2026-01-01T00:00:00.000Z"),
    ext: {},
    // 交接那一模块认领的三格（`sessionWireRowSchema` 抬到顶格的那几格）
    autoHandoff: false,
    handoffThreshold: null,
    guardThreshold: null,
    alive: true,
    state: "idle",
    queued: 0,
    inputPaused: false,
    outputPaused: false,
    handingOff: false,
    ...overrides,
  };
}

/** 一份等人填的表：一个单选枚举字段 */
export function formRow(id = "q-1", message = "要交接吗？", sessionId = "sess-1"): FakeFormRow {
  return {
    id,
    sessionId,
    message,
    requestedSchema: {
      type: "object",
      properties: { mode: { type: "string", enum: ["self"], enumNames: ["自交接"] } },
      required: ["mode"],
    },
    blocking: true,
    createdAt: Date.parse("2026-01-01T00:00:00.000Z"),
  };
}

/**
 * 一条通知。
 *
 * `sessionId` 三档都得造得出来：`undefined` 是今天线上那一档（「这一格不出现」= 全局的），`null` 是
 * 旧版那一档（同样是全局的），一个 id 就是挂在某一段名下。
 */
export function noticeRow(
  id = "n-1",
  sessionId?: string | null,
  message = `通知 ${id}`,
  level: FakeNoticeRow["level"] = "info",
): FakeNoticeRow {
  const row: FakeNoticeRow = {
    id,
    level,
    code: "notice.test",
    message,
    durationMs: null,
    createdAt: Date.parse("2026-01-01T00:00:00.000Z"),
  };
  return sessionId === undefined ? row : { ...row, sessionId };
}

/** 一条挂着的 `session.update` 流 */
interface FakeStream {
  readonly onFrame: (frame: SessionUpdateFrame) => void;
  readonly onEnd: (end: unknown) => void;
  stopped: boolean;
}

export function fakeHost(options: FakeHostOptions = {}): FakeHost {
  const calls: FakeCall[] = [];
  const rows = new Map<string, FakeSessionRow>();
  for (const row of options.sessions ?? [sessionRow()]) rows.set(row.id, row);
  const streams = new Map<string, FakeStream>();

  /** 记一次调用，再按「用例给的 → 缺省 → 没备」三档次序回答 */
  const answer = async (procedure: string, verb: FakeCall["verb"], params: unknown) => {
    calls.push({ procedure, verb, params });
    const fromTest = options.reply?.(procedure, params);
    if (fromTest !== undefined) {
      if (fromTest instanceof Error) throw fromTest;
      return fromTest;
    }
    const answer = await defaultAnswer(procedure, params);
    if (answer === undefined) {
      throw new Error(`假宿主没备「${procedure}」这一条：在 fakeHost 的 reply 里给它一个回执`);
    }
    return answer;
  };

  const defaultAnswer = async (procedure: string, params: unknown): Promise<unknown> => {
    switch (procedure) {
      // 库里那几行按插入次序交回去（宿主那一条的排序是「置顶优先 + 最后动过倒序」，这一台假宿主
      // 不排 —— 次序本身就是用例写进去的那一份；要给别的次序就在 `reply` 里给）
      case "session.list": {
        const { workspaceId } = params as { workspaceId?: string };
        return {
          sessions: [...rows.values()].filter(
            (row) => workspaceId === undefined || row.workspaceId === workspaceId,
          ),
        };
      }
      case "session.open": {
        const { sessionId } = params as { sessionId: string };
        const row = rows.get(sessionId);
        if (row === undefined) {
          throw new ClientError("not-found", "session-missing", `会话「${sessionId}」不在库里`);
        }
        // 三格与宿主那一条逐格同形：整行、消息、排队区（两份起手都空）
        return { session: row, messages: [], inbox: [] };
      }
      case "session.create": {
        const { workspaceId, agentId } = params as { workspaceId: string; agentId?: string };
        const id = options.newSessionId ?? "sess-new";
        // 建行只建行：不叫醒、不投递（所以 `alive: false`，活物那三格不出现）
        const row = sessionRow(id, {
          workspaceId,
          agentId: agentId ?? "default",
          alive: false,
          state: undefined,
          queued: 0,
          inputPaused: undefined,
          outputPaused: undefined,
        });
        rows.set(id, row);
        return { session: row };
      }
      case "session.wake": {
        const { sessionId } = params as { sessionId: string };
        const row = rows.get(sessionId);
        if (row !== undefined) {
          rows.set(sessionId, {
            ...row,
            alive: true,
            state: "idle",
            queued: 0,
            inputPaused: false,
            outputPaused: false,
          });
        }
        return { sessionId, alive: true };
      }
      case "session.push": {
        const { sessionId } = params as { sessionId: string };
        return { sessionId, messageId: `${sessionId}-u-new` };
      }
      case "form.list":
        return [];
      case "notice.list":
        return { notices: [] };
      case "notice.delete":
        return { changed: true };
      case "notice.clear":
        return {};
      case "workspace.list":
        return [];
      default:
        return undefined;
    }
  };

  /** 一条过程的调用口：三个动词都摆着（拿错动词那一格由过程表在类型上拦，用例不会走到这里） */
  const callerOf = (procedure: string) => ({
    kind: "query",
    query: (params: unknown) => answer(procedure, "query", params),
    mutate: (params: unknown) => answer(procedure, "mutate", params),
    subscribe: async (
      params: unknown,
      onFrame: (frame: SessionUpdateFrame) => void,
      onEnd?: (end: unknown) => void,
    ) => {
      calls.push({ procedure, verb: "subscribe", params });
      const fromTest = options.reply?.(procedure, params);
      if (fromTest instanceof Error) throw fromTest;
      const { sessionId } = params as { sessionId: string };
      const row = rows.get(sessionId);
      const end = onEnd ?? (() => {});
      // 没有活物（或者没有这一段）那一段：宿主那一条订阅第一行就是 `runningSession`，订不上就收场。
      // 这一格就是「打开一段没唤醒的会话」必然撞上的那一支 —— `ChatSession.attach` 的「先 wake 再订」靠它
      if (row === undefined || !row.alive) {
        const stopped = { stopped: false };
        queueMicrotask(() => {
          if (stopped.stopped) return;
          end({
            kind: "lost",
            cause: new ClientError(
              "not-found",
              "session-missing",
              `会话「${sessionId}」没有运行中的执行体`,
            ),
          });
        });
        return {
          settled: Promise.resolve(),
          stop: () => {
            stopped.stopped = true;
          },
        };
      }
      const stream: FakeStream = { onFrame, onEnd: end, stopped: false };
      streams.set(sessionId, stream);
      // 挂上来的第一片总是状态那一格（宿主那一侧无条件发）：`tryAttach` 靠它判「这一条到底挂上了没有」
      queueMicrotask(() => {
        if (stream.stopped) return;
        onFrame({
          sessionId,
          update: { sessionUpdate: "state_update", state: wireStateOf(row) },
        });
      });
      return {
        settled: Promise.resolve(),
        // 自己停的那一次不叫 `onEnd`（与 SDK 那一侧同一口径）
        stop: () => {
          stream.stopped = true;
          if (streams.get(sessionId) === stream) streams.delete(sessionId);
        },
      };
    },
  });

  /**
   * 过程名这一层是一张 `Proxy`：任何名字都拿得到一个调用口，而**没备好的那一条**在调用的时候说清楚
   * 是哪一条（`api["session.push"]` 抄错一个字母在这里就是一句「假宿主没备」，不是 `undefined.mutate`）。
   */
  const api = new Proxy(Object.create(null) as Record<string, unknown>, {
    get(_target, property: string) {
      return callerOf(property);
    },
  });

  return {
    // `api` 之外的几格（`url` / `paths` / `connection` / `close`）这一层一个都不读：
    // `ChatSession.open` 只拿 `host.api`
    handles: { api } as unknown as HostHandles,
    calls,
    procedures: () => calls.map((call) => call.procedure),
    emit: (sessionId, update) => {
      const stream = streams.get(sessionId);
      if (stream === undefined || stream.stopped) return;
      stream.onFrame({ sessionId, update });
    },
    endStream: (sessionId, kind, cause) => {
      const stream = streams.get(sessionId);
      if (stream === undefined || stream.stopped) return;
      stream.stopped = true;
      streams.delete(sessionId);
      stream.onEnd(kind === "lost" ? { kind, cause } : { kind });
    },
    streams: () => [...streams.keys()],
    row: (sessionId) => rows.get(sessionId),
    putRow: (row) => void rows.set(row.id, row),
  };
}

/** 行上那一格（内核那三档）换成线上那一格的名字：`working` 在流上叫 `running` */
function wireStateOf(row: FakeSessionRow): "running" | "pending" | "idle" {
  if (row.state === "working") return "running";
  if (row.state === "pending") return "pending";
  return "idle";
}
