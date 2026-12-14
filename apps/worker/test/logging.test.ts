import { exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { errorMessage, knownErrorCodes } from "../src/lib/errors";
import { currentRequestId, log, newRequestId, scrub, withRequestId } from "../src/lib/log";

// Step 1.04: request ids, plain-words errors, and log lines that never carry tokens, full emails or user text.

const sources = import.meta.glob<string>("../src/**/*.ts", {
  query: "?raw",
  import: "default",
  eager: true,
});

afterEach(() => vi.restoreAllMocks());

describe("request ids", () => {
  it("every API response has an x-request-id header, and each request gets a new one", async () => {
    const first = await exports.default.fetch("https://tishu.test/api/health");
    const second = await exports.default.fetch("https://tishu.test/api/health");
    const a = first.headers.get("x-request-id");
    const b = second.headers.get("x-request-id");
    expect(a).toMatch(/^[a-z0-9]{8}$/);
    expect(b).toMatch(/^[a-z0-9]{8}$/);
    expect(a).not.toBe(b);
  });

  it("an error reply is { error, message, requestId } and the id matches the header", async () => {
    const res = await exports.default.fetch("https://tishu.test/api/nope");
    expect(res.status).toBe(401);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({
      error: "unauthorized",
      message: "Sign in to continue.",
      requestId: res.headers.get("x-request-id"),
    });
  });

  it("a too-large body still gets the plain-words reply", async () => {
    const res = await exports.default.fetch("https://tishu.test/api/auth/signout", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://tishu.test" },
      body: JSON.stringify({ code: "x".repeat(300 * 1024) }),
    });
    expect(res.status).toBe(413);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toBe("too_large");
    expect(body.message).toBe(errorMessage("too_large"));
    expect(body.requestId).toBe(res.headers.get("x-request-id"));
  });

  it("the id carries through awaited work", async () => {
    const seen = await withRequestId("abc12345", async () => {
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 1));
      return currentRequestId();
    });
    expect(seen).toBe("abc12345");
    expect(currentRequestId()).toBeUndefined();
  });

  it("ids are short and don't repeat", () => {
    const ids = new Set(Array.from({ length: 500 }, newRequestId));
    expect(ids.size).toBe(500);
  });
});

describe("error messages", () => {
  it("every error code the Worker uses has a plain-words message", () => {
    const used = new Set<string>();
    for (const source of Object.values(sources)) {
      for (const match of source.matchAll(/apiError\(\d{3}, "([a-z_]+)"\)/g))
        used.add(match[1] ?? "");
      for (const match of source.matchAll(/\{ error: "([a-z_]+)" \}/g)) used.add(match[1] ?? "");
    }
    expect(used.size).toBeGreaterThan(10);
    const missing = [...used].filter((code) => !knownErrorCodes().includes(code));
    expect(missing).toEqual([]);
  });

  it("an unknown code still gets a sentence", () => {
    expect(errorMessage("something_new")).toBe("Something went wrong. Try again.");
  });
});

describe("log lines", () => {
  it("are one JSON object with the request id", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    withRequestId("req00001", () => log.error("Push failed", { cause: "TypeError", count: 2 }));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(spy.mock.calls[0]?.[0]))).toEqual({
      level: "error",
      message: "Push failed",
      requestId: "req00001",
      cause: "TypeError",
      count: 2,
    });
  });

  it("mask emails, drop tokens and cut long text", () => {
    expect(scrub("failed for priya.sharma@example.com")).toBe("failed for p***@example.com");
    expect(scrub("token 9f8e7d6c5b4a39281706f5e4d3c2b1a0ffeeddcc")).toBe("token [redacted]");
    expect(scrub("word ".repeat(100))).toHaveLength(120);
  });

  it("no code logs with console directly, only through log", () => {
    const offenders = Object.entries(sources)
      .filter(([path]) => !path.endsWith("/lib/log.ts"))
      .filter(([, source]) => /console\.(log|info|warn|error|debug)\(/.test(source))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });
});
