import { healthResponseSchema } from "@tishu/shared";
import { describe, expect, it } from "vitest";
import { fetchWorker } from "./helpers";

describe("/api", () => {
  it("GET /api/health returns ok", async () => {
    const res = await fetchWorker("https://tishu.test/api/health");
    expect(res.status).toBe(200);
    expect(healthResponseSchema.parse(await res.json())).toMatchObject({
      ok: true,
      database: "ok",
      storage: "ok",
    });
  });

  it("an unknown /api path is a JSON error, not the web app", async () => {
    const res = await fetchWorker("https://tishu.test/api/nope");
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toContain("application/json");
  });
});
