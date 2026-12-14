import { meResponseSchema } from "@tishu/shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { SESSION_COOKIE } from "../src/auth/sessions";
import { members, sessions } from "../src/db/schema";
import { as, call, db, errorBody, makeTeam, signIn } from "./helpers";

const HOUR = 60 * 60 * 1000;
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const cookie = (token: string) => ({ cookie: `${SESSION_COOKIE}=${token}` });

describe("signing in with a session", () => {
  it("accepts the cookie", async () => {
    const team = await makeTeam();
    const { token } = await signIn(team.internId);
    const res = await call("/api/me", { headers: cookie(token) });
    expect(res.status).toBe(200);
    const body = meResponseSchema.parse(await res.json());
    expect(body.member.id).toBe(team.internId);
    expect(body.projects.map((p) => p.id)).toEqual([team.projectA]);
  });

  it("accepts Authorization: Bearer", async () => {
    const team = await makeTeam();
    const { token } = await signIn(team.internId);
    expect((await call("/api/me", { headers: bearer(token) })).status).toBe(200);
  });

  it.each([
    ["no credentials", {}],
    ["a made-up token", bearer("nope")],
    ["a made-up cookie", cookie("nope")],
    ["an empty bearer", { authorization: "Bearer " }],
    ["another auth scheme", { authorization: "Basic abc" }],
  ])("refuses %s", async (_label, headers) => {
    const res = await call("/api/me", { headers });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual(errorBody("unauthorized"));
  });

  it("refuses the stored hash used as a token", async () => {
    const team = await makeTeam();
    const { row } = await signIn(team.internId);
    expect((await call("/api/me", { headers: bearer(row.tokenHash) })).status).toBe(401);
  });

  it("refuses and deletes an expired session", async () => {
    const team = await makeTeam();
    const { token, row } = await signIn(team.internId);
    await db()
      .update(sessions)
      .set({ expiresAt: Date.now() - 1 })
      .where(eq(sessions.id, row.id));
    expect((await call("/api/me", { headers: bearer(token) })).status).toBe(401);
    expect(await db().select().from(sessions).where(eq(sessions.id, row.id))).toEqual([]);
  });

  it("refuses a revoked member, even if a session row survived", async () => {
    const team = await makeTeam();
    const { token } = await signIn(team.internId);
    await db().update(members).set({ status: "revoked" }).where(eq(members.id, team.internId));
    expect((await call("/api/me", { headers: bearer(token) })).status).toBe(401);
  });

  it("refuses a member past their end date, before the daily cron runs", async () => {
    const team = await makeTeam();
    const { token } = await signIn(team.internId);
    await db()
      .update(members)
      .set({ endsOn: Date.now() - 1 })
      .where(eq(members.id, team.internId));
    expect((await call("/api/me", { headers: bearer(token) })).status).toBe(401);
  });
});

