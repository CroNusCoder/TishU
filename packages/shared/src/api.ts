import type { z } from "zod";

// Takes `fetch` as an argument: this package has no DOM types, so the phone app can use it later.
type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** What went wrong in plain words, from the server, for showing to people. */
    readonly detail: string | null = null,
    /** The server's request id, so a person can quote it and the logs show what happened. */
    readonly requestId: string | null = null,
  ) {
    super(`API error ${status}: ${code}`);
  }
}

function field(body: unknown, key: string) {
  if (typeof body !== "object" || body === null || !(key in body)) return null;
  const value = (body as Record<string, unknown>)[key];
  return typeof value === "string" ? value : null;
}

export function createApiClient(fetchFn: FetchLike, baseUrl = "") {
  async function send<T extends z.ZodType>(
    schema: T,
    path: string,
    init?: { method: string; body?: unknown },
  ): Promise<z.output<T>> {
    const res = await fetchFn(baseUrl + path, {
      method: init?.method ?? "GET",
      ...(init && { headers: { "content-type": "application/json" } }),
      ...(init && { body: JSON.stringify(init.body ?? {}) }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      throw new ApiError(
        res.status,
        field(body, "error") ?? "unknown",
        field(body, "message"),
        field(body, "requestId"),
      );
    }
    return schema.parse(body);
  }

  return {
    get: <T extends z.ZodType>(schema: T, path: string) => send(schema, path),
    post: <T extends z.ZodType>(schema: T, path: string, body?: unknown) =>
      send(schema, path, { method: "POST", body }),
    patch: <T extends z.ZodType>(schema: T, path: string, body?: unknown) =>
      send(schema, path, { method: "PATCH", body }),
    put: <T extends z.ZodType>(schema: T, path: string, body?: unknown) =>
      send(schema, path, { method: "PUT", body }),
    delete: <T extends z.ZodType>(schema: T, path: string) =>
      send(schema, path, { method: "DELETE" }),
  };
}
