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
  ) {
    super(`API error ${status}: ${code}`);
  }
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
      const code =
        typeof body === "object" && body !== null && "error" in body
          ? String(body.error)
          : "unknown";
      throw new ApiError(res.status, code);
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
