import type { SessionUpdate, SessionUpdateFrame } from "@ai-zen/agents-sdk";

import type { HostHandles, SessionMirrorSnapshot } from "../server-client/index.js";
import { verbsOf } from "./fake-client.js";
import { hostError } from "./host-error.js";

export type FakeSessionRow = NonNullable<SessionMirrorSnapshot["session"]>;

export type FakeFormRow = SessionMirrorSnapshot["forms"][number];

export type FakeNoticeRow = SessionMirrorSnapshot["notices"][number];

interface FakeCall {
  readonly procedure: string;
  readonly verb: "query" | "mutate" | "subscribe";
  readonly params: unknown;
}

interface FakeHostOptions {
  sessions?: readonly FakeSessionRow[];
  reply?: (procedure: string, params: unknown) => unknown;
  new_session_id?: string;
}

export interface FakeHost {
  readonly handles: HostHandles;
  readonly calls: readonly FakeCall[];
  procedures(): string[];
  emit(session_id: string, update: SessionUpdate): void;
  endStream(session_id: string, kind: "lost" | "completed", cause?: unknown): void;
  setGone(gone: boolean): void;
  streams(): string[];
  row(session_id: string): FakeSessionRow | undefined;
  putRow(row: FakeSessionRow): void;
}

export function sessionRow(id = "sess-1", overrides: Partial<FakeSessionRow> = {}): FakeSessionRow {
  return {
    id,
    workspace_id: "ws-1",
    name: "会话一",
    name_source: "default",
    pinned: false,
    agent_id: "default",
    model_id: "test-model",
    reasoning_level: null,
    lineage: null,
    created_at: Date.parse("2026-01-01T00:00:00.000Z"),
    updated_at: Date.parse("2026-01-01T00:00:00.000Z"),
    ext: {},
    auto_handoff: "smart",
    handoff_threshold: null,
    guard_threshold: null,
    alive: true,
    state: "idle",
    queued: 0,
    input_paused: false,
    output_paused: false,
    handing_off: false,
    attended: false,
    ...overrides,
  };
}

export function formRow(id = "q-1", message = "要交接吗？", session_id = "sess-1"): FakeFormRow {
  return {
    id,
    session_id,
    message,
    requestedSchema: {
      type: "object",
      properties: { mode: { type: "string", enum: ["self"], enumNames: ["自交接"] } },
      required: ["mode"],
    },
    blocking: true,
    created_at: Date.parse("2026-01-01T00:00:00.000Z"),
  };
}

export function noticeRow(
  id = "n-1",
  session_id?: string | null,
  message = `通知 ${id}`,
  level: FakeNoticeRow["level"] = "info",
): FakeNoticeRow {
  const row: FakeNoticeRow = {
    id,
    level,
    code: "notice.test",
    message,
    duration_ms: null,
    created_at: Date.parse("2026-01-01T00:00:00.000Z"),
  };
  return session_id === undefined ? row : { ...row, session_id };
}

// 每条过程挂哪个动词：照真路由表来，叶子才只长它自己的那一个。
const VERB_OF = verbsOf();

interface SubscriptionObserver {
  onData?: (frame: SessionUpdateFrame) => void;
  onError?: (cause: unknown) => void;
  onComplete?: () => void;
  onStarted?: () => void;
}

interface FakeStream {
  readonly onFrame: (frame: SessionUpdateFrame) => void;
  readonly end: (kind: "lost" | "completed", cause?: unknown) => void;
  stopped: boolean;
}

