import { devicesResponseSchema, teamResponseSchema } from "@tishu/shared";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { SESSION_COOKIE } from "../src/auth/sessions";
import { endInternships } from "../src/cron";
import { deviceLabel } from "../src/lib/device-label";
import { auditLog, members, pushSubscriptions, sessions, teams } from "../src/db/schema";
import { googleSessionToken, googleSignIn } from "./google";
import { as, call, db, errorBody, makeTeam, signIn } from "./helpers";

const MINUTE = 60 * 1000;
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

const listDevices = async (token: string) => {
  const res = await call("/api/devices", { headers: bearer(token) });
  expect(res.status).toBe(200);
  return devicesResponseSchema.parse(await res.json()).devices;
};

describe("devices", () => {
  it("are the person's own sessions, newest first, with this one marked", async () => {
    const team = await makeTeam();
    const phone = await signIn(team.internId);
    const laptop = await signIn(team.internId);
    await signIn(team.memberId); // someone else's
    await db().update(sessions).set({ lastSeenAt: 1 }).where(eq(sessions.id, phone.row.id));

    const devices = await listDevices(laptop.token);
    expect(devices.map((d) => d.id)).toEqual([laptop.row.id, phone.row.id]);
    expect(devices.map((d) => d.current)).toEqual([true, false]);
    expect(devices[0]?.teamName).toBe("Team");
  });

  it("leave out sessions that have expired", async () => {
    const team = await makeTeam();
    const old = await signIn(team.internId);
    const now = await signIn(team.internId);
    await db().update(sessions).set({ expiresAt: 1 }).where(eq(sessions.id, old.row.id));
    expect((await listDevices(now.token)).map((d) => d.id)).toEqual([now.row.id]);
  });

  it("get a label from the browser that signed in with Google", async () => {
    const team = await makeTeam();
    await team.addMember("Asha", "member", "invited", null, "asha@example.com");
    const result = await googleSignIn("asha@example.com", {
      headers: {
        "user-agent":
          "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
      },
    });
    expect(result.session).toBeTruthy();
    const [device] = await listDevices(result.session ?? "");
    expect(device?.label).toBe("Chrome on Android");
  });

  it("signing out one device leaves the others signed in", async () => {
    const team = await makeTeam();
    const phone = await signIn(team.internId);
    const laptop = await signIn(team.internId);
    const res = await call(`/api/devices/${phone.row.id}`, {
      method: "DELETE",
      headers: bearer(laptop.token),
    });
    expect(res.status).toBe(200);
    expect((await call("/api/me", { headers: bearer(phone.token) })).status).toBe(401);
    expect((await call("/api/me", { headers: bearer(laptop.token) })).status).toBe(200);
    const [audit] = await db()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.teamId, team.teamId), eq(auditLog.action, "device.signed_out")));
    expect(audit?.actorId).toBe(team.internId);
  });

  it("signing out a device also stops its notifications", async () => {
    const team = await makeTeam();
    const phone = await signIn(team.internId);
    const laptop = await signIn(team.internId);
    await db()
      .insert(pushSubscriptions)
      .values({
        id: `p-${phone.row.id}`,
        teamId: team.teamId,
        memberId: team.internId,
        sessionId: phone.row.id,
        platform: "web",
        createdAt: Date.now(),
      });
    await call(`/api/devices/${phone.row.id}`, { method: "DELETE", headers: bearer(laptop.token) });
    expect(
      await db()
        .select()
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.sessionId, phone.row.id)),
    ).toEqual([]);
  });

  it("signing out this device clears its cookie", async () => {
    const team = await makeTeam();
    const laptop = await signIn(team.internId);
    const res = await call(`/api/devices/${laptop.row.id}`, {
      method: "DELETE",
      headers: bearer(laptop.token),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toMatch(new RegExp(`^${SESSION_COOKIE}=;`));
  });

  it("someone else's device is a 404, and stays signed in", async () => {
    const team = await makeTeam();
    const mine = await signIn(team.internId);
    const theirs = await signIn(team.memberId);
    const res = await call(`/api/devices/${theirs.row.id}`, {
      method: "DELETE",
      headers: bearer(mine.token),
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject(errorBody("not_found"));
    expect((await call("/api/me", { headers: bearer(theirs.token) })).status).toBe(200);
  });

  it("sign out everywhere else keeps only this device", async () => {
    const team = await makeTeam();
    const phone = await signIn(team.internId);
    const tablet = await signIn(team.internId);
    const laptop = await signIn(team.internId);
    const someoneElse = await signIn(team.memberId);
    const res = await call("/api/devices/sign-out-others", {
      body: {},
      headers: bearer(laptop.token),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, signedOut: 2 });
    for (const gone of [phone, tablet]) {
      expect((await call("/api/me", { headers: bearer(gone.token) })).status).toBe(401);
    }
    expect((await call("/api/me", { headers: bearer(laptop.token) })).status).toBe(200);
    expect((await call("/api/me", { headers: bearer(someoneElse.token) })).status).toBe(200);
  });

  it("need a signed-in device", async () => {
    expect((await call("/api/devices")).status).toBe(401);
    expect((await call("/api/devices/sign-out-others", { body: {} })).status).toBe(401);
  });

  it("the old pairing routes are gone", async () => {
    const team = await makeTeam();
    expect((await call("/api/pair", { body: { code: "123456" } })).status).toBe(401);
    expect((await as(team.internId, "/api/devices/pairing-code", { body: {} })).status).toBe(404);
  });
});

describe("deviceLabel", () => {
  it.each([
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
      "Safari on iPhone",
    ],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
      "Edge on Windows",
    ],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.7; rv:133.0) Gecko/20100101 Firefox/133.0",
      "Firefox on Mac",
    ],
    ["curl/8.5.0", null],
    [undefined, null],
  ])("%s → %s", (ua, label) => {
    expect(deviceLabel(ua)).toBe(label);
  });
});