describe("sliding expiry", () => {
  const backdate = (id: string, hoursAgo: number, expiresAt: number) =>
    db()
      .update(sessions)
      .set({ lastSeenAt: Date.now() - hoursAgo * HOUR, expiresAt })
      .where(eq(sessions.id, id));
  const stored = async (id: string) =>
    (await db().select().from(sessions).where(eq(sessions.id, id)))[0];

  it("extends to 90 days from now when it was last seen over an hour ago", async () => {
    const team = await makeTeam();
    const { token, row } = await signIn(team.internId);
    await backdate(row.id, 2, Date.now() + 24 * HOUR);
    const res = await call("/api/me", { headers: cookie(token) });
    expect((await stored(row.id))?.expiresAt).toBeGreaterThan(Date.now() + 89 * 24 * HOUR);
    expect(res.headers.get("set-cookie")).toContain(`${SESSION_COOKIE}=${token}`);
  });

  it("doesn't write to the database on every request", async () => {
    const team = await makeTeam();
    const { token, row } = await signIn(team.internId);
    const original = Date.now() - 10 * 60 * 1000;
    await db().update(sessions).set({ lastSeenAt: original }).where(eq(sessions.id, row.id));
    const res = await call("/api/me", { headers: bearer(token) });
    expect((await stored(row.id))?.lastSeenAt).toBe(original);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("never extends past the member's end date", async () => {
    const team = await makeTeam();
    const endsOn = Date.now() + 5 * 24 * HOUR;
    const id = await team.addMember("A", "member", "active", endsOn);
    const { token, row } = await signIn(id);
    await backdate(row.id, 2, Date.now() + HOUR);
    await call("/api/me", { headers: bearer(token) });
    expect((await stored(row.id))?.expiresAt).toBe(endsOn);
  });

  it("doesn't put a Bearer token into a cookie", async () => {
    const team = await makeTeam();
    const { token, row } = await signIn(team.internId);
    await backdate(row.id, 2, Date.now() + HOUR);
    const res = await call("/api/me", { headers: bearer(token) });
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});

describe("auth middleware", () => {
  it.each([
    ["GET", "/api/me"],
    ["GET", "/api/members"],
    ["POST", "/api/members"],
    ["GET", "/api/members/options"],
    ["POST", "/api/logout/all"],
    ["GET", "/api/projects/x"],
    ["GET", "/api/tasks/x"],
    ["GET", "/api/anything-new"],
    ["GET", "/api/join/x"],
    ["GET", "/api/healthz"],
    ["GET", "/api/clip"],
  ])("protects %s %s", async (method, path) => {
    const res = await call(path, {
      method,
      ...(method === "POST" && { body: {} }),
    });
    expect(res.status).toBe(401);
  });

  it.each([
    ["GET", "/api/health", 200],
    ["POST", "/api/auth/signout", 200],
    ["GET", `/api/clip/${"a".repeat(64)}`, 404],
  ] as const)("leaves %s %s public", async (method, path, status) => {
    const res = await call(path, {
      method,
      ...(method === "POST" && {
        body: {},
        headers: { origin: "https://tishu.test" },
      }),
    });
    expect(res.status).toBe(status);
    expect((await res.json()) as object).not.toEqual(errorBody("unauthorized"));
  });

  it("the dev-only sign-in from step 1.05 is gone", async () => {
    const team = await makeTeam();
    const res = await call("/api/auth/dev", {
      body: { email: "member@example.com" },
      headers: { origin: "https://tishu.test" },
    });
    expect(res.status).toBe(404);
    expect(await as(team.adminId, "/api/me")).toHaveProperty("status", 200);
  });

  it("the old dev sign-in header no longer signs anyone in", async () => {
    const team = await makeTeam();
    const res = await call("/api/members", { headers: { "x-dev-member-id": team.adminId } });
    expect(res.status).toBe(401);
  });

  it("gives a signed-in member a JSON 404 for an unknown path", async () => {
    const team = await makeTeam();
    const res = await as(team.adminId, "/api/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(errorBody("not_found"));
  });
});

describe("POST /api/auth/signout", () => {
  it("ends this session only", async () => {
    const team = await makeTeam();
    const phone = await signIn(team.internId);
    const laptop = await signIn(team.internId);
    const res = await call("/api/auth/signout", { body: {}, headers: bearer(phone.token) });
    expect(res.status).toBe(200);
    expect((await call("/api/me", { headers: bearer(phone.token) })).status).toBe(401);
    expect((await call("/api/me", { headers: bearer(laptop.token) })).status).toBe(200);
  });

  it("ends a cookie session and clears the cookie", async () => {
    const team = await makeTeam();
    const { token } = await signIn(team.internId);
    const res = await call("/api/auth/signout", {
      body: {},
      headers: { origin: "https://tishu.test", cookie: `tishu_session=${token}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toMatch(/tishu_session=;.*Max-Age=0/);
    expect((await call("/api/me", { headers: bearer(token) })).status).toBe(401);
  });

  it("is fine with no session at all", async () => {
    const res = await call("/api/auth/signout", {
      body: {},
      headers: { origin: "https://tishu.test" },
    });
    expect(res.status).toBe(200);
  });
});

describe("GET /api/me", () => {
  it("never includes a team code or any hash", async () => {
    const team = await makeTeam();
    const res = await as(team.internId, "/api/me");
    const text = await res.text();
    expect(text).not.toMatch(/teamCode|team_code/);
    expect(text).not.toMatch(/hash/i);
  });
});
