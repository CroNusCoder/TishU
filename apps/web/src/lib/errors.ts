import { ApiError } from "@tishu/shared";

// Step 2.13: one way to say what went wrong. The server's plain words when it gave some, otherwise the screen's own
// sentence, and the request id so a person can quote it and the logs show what happened.

/** What to show: the server's message for this error, or `fallback` when there is none (offline, say). */
export function errorText(error: unknown, fallback: string): string {
  if (error instanceof ApiError && error.detail) return error.detail;
  return fallback;
}

/** The request id to quote, when the server gave one. */
export function errorReference(error: unknown): string | null {
  return error instanceof ApiError ? error.requestId : null;
}
