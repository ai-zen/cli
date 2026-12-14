import type { Failure } from "./failure.js";

const MAX_FAILURES = 8;

const recent: Failure[] = [];

export function rememberFailure(failure: Failure): void {
  recent.unshift(failure);
  if (recent.length > MAX_FAILURES) recent.length = MAX_FAILURES;
}

export function recentFailures(): readonly Failure[] {
  return [...recent];
}

export function forgetFailures(): void {
  recent.length = 0;
}
