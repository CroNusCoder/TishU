import { joinResponseSchema, pairingCodeResponseSchema, teamResponseSchema } from "@tishu/shared";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { SESSION_COOKIE } from "../src/auth/sessions";
import { endInternships } from "../src/cron";
import {
  auditLog,
  joinAttempts,
  memberCodes,
  members,
  pairingCodes,
  pushSubscriptions,
  sessions,
  teams,
} from "../src/db/schema";
import { as, call, db, errorBody, makeTeam, signIn } from "./helpers";

const MINUTE = 60 * 1000;
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

let lastIp = 0;
let ip: string;
beforeEach(async () => {
  ip = `203.0.113.${++lastIp}`;
  // The shared limit isn't what most of these tests are about.
  await db().delete(joinAttempts).where(eq(joinAttempts.ipOrTeamKey, "pair:all"));
});

const pair = (code: string, fromIp = ip) =>
  call("/api/pair", { body: { code }, headers: { "cf-connecting-ip": fromIp } });

async function newCode(memberId: string) {
  const res = await as(memberId, "/api/devices/pairing-code", { body: {} });
  expect(res.status).toBe(201);
  return pairingCodeResponseSchema.parse(await res.json());
}

describe("pairing codes", () => {
  it("are 6 digits, valid for 5 minutes", async () => {
    const team = await makeTeam();
    const before = Date.now();
    const { code, expiresAt } = await newCode(team.internId);
    expect(code).toMatch(/^\d{6}$/);
    expect(expiresAt).toBeGreaterThanOrEqual(before + 5 * MINUTE);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 5 * MINUTE);
  });

  it("are stored only as a hash", async () => {
    const team = await makeTeam();
    const { code } = await newCode(team.internId);
    const rows = await db()
      .select()
      .from(pairingCodes)
      .where(eq(pairingCodes.memberId, team.internId));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows)).not.toContain(code);
  });

  it("need a signed-in device", async () => {
    expect((await call("/api/devices/pairing-code", { body: {} })).status).toBe(401);
  });

  it("start a separate session for the same member on the new device", async () => {
    const team = await makeTeam();
    const { code } = await newCode(team.internId);
    const res = await pair(code);
    expect(res.status).toBe(200);
    expect(joinResponseSchema.parse(await res.json()).member.id).toBe(team.internId);
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`${SESSION_COOKIE}=`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Lax");
    // Plus the one `as` used to ask for the code.
    expect(
      await db().select().from(sessions).where(eq(sessions.memberId, team.internId)),
    ).toHaveLength(2);
  });

  it("are single use", async () => {
    const team = await makeTeam();
    const { code } = await newCode(team.internId);
    expect((await pair(code)).status).toBe(200);
    const again = await pair(code);
    expect(again.status).toBe(401);
    expect(await again.json()).toEqual(errorBody("invalid_code"));
  });

  it("can't be used twice at the same moment", async () => {
    const team = await makeTeam();
    const { code } = await newCode(team.internId);
    const results = await Promise.all([pair(code), pair(code), pair(code)]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
  });

  it("stop working after 5 minutes", async () => {
    const team = await makeTeam();
    const { code } = await newCode(team.internId);
    await db()
      .update(pairingCodes)
      .set({ expiresAt: Date.now() - 1 })
      .where(eq(pairingCodes.memberId, team.internId));
    expect((await pair(code)).status).toBe(401);
  });

  it("are replaced by a newer code", async () => {
    const team = await makeTeam();
    const first = await newCode(team.internId);
    const second = await newCode(team.internId);
    if (first.code !== second.code) expect((await pair(first.code)).status).toBe(401);
    expect((await pair(second.code)).status).toBe(200);
  });

  it("don't work once the member is revoked", async () => {
    const team = await makeTeam();
    const { code } = await newCode(team.internId);
    await db().update(members).set({ status: "revoked" }).where(eq(members.id, team.internId));
    expect((await pair(code)).status).toBe(401);
  });

  it("don't work past the member's end date", async () => {
    const team = await makeTeam();
    const { code } = await newCode(team.internId);
    await db()
      .update(members)
      .set({ endsOn: Date.now() - 1 })
      .where(eq(members.id, team.internId));
    expect((await pair(code)).status).toBe(401);
  });

  it.each(["12345", "1234567", "abcdef", "12 456", ""])("reject %j as bad input", async (code) => {
    expect((await pair(code)).status).toBe(400);
  });

  it("are refused cross-site", async () => {
    const res = await call("/api/pair", {
      body: { code: "123456" },
      headers: { origin: "https://evil.test", "cf-connecting-ip": ip },
    });
    expect(res.status).toBe(403);
  });

  it("write an audit row", async () => {
    const team = await makeTeam();
    await pair((await newCode(team.internId)).code);
    const rows = await db()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.teamId, team.teamId), eq(auditLog.action, "device.paired")));
    expect(rows).toHaveLength(1);
  });
});

