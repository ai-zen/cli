import { hostApiRouter } from "@ai-zen/agents-sdk";

export type FakeVerb = "query" | "mutate" | "subscribe";

export interface FakeCall {
  readonly procedure: string;
  readonly verb: FakeVerb;
  readonly input: unknown;
}

/** 每条过程挂哪个动词：照真路由表来，叶子才只长它自己的那一个。 */
export function verbsOf(
  record: unknown = hostApiRouter._def.record,
): ReadonlyMap<string, FakeVerb> {
  const out = new Map<string, FakeVerb>();
  const walk = (node: unknown, prefix: string): void => {
    // 过程本身是可调用的对象（typeof "function"）
    if (node === null || (typeof node !== "object" && typeof node !== "function")) return;
    const kind = (node as { _def?: { type?: unknown } })._def?.type;
    if (kind === "query" || kind === "mutation" || kind === "subscription") {
      out.set(prefix, kind === "query" ? "query" : kind === "mutation" ? "mutate" : "subscribe");
      return;
    }
    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      walk(child, prefix === "" ? key : `${prefix}.${key}`);
    }
  };
  walk(record, "");
  return out;
}

/**
 * 假 client：按路由表嵌出 `client.session.history.query(...)` 这条属性链，调用记进 `calls`。
 * `answer` 拿到的是点串过程名与动词，回什么都照原样交回。
 */
export function fakeClient(
  answer: (procedure: string, verb: FakeVerb, input: unknown) => unknown,
): {
  readonly client: unknown;
  readonly calls: readonly FakeCall[];
} {
  const calls: FakeCall[] = [];
  const verbs = verbsOf();

  const send = (procedure: string, verb: FakeVerb, input: unknown): unknown => {
    calls.push({ procedure, verb, input });
    return answer(procedure, verb, input);
  };

  const nodeOf = (segments: readonly string[]): unknown =>
    new Proxy(Object.create(null) as Record<string, unknown>, {
      get(_target, property) {
        if (typeof property !== "string") return undefined;
        const path = [...segments, property];
        const verb = verbs.get(path.join("."));
        if (verb === undefined) return nodeOf(path);
        return verb === "query"
          ? { query: (input?: unknown) => send(path.join("."), "query", input) }
          : verb === "mutate"
            ? { mutate: (input?: unknown) => send(path.join("."), "mutate", input) }
            : {
                subscribe: () => {
                  throw new Error(
                    `the fake client does not subscribe to streams: ${path.join(".")}`,
                  );
                },
              };
      },
    });

  return { client: nodeOf([]), calls };
}
