import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { z } from "zod";

export const apiError = (
  status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 426 | 429 | 503,
  error: string,
) =>
  new HTTPException(status, {
    res: new Response(JSON.stringify({ error }), {
      status,
      headers: { "content-type": "application/json" },
    }),
  });

/** Parses and validates a JSON body. Invalid input is always a 400 with no detail about the rule it broke. */
export async function parseJson<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw apiError(400, "bad_json");
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw apiError(400, "bad_request");
  return parsed.data;
}

/** Parses and validates a query string, with the same rule as `parseJson`. */
export function parseQuery<T extends z.ZodType>(c: Context, schema: T): z.output<T> {
  const parsed = schema.safeParse(c.req.query());
  if (!parsed.success) throw apiError(400, "bad_request");
  return parsed.data;
}

/**
 * What to log for an unexpected error. Drizzle puts query parameters in its message, which can include hashes and
 * personal details, so log the underlying cause instead.
 */
export function describeError(error: Error) {
  return error.cause instanceof Error ? error.cause.message : error.name;
}

/** The message of an error and the errors inside it, as D1 wraps the SQLite one. */
function describeCause(error: Error): string {
  const cause = error.cause instanceof Error ? ` ${describeCause(error.cause)}` : "";
  return `${error.message}${cause}`;
}

/** A write lost a race to a unique index: someone else got there first. */
export const isUniqueViolation = (error: unknown) =>
  error instanceof Error && /UNIQUE|PRIMARY KEY/i.test(describeCause(error));