describe("pairing throttle", () => {
  it("blocks an IP after 5 failures, even with the right code", async () => {
    const team = await makeTeam();
    const { code } = await newCode(team.internId);
    for (let i = 0; i < 5; i++) expect((await pair("000000")).status).toBe(401);
    const blocked = await pair(code);
    expect(blocked.status).toBe(429);
    expect((await pair(code, "198.51.100.50")).status).toBe(200);
  });

  it("blocks everyone after 50 failures in total, so many addresses can't guess a code", async () => {
    const team = await makeTeam();
    const { code } = await newCode(team.internId);
    for (let i = 0; i < 50; i++) {
      expect((await pair("000000", `192.0.2.${i}`)).status).toBe(401);
    }
    expect((await pair(code, "192.0.2.100")).status).toBe(429);
  });
});

describe("revoke", () => {
  it("signs out every device at once", async () => {
    const team = await makeTeam();
    const phone = await signIn(team.internId);
    const laptop = await signIn(team.internId);
    expect((await call("/api/me", { headers: bearer(phone.token) })).status).toBe(200);
    await as(team.adminId, `/api/members/${team.internId}/revoke`, { body: {} });
    expect((await call("/api/me", { headers: bearer(phone.token) })).status).toBe(401);
    expect((await call("/api/me", { headers: bearer(laptop.token) })).status).toBe(401);
  });

  it("regenerate lets them back in with a new code", async () => {
    const team = await makeTeam();
    await as(team.adminId, `/api/members/${team.internId}/revoke`, { body: {} });
    const res = await as(team.adminId, `/api/members/${team.internId}/code`, { body: {} });
    const { code } = (await res.json()) as { code: string };
    const joined = await call("/api/join", {
      body: { teamCode: team.teamCode, memberCode: code },
      headers: { "cf-connecting-ip": ip },
    });
    expect(joined.status).toBe(200);
    const [row] = await db().select().from(members).where(eq(members.id, team.internId));
    expect(row?.status).toBe("active");
  });
});

describe("POST /api/logout/all", () => {
  it("signs out all of your devices, and only yours, without disabling you", async () => {
    const team = await makeTeam();
    const phone = await signIn(team.internId);
    const laptop = await signIn(team.internId);
    const someoneElse = await signIn(team.memberId);
    const now = Date.now();
    await db()
      .insert(pushSubscriptions)
      .values({
        id: `p-${phone.row.id}`,
        teamId: team.teamId,
        memberId: team.internId,
        sessionId: phone.row.id,
        platform: "web",
        createdAt: now,
      });

    const res = await call("/api/logout/all", { body: {}, headers: bearer(phone.token) });
    expect(res.status).toBe(200);

    expect((await call("/api/me", { headers: bearer(phone.token) })).status).toBe(401);
    expect((await call("/api/me", { headers: bearer(laptop.token) })).status).toBe(401);
    expect((await call("/api/me", { headers: bearer(someoneElse.token) })).status).toBe(200);
    expect(
      await db()
        .select()
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.memberId, team.internId)),
    ).toEqual([]);
    const [row] = await db().select().from(members).where(eq(members.id, team.internId));
    expect(row?.status).toBe("active");
  });
});

describe("GET /api/team", () => {
  it("lists the team to everyone, with the team code for admins only", async () => {
    const team = await makeTeam("Acme");
    const forAdmin = teamResponseSchema.parse(await (await as(team.adminId, "/api/team")).json());
    const forIntern = teamResponseSchema.parse(await (await as(team.internId, "/api/team")).json());
    const forMember = teamResponseSchema.parse(await (await as(team.memberId, "/api/team")).json());
    expect(forAdmin.teamCode).toBe(team.teamCode);
    expect(forIntern.teamCode).toBeNull();
    expect(forMember.teamCode).toBeNull();
    expect(forIntern.name).toBe("Acme");
    expect(forIntern.youId).toBe(team.internId);
    expect(forIntern.members.map((m) => m.name)).toEqual(["Admin", "Member", "Intern"]);
    expect(forIntern.members.find((m) => m.isOwner)?.id).toBe(team.adminId);
  });

  it("shows no other team, nobody revoked, and no email", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    const gone = await team.addMember("Gone", "intern", "revoked");
    await db().update(members).set({ email: "x@example.com" }).where(eq(members.id, team.internId));
    const text = await (await as(team.internId, "/api/team")).text();
    expect(text).not.toContain(other.adminId);
    expect(text).not.toContain(gone);
    expect(text).not.toContain("x@example.com");
  });
});

