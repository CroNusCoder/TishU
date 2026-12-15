import { describe, expect, it } from "vitest";
import {
  ApiError,
  addMemberRequestSchema,
  canManageRole,
  createApiClient,
  endOfIstDay,
  formatIstDateTime,
  formatIstDay,
  formatTeamCode,
  healthResponseSchema,
  statusResponseSchema,
  inviteMessage,
  isIsoDay,
  istDay,
  ROLES,
} from "../src/index";

describe("team code format", () => {
  it("is the name in capitals plus the digits", () => {
    expect(formatTeamCode("Kovaan", "4821")).toBe("KOVAAN-4821");
    expect(formatTeamCode("Team #1 & Co.", "0042")).toBe("TEAM1CO-0042");
    expect(formatTeamCode("நன்றி", "1234")).toBe("TEAM-1234");
  });
});

describe("IST dates", () => {
  it("ends an IST day at 18:29:59.999 UTC", () => {
    expect(new Date(endOfIstDay("2027-01-31")).toISOString()).toBe("2027-01-31T18:29:59.999Z");
  });

  it("knows which IST day an instant falls on", () => {
    expect(istDay(Date.UTC(2026, 10, 1, 18, 29, 59))).toBe("2026-11-01");
    expect(istDay(Date.UTC(2026, 10, 1, 18, 30, 0))).toBe("2026-11-02");
  });

  it("rejects impossible dates", () => {
    expect(isIsoDay("2027-02-31")).toBe(false);
    expect(isIsoDay("2027-13-01")).toBe(false);
    expect(isIsoDay("31 Jan 2027")).toBe(false);
    expect(isIsoDay("2028-02-29")).toBe(true);
  });

  it("formats in IST whatever the time in UTC", () => {
    // 15:30 UTC is 9 PM IST (tech-plan §5).
    expect(formatIstDateTime(Date.UTC(2026, 10, 2, 15, 30))).toBe("Mon 2 Nov, 9:00 PM");
    // 19:00 UTC is already the next day in IST.
    expect(formatIstDay(Date.UTC(2027, 0, 30, 19, 0))).toBe("31 Jan 2027");
  });
});

describe("addMemberRequestSchema", () => {
  const valid = { name: "Meghana", role: "member", email: " Meghana@Example.com " };

  it("needs an email, lowercases it and defaults to no projects", () => {
    expect(addMemberRequestSchema.parse(valid)).toMatchObject({
      email: "meghana@example.com",
      projectIds: [],
    });
  });

  it.each([
    ["an empty name", { ...valid, name: "   " }],
    ["a long name", { ...valid, name: "x".repeat(81) }],
    ["an unknown role", { ...valid, role: "intern" }],
    ["a bad end date", { ...valid, endsOn: "soon" }],
    ["a bad email", { ...valid, email: "nope" }],
    ["no email", { name: "Meghana", role: "member" }],
    ["a code expiry, which no longer exists", { ...valid, codeExpiresInHours: 48 }],
    ["a strange project id", { ...valid, projectIds: ["a b"] }],
  ])("rejects %s", (_label, body) => {
    expect(addMemberRequestSchema.safeParse(body).success).toBe(false);
  });
});

describe("who manages whom", () => {
  it("owners manage everyone, admins manage everyone but owners and admins", () => {
    for (const role of ROLES) expect(canManageRole("owner", role)).toBe(true);
    expect(canManageRole("admin", "owner")).toBe(false);
    expect(canManageRole("admin", "admin")).toBe(false);
    for (const role of ["lead", "member", "guest"] as const) {
      expect(canManageRole("admin", role)).toBe(true);
      expect(canManageRole(role, "guest")).toBe(false);
    }
  });

  it("the invite message names the team, the address and the email to use", () => {
    const text = inviteMessage("Kovaan", "https://app.example.com", "meghana@example.com");
    expect(text).toContain("Kovaan");
    expect(text).toContain("https://app.example.com");
    expect(text).toContain("meghana@example.com");
    expect(text).not.toMatch(/code/i);
  });
});

describe("API client", () => {
  const respond = (status: number, body: unknown) => async () => ({
    ok: status < 400,
    status,
    json: async () => body,
  });

  it("validates a good response with the schema", async () => {
    const health = { ok: true, database: "ok", storage: "ok", cron: "ok", lastCronAt: 1 };
    const api = createApiClient(respond(200, health));
    await expect(api.get(healthResponseSchema, "/api/health")).resolves.toEqual(health);
  });

  it("rejects a response that doesn't match", async () => {
    const api = createApiClient(respond(200, { ok: "yes" }));
    await expect(api.get(healthResponseSchema, "/api/health")).rejects.toThrow();
  });

  it("raises ApiError with the server's code", async () => {
    const api = createApiClient(respond(403, { error: "forbidden" }));
    const error = await api.post(healthResponseSchema, "/x").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 403, code: "forbidden", detail: null, requestId: null });
  });

  it("keeps the server's plain-words message and request id", async () => {
    const api = createApiClient(
      respond(404, {
        error: "not_found",
        message: "We couldn't find that.",
        requestId: "ab12cd34",
      }),
    );
    const error = await api.get(healthResponseSchema, "/x").catch((e: unknown) => e);
    expect(error).toMatchObject({
      status: 404,
      code: "not_found",
      detail: "We couldn't find that.",
      requestId: "ab12cd34",
    });
  });

  it("copes with an error reply that isn't JSON", async () => {
    const api = createApiClient(async () => ({
      ok: false,
      status: 502,
      json: async () => {
        throw new Error("not json");
      },
    }));
    const error = await api.get(healthResponseSchema, "/x").catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 502, code: "unknown", detail: null, requestId: null });
  });

  it("sends writes as JSON", async () => {
    const calls: unknown[] = [];
    const api = createApiClient(async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200, json: async () => ({ note: null }) };
    });
    await api.post(statusResponseSchema, "/x", { a: 1 });
    expect(calls[0]).toEqual({
      url: "/x",
      init: {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"a":1}',
      },
    });
  });
});
