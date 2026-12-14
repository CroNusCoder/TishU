import { joinResponseSchema } from "@tishu/shared";
import { and, eq, like } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { SESSION_COOKIE } from "../src/auth/sessions";
import { auditLog, joinAttempts, memberCodes, members, sessions } from "../src/db/schema";
import { sha256Hex } from "../src/lib/crypto";
import { call, db, errorBody, makeTeam } from "./helpers";

const HOUR = 60 * 60 * 1000;

let lastIp = 0;
let ip: string;
// Each test gets its own IP, so one test's failures can't throttle the next.
beforeEach(() => {
  ip = `203.0.113.${++lastIp}`;
});

const joinWith = (teamCode: string, memberCode: string, fromIp = ip) =>
  call("/api/join", {
    body: { teamCode, memberCode },
    headers: { "cf-connecting-ip": fromIp },
  });

const cookieOf = (res: Response) => res.headers.get("set-cookie") ?? "";
const tokenOf = (res: Response) =>
  new RegExp(`${SESSION_COOKIE}=([^;]+)`).exec(cookieOf(res))?.[1] ?? "";

describe("POST /api/join", () => {
  it("starts a session for the right codes", async () => {
    const team = await makeTeam("Acme");
    const id = await team.addMember("New Person", "intern", "invited", Date.now() + 1000 * HOUR);
    await team.grant(id, team.projectB);
    const code = await team.codeFor(id);

    const res = await joinWith(team.teamCode, code);

    expect(res.status).toBe(200);
    const body = joinResponseSchema.parse(await res.json());
    expect(body.member).toMatchObject({ id, name: "New Person", role: "intern" });
    expect(body.team.name).toBe("Acme");
    expect(body.projects).toEqual([{ id: team.projectB, name: "Project B" }]);

    const [member] = await db().select().from(members).where(eq(members.id, id));
    expect(member?.status).toBe("active");
  });

  it("accepts lowercase codes, with or without the dash", async () => {
    const team = await makeTeam();
    const first = await team.codeFor(await team.addMember("A", "intern", "invited"));
    expect((await joinWith(team.teamCode.toLowerCase(), first.toLowerCase())).status).toBe(200);
    const second = await team.codeFor(await team.addMember("B", "intern", "invited"));
    expect((await joinWith(team.teamCode, second.replace("-", ""))).status).toBe(200);
  });

  it("marks the code used, so the same code fails the second time", async () => {
    const team = await makeTeam();
    const id = await team.addMember("A", "intern", "invited");
    const code = await team.codeFor(id);
    expect((await joinWith(team.teamCode, code)).status).toBe(200);
    const [row] = await db().select().from(memberCodes).where(eq(memberCodes.memberId, id));
    expect(row?.usedAt).not.toBeNull();

    const again = await joinWith(team.teamCode, code);
    expect(again.status).toBe(401);
    expect(await again.json()).toEqual(errorBody("invalid_codes"));
  });

  it("lets only one of several simultaneous joins through", async () => {
    const team = await makeTeam();
    const code = await team.codeFor(await team.addMember("A", "intern", "invited"));
    const results = await Promise.all([
      joinWith(team.teamCode, code),
      joinWith(team.teamCode, code),
      joinWith(team.teamCode, code),
    ]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
  });

  it("writes an audit row", async () => {
    const team = await makeTeam();
    const id = await team.addMember("A", "intern", "invited");
    await joinWith(team.teamCode, await team.codeFor(id));
    const rows = await db()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.teamId, team.teamId), eq(auditLog.target, id)));
    expect(rows.map((r) => r.action)).toEqual(["member.joined"]);
  });

  describe("gives the same answer for every bad code", () => {
    const expectInvalid = async (res: Response) => {
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual(errorBody("invalid_codes"));
      expect(cookieOf(res)).not.toContain(SESSION_COOKIE);
    };

    it("an unknown team code", async () => {
      const team = await makeTeam();
      const code = await team.codeFor(await team.addMember("A", "intern", "invited"));
      await expectInvalid(await joinWith("NOPE-0000", code));
    });

    it("a member code that doesn't exist", async () => {
      const team = await makeTeam();
      await expectInvalid(await joinWith(team.teamCode, "2222-2222"));
    });

    it("a malformed member code", async () => {
      const team = await makeTeam();
      await expectInvalid(await joinWith(team.teamCode, "not a code"));
    });

    it("another team's member code", async () => {
      const team = await makeTeam();
      const other = await makeTeam();
      const code = await other.codeFor(await other.addMember("A", "intern", "invited"));
      await expectInvalid(await joinWith(team.teamCode, code));
    });

    it("an expired code", async () => {
      const team = await makeTeam();
      const id = await team.addMember("A", "intern", "invited");
      const code = await team.codeFor(id, 48, Date.now() - 49 * HOUR);
      await expectInvalid(await joinWith(team.teamCode, code));
    });

    it("a code for a revoked member", async () => {
      const team = await makeTeam();
      const code = await team.codeFor(await team.addMember("A", "intern", "revoked"));
      await expectInvalid(await joinWith(team.teamCode, code));
    });

    it("a code for someone past their end date", async () => {
      const team = await makeTeam();
      const id = await team.addMember("A", "intern", "invited", Date.now() - HOUR);
      await expectInvalid(await joinWith(team.teamCode, await team.codeFor(id)));
    });
  });

  it.each([
    ["a missing member code", { teamCode: "X" }],
    ["a missing team code", { memberCode: "X" }],
    ["a non-string", { teamCode: 1, memberCode: 2 }],
    ["a very long code", { teamCode: "X".repeat(65), memberCode: "X" }],
  ])("rejects %s with 400", async (_label, body) => {
    const res = await call("/api/join", { body, headers: { "cf-connecting-ip": ip } });
    expect(res.status).toBe(400);
  });
});