export function fakeHost(options: FakeHostOptions = {}): FakeHost {
  const calls: FakeCall[] = [];
  const rows = new Map<string, FakeSessionRow>();
  for (const row of options.sessions ?? [sessionRow()]) rows.set(row.id, row);
  const streams = new Map<string, FakeStream>();

  const answer = async (procedure: string, verb: FakeCall["verb"], params: unknown) => {
    calls.push({ procedure, verb, params });
    const fromTest = options.reply?.(procedure, params);
    if (fromTest !== undefined) {
      if (fromTest instanceof Error) throw fromTest;
      return fromTest;
    }
    const answer = await defaultAnswer(procedure, params);
    if (answer === undefined) {
      throw new Error(
        `the fake host has no reply prepared for procedure "${procedure}": give it one in fakeHost's reply`,
      );
    }
    return answer;
  };

  const defaultAnswer = async (procedure: string, params: unknown): Promise<unknown> => {
    switch (procedure) {
      case "session.list": {
        const { workspace_id } = params as { workspace_id?: string };
        return {
          sessions: [...rows.values()].filter(
            (row) => workspace_id === undefined || row.workspace_id === workspace_id,
          ),
        };
      }
      case "session.open": {
        const { session_id } = params as { session_id: string };
        const row = rows.get(session_id);
        if (row === undefined) {
          throw hostError(`会话「${session_id}」不在库里`, "session-missing", "not-found");
        }
        return { session: row, messages: [], inbox: [] };
      }
      case "session.create": {
        const { workspace_id, agent_id } = params as { workspace_id: string; agent_id?: string };
        const id = options.new_session_id ?? "sess-new";
        const row = sessionRow(id, {
          workspace_id,
          agent_id: agent_id ?? "default",
          alive: false,
          state: undefined,
          queued: 0,
          input_paused: undefined,
          output_paused: undefined,
        });
        rows.set(id, row);
        return { session: row };
      }
      case "session.wake": {
        const { session_id } = params as { session_id: string };
        const row = rows.get(session_id);
        if (row === undefined) {
          throw hostError(`会话「${session_id}」不在库里`, "session-missing", "not-found");
        }
        const next: FakeSessionRow = {
          ...row,
          alive: true,
          state: "idle",
          queued: 0,
          input_paused: false,
          output_paused: false,
        };
        rows.set(session_id, next);
        return { session: next };
      }
      case "session.push": {
        const { session_id } = params as { session_id: string };
        return { session_id, message_id: `${session_id}-u-new` };
      }
      case "session.attend": {
        const { session_id, attended } = params as { session_id: string; attended: boolean };
        const row = rows.get(session_id);
        if (row === undefined) {
          throw hostError(`会话「${session_id}」不在库里`, "session-missing", "not-found");
        }
        const next: FakeSessionRow = { ...row, attended };
        rows.set(session_id, next);
        return { session: next };
      }
      case "form.list":
        return { forms: [] };
      case "notice.list":
        return { notices: [] };
      case "notice.delete":
        return { changed: true };
      case "notice.clear":
        return { cleared: 0 };
      case "workspace.list":
        return { workspaces: [] };
      default:
        return undefined;
    }
  };

  const subscribeTo = (
    procedure: string,
    params: unknown,
    observer: SubscriptionObserver,
  ): { unsubscribe(): void } => {
    calls.push({ procedure, verb: "subscribe", params });
    const fromTest = options.reply?.(procedure, params);
    if (fromTest instanceof Error) throw fromTest;
    const { session_id } = params as { session_id: string };
    const row = rows.get(session_id);
    const onFrame = observer.onData ?? (() => {});
    const onError = observer.onError ?? (() => {});
    const onComplete = observer.onComplete ?? (() => {});

    if (row === undefined || !row.alive) {
      let stopped = false;
      // 被拒的流要在收到错误时才判得出：受理之后当场出错，不出第一片
      queueMicrotask(() => {
        if (stopped) return;
        onError(
          hostError(`会话「${session_id}」没有运行中的执行体`, "session-missing", "not-found"),
        );
      });
      return {
        unsubscribe: () => {
          stopped = true;
        },
      };
    }

    const stream: FakeStream = {
      onFrame,
      end: (kind, cause) => {
        if (kind === "completed") onComplete();
        else onError(cause ?? hostError("流的连接断了", "internal", "internal"));
      },
      stopped: false,
    };
    streams.set(session_id, stream);
    queueMicrotask(() => {
      if (stream.stopped) return;
      observer.onStarted?.();
      onFrame({
        session_id,
        update: { sessionUpdate: "state_update", state: row.state ?? "idle" },
      });
    });
    return {
      unsubscribe: () => {
        stream.stopped = true;
        if (streams.get(session_id) === stream) streams.delete(session_id);
      },
    };
  };

  const nodeOf = (segments: readonly string[]): unknown =>
    new Proxy(Object.create(null) as Record<string, unknown>, {
      get(_target, property) {
        if (typeof property !== "string") return undefined;
        return leafOf([...segments, property]);
      },
    });

  const leafOf = (segments: readonly string[]): unknown => {
    const procedure = segments.join(".");
    const verb = VERB_OF.get(procedure);
    if (verb === undefined) return nodeOf(segments);
    if (verb === "subscribe") {
      return {
        subscribe: (params: unknown, observer: SubscriptionObserver) =>
          subscribeTo(procedure, params, observer),
      };
    }
    return verb === "query"
      ? { query: (params?: unknown) => answer(procedure, "query", params) }
      : { mutate: (params?: unknown) => answer(procedure, "mutate", params) };
  };

  let gone = false;
  return {
    handles: {
      client: nodeOf([]),
      get gone(): boolean {
        return gone;
      },
    } as unknown as HostHandles,
    calls,
    procedures: () => calls.map((call) => call.procedure),
    emit: (session_id, update) => {
      const stream = streams.get(session_id);
      if (stream === undefined || stream.stopped) return;
      stream.onFrame({ session_id, update });
    },
    endStream: (session_id, kind, cause) => {
      const stream = streams.get(session_id);
      if (stream === undefined || stream.stopped) return;
      stream.stopped = true;
      streams.delete(session_id);
      stream.end(kind, cause);
    },
    setGone: (value) => {
      gone = value;
    },
    streams: () => [...streams.keys()],
    row: (session_id) => rows.get(session_id),
    putRow: (row) => void rows.set(row.id, row),
  };
}