describe("PATCH /api/team/settings", () => {
  const settings = async (teamId: string) =>
    (await db().select().from(teams).where(eq(teams.id, teamId)))[0];

  it("starts with prompts on and assigning off", async () => {
    const team = await makeTeam();
    expect(await settings(team.teamId)).toMatchObject({
      internsCanEditPrompts: true,
      internsCanAssign: false,
    });
  });

  it("changes only what's sent, and is audited", async () => {
    const team = await makeTeam();
    const res = await as(team.adminId, "/api/team/settings", {
      method: "PATCH",
      body: { internsCanAssign: true },
    });
    expect(res.status).toBe(200);
    expect(await settings(team.teamId)).toMatchObject({
      internsCanEditPrompts: true,
      internsCanAssign: true,
    });
    const rows = await db()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.teamId, team.teamId), eq(auditLog.action, "settings.changed")));
    expect(rows).toHaveLength(1);
  });

  it("changes only the admin's own team", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    await as(team.adminId, "/api/team/settings", {
      method: "PATCH",
      body: { internsCanAssign: true },
    });
    expect((await settings(other.teamId))?.internsCanAssign).toBe(false);
  });

  it.each([[{}], [{ internsCanAssign: "yes" }], [{ teamCode: "HACKED-1" }], [{ name: "Hacked" }]])(
    "rejects %j",
    async (body) => {
      const team = await makeTeam();
      const res = await as(team.adminId, "/api/team/settings", { method: "PATCH", body });
      expect(res.status).toBe(400);
      expect((await settings(team.teamId))?.teamCode).toBe(team.teamCode);
    },
  );
});

describe("endInternships", () => {
  it("signs out people past their end date and removes their codes", async () => {
    const team = await makeTeam();
    const now = Date.now();
    const ended = await team.addMember("Ended", "intern", "active", now - 1);
    const waiting = await team.addMember("Never joined", "intern", "invited", now - 1);
    const staying = await team.addMember("Staying", "intern", "active", now + 60 * MINUTE);
    const forever = await team.addMember("No end date", "member");
    await signIn(staying);
    await signIn(forever);
    const session = await signIn(ended);
    await db()
      .insert(pushSubscriptions)
      .values({
        id: `p-${session.row.id}`,
        teamId: team.teamId,
        memberId: ended,
        sessionId: session.row.id,
        platform: "web",
        createdAt: now,
      });
    await team.codeFor(waiting);

    expect(await endInternships(db(), now)).toBeGreaterThanOrEqual(2);

    expect(await db().select().from(sessions).where(eq(sessions.memberId, ended))).toEqual([]);
    expect(
      await db().select().from(pushSubscriptions).where(eq(pushSubscriptions.memberId, ended)),
    ).toEqual([]);
    expect(await db().select().from(memberCodes).where(eq(memberCodes.memberId, waiting))).toEqual(
      [],
    );
    expect(await db().select().from(sessions).where(eq(sessions.memberId, staying))).toHaveLength(
      1,
    );
    expect(await db().select().from(sessions).where(eq(sessions.memberId, forever))).toHaveLength(
      1,
    );
    const status = async (id: string) =>
      (await db().select().from(members).where(eq(members.id, id)))[0]?.status;
    expect(await status(ended)).toBe("revoked");
    expect(await status(waiting)).toBe("revoked");
    expect(await status(staying)).toBe("active");

    const audit = await db()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.teamId, team.teamId), eq(auditLog.target, ended)));
    expect(audit.map((a) => a.action)).toEqual(["member.ended"]);
  });

  it("does nothing the second time", async () => {
    const team = await makeTeam();
    const now = Date.now();
    await team.addMember("Ended", "intern", "active", now - 1);
    await endInternships(db(), now);
    expect(await endInternships(db(), now)).toBe(0);
  });

  it("treats exactly the end time as ended", async () => {
    const team = await makeTeam();
    const now = Date.now();
    const id = await team.addMember("Edge", "intern", "active", now);
    await endInternships(db(), now);
    const [row] = await db().select().from(members).where(eq(members.id, id));
    expect(row?.status).toBe("revoked");
  });

  it("handles a batch per run, and the next run continues", async () => {
    const team = await makeTeam();
    const now = Date.now();
    for (let i = 0; i < 30; i++) await team.addMember(`E${i}`, "intern", "active", now - 1);
    const first = await endInternships(db(), now);
    expect(first).toBeLessThanOrEqual(25);
    let total = first;
    for (let run = 0; run < 3; run++) total += await endInternships(db(), now);
    expect(total).toBeGreaterThanOrEqual(30);
    expect(await endInternships(db(), now)).toBe(0);
  });
});
