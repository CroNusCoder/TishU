import { healthResponseSchema } from "@tishu/shared";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

describe("/api", () => {
  it("GET /api/health returns ok", async () => {
    const res = await exports.default.fetch("https://tishu.test/api/health");
    expect(res.status).toBe(200);
    expect(healthResponseSchema.parse(await res.json())).toEqual({ ok: true });
  });

  it("an unknown /api path is a JSON error, not the web app", async () => {
    const res = await exports.default.fetch("https://tishu.test/api/nope");
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toContain("application/json");
  });
});