describe("revoke", () => {
  it("ends every session and blocks a fresh Google sign-in until Restore", async () => {
    const team = await makeTeam();
    const id = await team.addMember("Ravi", "member", "invited", null, "ravi@example.com");
    const phone = await googleSessionToken("ravi@example.com");
    const laptop = await googleSessionToken("ravi@example.com");

    expect((await as(team.adminId, `/api/members/${id}/revoke`, { body: {} })).status).toBe(200);
    expect((await call("/api/me", { headers: bearer(phone) })).status).toBe(401);
    expect((await call("/api/me", { headers: bearer(laptop) })).status).toBe(401);
    expect(await db().select().from(sessions).where(eq(sessions.memberId, id))).toEqual([]);

    const refused = await googleSignIn("ravi@example.com");
    expect(refused.session || null).toBeNull();
    expect(refused.location).toMatch(/error=not_invited/);

    await as(team.adminId, `/api/members/${id}/restore`, { body: {} });
    const back = await googleSignIn("ravi@example.com");
    expect(back.session).toBeTruthy();
  });

  it("signs out every device at once", async () => {
    const team = await makeTeam();
    const phone = await signIn(team.internId);
    const laptop = await signIn(team.internId);
    expect((await call("/api/me", { headers: bearer(phone.token) })).status).toBe(200);
    await as(team.adminId, `/api/members/${team.internId}/revoke`, { body: {} });
    expect((await call("/api/me", { headers: bearer(phone.token) })).status).toBe(401);
    expect((await call("/api/me", { headers: bearer(laptop.token) })).status).toBe(401);
  });

  it("restore brings them back as they were, signed out until they sign in again", async () => {
    const team = await makeTeam();
    const { token } = await signIn(team.internId);
    await as(team.adminId, `/api/members/${team.internId}/revoke`, { body: {} });
    const res = await as(team.adminId, `/api/members/${team.internId}/restore`, { body: {} });
    expect(res.status).toBe(200);
    const [row] = await db().select().from(members).where(eq(members.id, team.internId));
    expect(row?.status).toBe("active");
    expect((await call("/api/me", { headers: { authorization: `Bearer ${token}` } })).status).toBe(
      401,
    );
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
  it("lists the team to everyone, and never a team code", async () => {
    const team = await makeTeam("Acme");
    const forAdmin = teamResponseSchema.parse(await (await as(team.adminId, "/api/team")).json());
    const forIntern = teamResponseSchema.parse(await (await as(team.internId, "/api/team")).json());
    const forMember = teamResponseSchema.parse(await (await as(team.memberId, "/api/team")).json());
    for (const reply of [forAdmin, forIntern, forMember])
      expect(reply).not.toHaveProperty("teamCode");
    expect(forIntern.name).toBe("Acme");
    expect(forIntern.youId).toBe(team.internId);
    expect(forIntern.members.map((m) => m.name)).toEqual(["Admin", "Member", "Intern"]);
    expect(forIntern.members.find((m) => m.isOwner)?.id).toBe(team.adminId);
  });

  it("shows no other team, nobody revoked, and no email", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    const gone = await team.addMember("Gone", "member", "revoked");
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
      membersCanEditPrompts: true,
      membersCanAssign: false,
    });
  });

  it("changes only what's sent, and is audited", async () => {
    const team = await makeTeam();
    const res = await as(team.adminId, "/api/team/settings", {
      method: "PATCH",
      body: { membersCanAssign: true },
    });
    expect(res.status).toBe(200);
    expect(await settings(team.teamId)).toMatchObject({
      membersCanEditPrompts: true,
      membersCanAssign: true,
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
      body: { membersCanAssign: true },
    });
    expect((await settings(other.teamId))?.membersCanAssign).toBe(false);
  });

  it.each([[{}], [{ membersCanAssign: "yes" }], [{ teamCode: "HACKED-1" }], [{ name: "Hacked" }]])(
    "rejects %j",
    async (body) => {
      const team = await makeTeam();
      const res = await as(team.adminId, "/api/team/settings", { method: "PATCH", body });
      expect(res.status).toBe(400);
      expect((await settings(team.teamId))?.name).toBe("Team");
    },
  );
});

