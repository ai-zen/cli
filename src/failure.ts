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

export interface FailureFacts {
  readonly message: string;
  readonly hostCode: string | null;
  /**
   * 宿主自报的那一类（`not-found` / `auth` / `busy` 七档）。
   *
   * 为什么不从 `hostCode` 反推：八个业务码落到七个 tRPC 码上，`busy` 与 `conflict`、
   * `not_available` 与 `not_found` 各自归一，反推出来的分类会把两件事说成一件。
   */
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
  const code = textOf(data["code"]);
  if (hostCode === null && code === null) return null;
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
  return {
    message: (record === null ? null : textOf(record["message"])) ?? String(error),
    hostCode: null,
    hostCategory: null,
    path: null,
    errorName: null,
    original: null,
    issues: [],
    causes: causesOf(error),
  };
}

function causesOf(error: unknown): string[] {
  const out: string[] = [];
  let current = recordOf(error)?.["cause"];
  while (current !== undefined && current !== null && out.length < MAX_CAUSES) {
    const record = recordOf(current);
    const message = (record === null ? null : textOf(record["message"])) ?? String(current);
    if (message !== "") out.push(message);
    current = record?.["cause"];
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
