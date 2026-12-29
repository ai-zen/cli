import { rememberFailure } from "./failure-ledger.js";
import { t } from "./i18n/index.js";

const MAX_CAUSES = 5;

const SECRET_RULES: readonly (readonly [RegExp, string])[] = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer ***"],
  [/\bsk-[A-Za-z0-9_-]{8,}/g, "sk-***"],
];

export function redactSecrets(text: string, known?: string): string {
  let out = text;
  const token = known?.trim();
  if (token) out = out.split(token).join("***");
  for (const [pattern, replacement] of SECRET_RULES) out = out.replace(pattern, replacement);
  return out;
}

interface FailureFacts {
  readonly message: string;
  readonly hostCode: string | null;
  readonly hostCategory: string | null;
  readonly path: string | null;
  readonly errorName: string | null;
  readonly original: string | null;
  readonly issues: readonly string[];
  readonly causes: readonly string[];
}

export interface Failure extends FailureFacts {
  readonly text: string;
}

export function failureOf(error: unknown): Failure {
  const facts = frameOf(error) ?? plainFacts(error);
  return { ...facts, text: redactSecrets(sentenceOf(facts)) };
}

export function failureText(error: unknown): string {
  const failure = failureOf(error);
  rememberFailure(failure);
  return failure.text;
}

export function failureLogText(error: unknown): string {
  return sentenceOf(failureOf(error));
}

export function screenFailure(failure: Failure): Failure {
  return {
    ...failure,
    message: redactSecrets(failure.message),
    original: failure.original === null ? null : redactSecrets(failure.original),
    issues: failure.issues.map((issue) => redactSecrets(issue)),
    causes: failure.causes.map((cause) => redactSecrets(cause)),
  };
}

export function failureLines(failure: Failure): string[] {
  const shown = screenFailure(failure);
  const lines = [t("cmd.error.sentence", { text: shown.text })];
  if (shown.hostCategory !== null) {
    lines.push(t("cmd.error.hostCode", { code: shown.hostCategory }));
  }
  if (shown.path !== null) lines.push(t("cmd.error.path", { path: shown.path }));
  if (shown.errorName !== null) lines.push(t("cmd.error.errorName", { name: shown.errorName }));
  if (shown.original !== null) lines.push(t("cmd.error.original", { text: shown.original }));
  shown.issues.forEach((issue, index) => {
    lines.push(t("cmd.error.issue", { index: index + 1, text: issue }));
  });
  shown.causes.forEach((cause, index) => {
    lines.push(t("cmd.error.cause", { index: index + 1, text: cause }));
  });
  return lines;
}

function sentenceOf(facts: FailureFacts): string {
  const head = [facts.hostCode === null ? null : `[${facts.hostCode}]`, facts.path]
    .filter((part): part is string => part !== null && part !== "")
    .join(" ");
  const body = [facts.message, ...facts.causes]
    .filter((part, index, all) => part !== "" && part !== all[index - 1])
    .join(" ← ");
  return head === "" ? body : `${head}：${body}`;
}

function frameOf(error: unknown): FailureFacts | null {
  const frame = recordOf(error);
  if (frame === null) return null;
  const message = textOf(frame["message"]);
  const data = recordOf(frame["data"]);
  if (message === null || data === null) return null;
  const hostCode = textOf(data["hostCode"]);
  if (hostCode === null) return null;
  return {
    message,
    hostCode,
    hostCategory: textOf(data["hostCategory"]),
    path: textOf(data["path"]),
    errorName: textOf(data["errorName"]),
    original: textOf(data["original"]),
    issues: listOf(data["issues"]),
    causes: causesOf(error),
  };
}

function plainFacts(error: unknown): FailureFacts {
  const record = recordOf(error);
  const raw = record === null ? null : textOf(record["message"]);
  const cause = record?.["cause"];
  const uninformative = raw === null || raw === "Unknown error";
  const message =
    uninformative && cause !== undefined && cause !== null
      ? describeUnknown(cause)
      : (raw ?? describeUnknown(error));
  return {
    message,
    hostCode: null,
    hostCategory: null,
    path: null,
    errorName: null,
    original: null,
    issues: [],
    causes: causesOf(error),
  };
}

// tRPC 拿非 Error 当 cause（比如 ws 的 close 事件）时只会造一句「Unknown error」；把那个对象里有用的字段挑出来，别让它落成 [object Object]
function describeUnknown(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.message !== "" ? value.message : value.name;
  const record = recordOf(value);
  if (record === null) return String(value);
  const parts = ["message", "description", "type", "name", "code", "reason"]
    .map((key) => scalarOf(record[key]))
    .filter((part): part is string => part !== null);
  if (parts.some((part) => !/^\d+$/.test(part))) return parts.join(" ");
  const code = scalarOf(record["code"]);
  if (code !== null) return `WebSocket closed (code ${code})`;
  try {
    const json = JSON.stringify(value);
    return json === undefined || json === "{}" ? String(value) : json;
  } catch {
    return String(value);
  }
}

function scalarOf(value: unknown): string | null {
  if (typeof value === "string") return value.trim() === "" ? null : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof Uint8Array)
    return value.length === 0 ? null : Buffer.from(value).toString("utf8");
  return null;
}

function causesOf(error: unknown): string[] {
  const out: string[] = [];
  let current = recordOf(error)?.["cause"];
  while (current !== undefined && current !== null && out.length < MAX_CAUSES) {
    const message = describeUnknown(current);
    if (message !== "") out.push(message);
    current = recordOf(current)?.["cause"];
  }
  return out;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function textOf(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function listOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const text = typeof item === "string" ? item : String(item);
    if (text !== "") out.push(text);
  }
  return out;
}