describe("endInternships", () => {
  it("signs out people past their end date and marks them ended", async () => {
    const team = await makeTeam();
    const now = Date.now();
    const ended = await team.addMember("Ended", "member", "active", now - 1);
    const waiting = await team.addMember("Never joined", "member", "invited", now - 1);
    const staying = await team.addMember("Staying", "member", "active", now + 60 * MINUTE);
    const forever = await team.addMember("No end date", "lead");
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

    expect(await endInternships(db(), now)).toBeGreaterThanOrEqual(2);

    expect(await db().select().from(sessions).where(eq(sessions.memberId, ended))).toEqual([]);
    expect(
      await db().select().from(pushSubscriptions).where(eq(pushSubscriptions.memberId, ended)),
    ).toEqual([]);
    expect(await db().select().from(sessions).where(eq(sessions.memberId, staying))).toHaveLength(
      1,
    );
    expect(await db().select().from(sessions).where(eq(sessions.memberId, forever))).toHaveLength(
      1,
    );
    const status = async (id: string) =>
      (await db().select().from(members).where(eq(members.id, id)))[0]?.status;
    expect(await status(ended)).toBe("ended");
    expect(await status(waiting)).toBe("ended");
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
    await team.addMember("Ended", "member", "active", now - 1);
    await endInternships(db(), now);
    expect(await endInternships(db(), now)).toBe(0);
  });

  it("treats exactly the end time as ended", async () => {
    const team = await makeTeam();
    const now = Date.now();
    const id = await team.addMember("Edge", "member", "active", now);
    await endInternships(db(), now);
    const [row] = await db().select().from(members).where(eq(members.id, id));
    expect(row?.status).toBe("ended");
  });

  it("handles a batch per run, and the next run continues", async () => {
    const team = await makeTeam();
    const now = Date.now();
    for (let i = 0; i < 30; i++) await team.addMember(`E${i}`, "member", "active", now - 1);
    const first = await endInternships(db(), now);
    expect(first).toBeLessThanOrEqual(25);
    let total = first;
    for (let run = 0; run < 3; run++) total += await endInternships(db(), now);
    expect(total).toBeGreaterThanOrEqual(30);
    expect(await endInternships(db(), now)).toBe(0);
  });
});
