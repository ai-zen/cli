import { ClientError } from "@ai-zen/agents-sdk";
import type { SessionUpdate, SessionUpdateFrame } from "@ai-zen/agents-sdk";

import type { HostHandles, SessionMirrorSnapshot } from "../server-client/index.js";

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
  newSessionId?: string;
}

export interface FakeHost {
  readonly handles: HostHandles;
  readonly calls: readonly FakeCall[];
  procedures(): string[];
  emit(sessionId: string, update: SessionUpdate): void;
  endStream(sessionId: string, kind: "lost" | "completed", cause?: unknown): void;
  streams(): string[];
  row(sessionId: string): FakeSessionRow | undefined;
  putRow(row: FakeSessionRow): void;
}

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
    createdAt: Date.parse("2026-01-01T00:00:00.000Z"),
    updatedAt: Date.parse("2026-01-01T00:00:00.000Z"),
    ext: {},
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

  const answer = async (procedure: string, verb: FakeCall["verb"], params: unknown) => {
    calls.push({ procedure, verb, params });
    const fromTest = options.reply?.(procedure, params);
    if (fromTest !== undefined) {
      if (fromTest instanceof Error) throw fromTest;
      return fromTest;
    }
    const answer = await defaultAnswer(procedure, params);
    if (answer === undefined) {
      throw new Error(`假宿主没备「${procedure}」这条过程：在 fakeHost 的 reply 里给它一个回执`);
    }
    return answer;
  };

  const defaultAnswer = async (procedure: string, params: unknown): Promise<unknown> => {
    switch (procedure) {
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
        return { session: row, messages: [], inbox: [] };
      }
      case "session.create": {
        const { workspaceId, agentId } = params as { workspaceId: string; agentId?: string };
        const id = options.newSessionId ?? "sess-new";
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

  const callerOf = (procedure: string) => ({
    kind: "query",
    query: (params: unknown) => answer(procedure, "query", params),
    mutate: (params: unknown) => answer(procedure, "mutate", params),
    subscribe: (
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
      if (row === undefined || !row.alive) {
        let stopped = false;
        queueMicrotask(() => {
          if (stopped) return;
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
          get ended(): boolean {
            return stopped;
          },
          stop: () => {
            stopped = true;
          },
        };
      }
      const stream: FakeStream = { onFrame, onEnd: end, stopped: false };
      streams.set(sessionId, stream);
      queueMicrotask(() => {
        if (stream.stopped) return;
        onFrame({
          sessionId,
          update: { sessionUpdate: "state_update", state: wireStateOf(row) },
        });
      });
      return {
        settled: Promise.resolve(),
        get ended(): boolean {
          return stream.stopped;
        },
        stop: () => {
          stream.stopped = true;
          if (streams.get(sessionId) === stream) streams.delete(sessionId);
        },
      };
    },
  });

  const api = new Proxy(Object.create(null) as Record<string, unknown>, {
    get(_target, property: string) {
      return callerOf(property);
    },
  });

  return {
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

function wireStateOf(row: FakeSessionRow): "running" | "pending" | "idle" {
  if (row.state === "working") return "running";
  if (row.state === "pending") return "pending";
  return "idle";
}
