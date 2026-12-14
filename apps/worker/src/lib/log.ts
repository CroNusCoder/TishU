import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Step 1.04: every log line is one JSON object with the request id, so Workers Logs can find all the lines for one
 * request. Only short, safe values are logged: never tokens, full emails or anything a person wrote.
 */

type Scope = { requestId: string };

const scope = new AsyncLocalStorage<Scope>();

/** A short random id, safe to show people as a reference ("ref 7f3k9q2a"). */
export function newRequestId() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (byte) => (byte % 36).toString(36)).join("");
}

/** Runs `work` with `requestId` available to every log line and error reply inside it, including awaited work. */
export function withRequestId<T>(requestId: string, work: () => T): T {
  return scope.run({ requestId }, work);
}

export function currentRequestId(): string | undefined {
  return scope.getStore()?.requestId;
}

/** Values a log line may carry. Strings are cut to 120 characters and have anything that looks like an email masked. */
export type LogFields = Record<string, string | number | boolean | null | undefined>;

const EMAIL = /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
// Long runs of letters and digits look like tokens, keys or hashes.
const TOKEN = /[A-Za-z0-9_-]{32,}/g;

export function scrub(value: string) {
  return value.replace(EMAIL, "$1***@$2").replace(TOKEN, "[redacted]").slice(0, 120);
}

function write(level: "info" | "warn" | "error", message: string, fields: LogFields = {}) {
  const line: Record<string, unknown> = { level, message: scrub(message) };
  const requestId = currentRequestId();
  if (requestId) line.requestId = requestId;
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    line[key] = typeof value === "string" ? scrub(value) : value;
  }
  const text = JSON.stringify(line);
  if (level === "error") console.error(text);
  else if (level === "warn") console.warn(text);
  else console.log(text);
}

export const log = {
  info: (message: string, fields?: LogFields) => write("info", message, fields),
  warn: (message: string, fields?: LogFields) => write("warn", message, fields),
  error: (message: string, fields?: LogFields) => write("error", message, fields),
};