describe("sessions from join", () => {
  it("is a 256-bit token, and only its SHA-256 is stored", async () => {
    const team = await makeTeam();
    const id = await team.addMember("A", "intern", "invited");
    const res = await joinWith(team.teamCode, await team.codeFor(id));
    const token = tokenOf(res);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const [row] = await db().select().from(sessions).where(eq(sessions.memberId, id));
    expect(row?.tokenHash).toBe(await sha256Hex(token));
    expect(JSON.stringify(row)).not.toContain(token);
  });

  it("sends the token only as an HttpOnly, Secure, SameSite=Lax cookie", async () => {
    const team = await makeTeam();
    const res = await joinWith(
      team.teamCode,
      await team.codeFor(await team.addMember("A", "intern", "invited")),
    );
    const cookie = cookieOf(res);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/");
    expect(await res.text()).not.toContain(tokenOf(res));
  });

  it("lasts 90 days", async () => {
    const team = await makeTeam();
    const id = await team.addMember("A", "intern", "invited");
    const before = Date.now();
    const res = await joinWith(team.teamCode, await team.codeFor(id));
    const [row] = await db().select().from(sessions).where(eq(sessions.memberId, id));
    expect(row?.expiresAt).toBeGreaterThanOrEqual(before + 90 * 24 * HOUR);
    expect(row?.expiresAt).toBeLessThanOrEqual(Date.now() + 90 * 24 * HOUR);
    expect(cookieOf(res)).toMatch(/Max-Age=77\d{5}/);
  });

  it("never lasts past the member's end date", async () => {
    const team = await makeTeam();
    const endsOn = Date.now() + 10 * 24 * HOUR;
    const id = await team.addMember("A", "intern", "invited", endsOn);
    await joinWith(team.teamCode, await team.codeFor(id));
    const [row] = await db().select().from(sessions).where(eq(sessions.memberId, id));
    expect(row?.expiresAt).toBe(endsOn);
  });

  it("gives each join its own session", async () => {
    const team = await makeTeam();
    const id = await team.addMember("A", "intern", "invited");
    const first = await joinWith(team.teamCode, await team.codeFor(id));
    const second = await joinWith(team.teamCode, await team.codeFor(id));
    expect(tokenOf(first)).not.toBe(tokenOf(second));
    expect(await db().select().from(sessions).where(eq(sessions.memberId, id))).toHaveLength(2);
  });
});

describe("join throttle", () => {
  it("blocks an IP after 5 failures in 15 minutes, even with the right code", async () => {
    const team = await makeTeam();
    const code = await team.codeFor(await team.addMember("A", "intern", "invited"));
    for (let i = 0; i < 5; i++) {
      expect((await joinWith(team.teamCode, "2222-2222")).status).toBe(401);
    }
    const blocked = await joinWith(team.teamCode, code);
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toEqual(errorBody("too_many_attempts"));
  });

  it("counts wrong team codes and malformed member codes", async () => {
    for (let i = 0; i < 3; i++) await joinWith("NOPE-0000", "2222-2222");
    for (let i = 0; i < 2; i++) await joinWith("NOPE-0000", "bad");
    expect((await joinWith("NOPE-0000", "2222-2222")).status).toBe(429);
  });

  it("doesn't affect other IPs", async () => {
    const team = await makeTeam();
    for (let i = 0; i < 5; i++) await joinWith(team.teamCode, "2222-2222");
    const code = await team.codeFor(await team.addMember("A", "intern", "invited"));
    expect((await joinWith(team.teamCode, code, "198.51.100.77")).status).toBe(200);
  });

  it("doesn't count successful joins", async () => {
    const team = await makeTeam();
    for (let i = 0; i < 7; i++) {
      const code = await team.codeFor(await team.addMember(`M${i}`, "intern", "invited"));
      expect((await joinWith(team.teamCode, code)).status).toBe(200);
    }
  });

  it("blocks a team after 20 failures in an hour, from any IP", async () => {
    const team = await makeTeam();
    const code = await team.codeFor(await team.addMember("A", "intern", "invited"));
    for (let i = 0; i < 20; i++) {
      const res = await joinWith(team.teamCode, "2222-2222", `192.0.2.${i}`);
      expect(res.status).toBe(401);
    }
    expect((await joinWith(team.teamCode, code, "192.0.2.200")).status).toBe(429);
    // Another team is unaffected.
    const other = await makeTeam();
    const otherCode = await other.codeFor(await other.addMember("B", "intern", "invited"));
    expect((await joinWith(other.teamCode, otherCode, "192.0.2.201")).status).toBe(200);
  });

  it("forgets failures from an earlier window", async () => {
    const team = await makeTeam();
    const window = 15 * 60 * 1000;
    const earlier = Date.now() - (Date.now() % window) - window;
    await db()
      .insert(joinAttempts)
      .values({ ipOrTeamKey: `join:ip:${ip}`, windowStart: earlier, count: 99 });
    const code = await team.codeFor(await team.addMember("A", "intern", "invited"));
    expect((await joinWith(team.teamCode, code)).status).toBe(200);
  });

  it("clears rows older than a day when recording a failure", async () => {
    await db()
      .insert(joinAttempts)
      .values({ ipOrTeamKey: "join:ip:old", windowStart: Date.now() - 48 * HOUR, count: 1 });
    await joinWith("NOPE-0000", "2222-2222");
    const left = await db()
      .select()
      .from(joinAttempts)
      .where(like(joinAttempts.ipOrTeamKey, "join:ip:old"));
    expect(left).toEqual([]);
  });
});
