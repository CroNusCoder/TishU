import { listMembersResponseSchema, memberResponseSchema } from "@tishu/shared";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  auditLog,
  members,
  pairingCodes,
  projectAccess,
  pushSubscriptions,
  sessions,
  users,
} from "../src/db/schema";
import { as, call, db, errorBody, makeTeam, signIn } from "./helpers";

let counter = 0;
const uniqueEmail = (name = "person") => `${name}-${Date.now()}-${(counter += 1)}@example.com`;

async function addMember(actorId: string, body: Record<string, unknown> = {}) {
  const res = await as(actorId, "/api/members", {
    body: { name: "New Person", email: uniqueEmail(), role: "member", ...body },
  });
  expect(res.status, await res.clone().text()).toBe(201);
  return memberResponseSchema.parse(await res.json()).member;
}

const edit = (actorId: string, id: string, body: Record<string, unknown>) =>
  as(actorId, `/api/members/${id}`, { method: "PATCH", body });
const action = (actorId: string, id: string, name: "revoke" | "restore" | "reset-sign-in") =>
  as(actorId, `/api/members/${id}/${name}`, { body: {} });

const row = async (id: string) => (await db().select().from(members).where(eq(members.id, id)))[0];

/** A session, a device waiting to pair and a push subscription: everything sign-out should remove. */
async function signedInEverywhere(teamId: string, memberId: string) {
  const session = await signIn(memberId);
  const now = Date.now();
  await db()
    .insert(pushSubscriptions)
    .values({
      id: `p-${session.row.id}`,
      teamId,
      memberId,
      sessionId: session.row.id,
      platform: "web",
      createdAt: now,
    });
  await db()
    .insert(pairingCodes)
    .values({
      id: `pc-${session.row.id}`,
      teamId,
      memberId,
      codeHash: `hash-${session.row.id}`,
      expiresAt: now + 60_000,
      createdAt: now,
    });
  return session;
}

async function expectSignedOut(memberId: string) {
  expect(await db().select().from(sessions).where(eq(sessions.memberId, memberId))).toEqual([]);
  expect(
    await db().select().from(pushSubscriptions).where(eq(pushSubscriptions.memberId, memberId)),
  ).toEqual([]);
  expect(await db().select().from(pairingCodes).where(eq(pairingCodes.memberId, memberId))).toEqual(
    [],
  );
}

describe("add member", () => {
  it("saves the details, a normalised email and project access, and makes no code", async () => {
    const team = await makeTeam();
    const email = uniqueEmail("meghana");
    const res = await as(team.adminId, "/api/members", {
      body: {
        name: "  Meghana Reddy ",
        email: `  ${email.toUpperCase()} `,
        role: "member",
        endsOn: "2099-01-31",
        projectIds: [team.projectA, team.projectB, team.projectA],
      },
    });
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(text).not.toMatch(/code/i);
    const { member } = memberResponseSchema.parse(JSON.parse(text));
    expect(member).toMatchObject({
      name: "Meghana Reddy",
      email,
      role: "member",
      status: "invited",
      linked: false,
      // The end of 31 January in the team's timezone, Asia/Kolkata.
      endsOn: Date.UTC(2099, 0, 31, 18, 29, 59, 999),
      deviceCount: 0,
    });
    expect(member.projects.map((p) => p.id).sort()).toEqual([team.projectA, team.projectB].sort());
  });

  it.each(["admin", "owner"] as const)("gives a new %s no per-project rows", async (role) => {
    const team = await makeTeam();
    const member = await addMember(team.adminId, { role, projectIds: [team.projectA] });
    expect(
      await db().select().from(projectAccess).where(eq(projectAccess.memberId, member.id)),
    ).toEqual([]);
  });

  it("refuses an address already in the team, whatever its case", async () => {
    const team = await makeTeam();
    const email = uniqueEmail();
    await addMember(team.adminId, { email });
    const res = await as(team.adminId, "/api/members", {
      body: { name: "Twin", email: email.toUpperCase(), role: "member" },
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual(errorBody("email_taken"));
    // Another team may invite the same person.
    const other = await makeTeam();
    await addMember(other.adminId, { email });
  });

  it.each([
    [{ name: "" }],
    [{ email: undefined }],
    [{ email: "" }],
    [{ email: "not-an-email" }],
    [{ role: "intern" }],
    [{ role: "boss" }],
    [{ endsOn: "2001-01-01" }],
    [{ endsOn: "not-a-date" }],
    [{ codeExpiresInHours: 48 }],
  ])("rejects %j", async (body) => {
    const team = await makeTeam();
    const res = await as(team.adminId, "/api/members", {
      body: { name: "X", email: uniqueEmail(), role: "member", ...body },
    });
    expect(res.status).toBe(400);
  });

  it("rejects invalid JSON", async () => {
    const team = await makeTeam();
    const { token } = await signIn(team.adminId);
    const res = await call("/api/members", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(errorBody("bad_json"));
  });

  it("offers leaf projects as options, not the branches above them, and no team code", async () => {
    const team = await makeTeam();
    const branch = await team.addProject("Branch");
    const leaf = await team.addProject("Leaf", branch);
    const options = (await (await as(team.adminId, "/api/members/options")).json()) as {
      teamName: string;
      projects: { id: string }[];
    };
    const ids = options.projects.map((p) => p.id);
    expect(ids).toContain(leaf);
    expect(ids).not.toContain(branch);
    expect(options).toEqual({
      teamName: "Team",
      timeZone: "Asia/Kolkata",
      projects: expect.any(Array),
    });
  });
});

describe("who manages whom", () => {
  it("an admin adds and manages leads, members and guests, but not owners or admins", async () => {
    const team = await makeTeam();
    const admin = await team.addMember("Admin two", "admin");
    for (const role of ["lead", "member", "guest"]) {
      const added = await addMember(admin, { role });
      expect((await edit(admin, added.id, { name: "Renamed" })).status).toBe(200);
    }
    for (const role of ["owner", "admin"]) {
      const res = await as(admin, "/api/members", {
        body: { name: "X", email: uniqueEmail(), role },
      });
      expect(res.status, role).toBe(403);
    }
    const otherAdmin = await team.addMember("Admin three", "admin");
    expect((await edit(admin, otherAdmin, { name: "Nope" })).status).toBe(403);
    expect((await action(admin, team.adminId, "revoke")).status).toBe(403);
    expect((await action(admin, otherAdmin, "reset-sign-in")).status).toBe(403);
    // Nor promote anyone to admin.
    expect((await edit(admin, team.internId, { role: "admin" })).status).toBe(403);
    expect((await row(team.internId))?.role).toBe("member");
  });

  it("an owner manages everyone, owners and admins included", async () => {
    const team = await makeTeam();
    const admin = await team.addMember("Admin two", "admin");
    expect((await edit(team.adminId, admin, { role: "lead" })).status).toBe(200);
    expect((await edit(team.adminId, team.internId, { role: "owner" })).status).toBe(200);
    expect((await row(team.internId))?.role).toBe("owner");
    expect((await action(team.adminId, team.internId, "revoke")).status).toBe(200);
  });

  it("nobody changes their own role or email, or revokes or resets themselves", async () => {
    const team = await makeTeam();
    for (const body of [{ role: "admin" }, { email: uniqueEmail() }]) {
      const res = await edit(team.adminId, team.adminId, body);
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual(errorBody("not_yourself"));
    }
    for (const name of ["revoke", "reset-sign-in"] as const) {
      expect((await action(team.adminId, team.adminId, name)).status).toBe(409);
    }
    // Their own name and end date are fine.
    expect((await edit(team.adminId, team.adminId, { name: "Founder" })).status).toBe(200);
  });

  it("an owner can step another owner down; the team keeps the owner who did it", async () => {
    const team = await makeTeam();
    const second = await team.addMember("Second owner", "owner");
    expect((await edit(team.adminId, second, { role: "admin" })).status).toBe(200);
    const owners = await db()
      .select()
      .from(members)
      .where(and(eq(members.teamId, team.teamId), eq(members.role, "owner")));
    expect(owners.map((m) => m.id)).toEqual([team.adminId]);
  });
});

describe("edit", () => {
  it("changes name, projects and end date", async () => {
    const team = await makeTeam();
    const res = await edit(team.adminId, team.internId, {
      name: "Asha R",
      projectIds: [team.projectB],
      endsOn: "2099-06-30",
    });
    expect(res.status).toBe(200);
    const { member } = memberResponseSchema.parse(await res.json());
    expect(member).toMatchObject({
      name: "Asha R",
      endsOn: Date.UTC(2099, 5, 30, 18, 29, 59, 999),
    });
    expect(member.projects.map((p) => p.id)).toEqual([team.projectB]);
    // No end date at all.
    await edit(team.adminId, team.internId, { endsOn: null });
    expect((await row(team.internId))?.endsOn).toBeNull();
  });

  it("a new email unlinks their Google account, signs them out and makes them invited again", async () => {
    const team = await makeTeam();
    const userId = `u-${team.internId}`;
    await db()
      .insert(users)
      .values({
        id: userId,
        googleSub: `sub-${userId}`,
        email: "old@example.com",
        name: "Old",
        createdAt: Date.now(),
      });
    await db()
      .update(members)
      .set({ userId, email: uniqueEmail("old") })
      .where(eq(members.id, team.internId));
    await signedInEverywhere(team.teamId, team.internId);

    const email = uniqueEmail("new");
    const res = await edit(team.adminId, team.internId, { email });
    expect(res.status).toBe(200);
    expect(await row(team.internId)).toMatchObject({ email, userId: null, status: "invited" });
    await expectSignedOut(team.internId);
  });

  it("the same email again changes nothing about sign-in", async () => {
    const team = await makeTeam();
    const email = uniqueEmail();
    await db().update(members).set({ email }).where(eq(members.id, team.internId));
    const { token } = await signIn(team.internId);
    expect((await edit(team.adminId, team.internId, { email: email.toUpperCase() })).status).toBe(
      200,
    );
    expect((await call("/api/me", { headers: { authorization: `Bearer ${token}` } })).status).toBe(
      200,
    );
  });

  it("a role change counts on their next request", async () => {
    const team = await makeTeam();
    const admin = await team.addMember("Admin two", "admin");
    expect((await as(admin, "/api/members")).status).toBe(200);
    await edit(team.adminId, admin, { role: "member", projectIds: [team.projectA] });
    expect((await as(admin, "/api/members")).status).toBe(404);
  });

  it("refuses an email another member has, and an empty edit", async () => {
    const team = await makeTeam();
    const email = uniqueEmail();
    await db().update(members).set({ email }).where(eq(members.id, team.memberId));
    expect((await edit(team.adminId, team.internId, { email })).status).toBe(409);
    expect((await edit(team.adminId, team.internId, {})).status).toBe(400);
    expect((await edit(team.adminId, team.internId, { status: "active" })).status).toBe(400);
  });

  it("an ended member given a later end date comes back as invited", async () => {
    const team = await makeTeam();
    const ended = await team.addMember("Ended", "member", "ended", Date.now() - 1000);
    await edit(team.adminId, ended, { endsOn: "2099-01-01" });
    expect((await row(ended))?.status).toBe("invited");
  });
});

describe("revoke and restore", () => {
  it("revoke signs them out everywhere and remembers where they were", async () => {
    const team = await makeTeam();
    await signedInEverywhere(team.teamId, team.internId);
    const res = await action(team.adminId, team.internId, "revoke");
    expect(res.status).toBe(200);
    expect(memberResponseSchema.parse(await res.json()).member.status).toBe("revoked");
    expect(await row(team.internId)).toMatchObject({
      status: "revoked",
      statusBeforeRevoke: "active",
    });
    await expectSignedOut(team.internId);
    expect((await action(team.adminId, team.internId, "revoke")).status).toBe(409);
  });

  it("restore returns them to their previous status", async () => {
    const team = await makeTeam();
    await action(team.adminId, team.internId, "revoke");
    const res = await action(team.adminId, team.internId, "restore");
    expect(res.status).toBe(200);
    expect(await row(team.internId)).toMatchObject({ status: "active", statusBeforeRevoke: null });
    const invited = await team.addMember("Never signed in", "member", "invited");
    await action(team.adminId, invited, "revoke");
    await action(team.adminId, invited, "restore");
    expect((await row(invited))?.status).toBe("invited");
    expect((await action(team.adminId, team.internId, "restore")).status).toBe(409);
  });

  it("restore keeps someone past their end date as ended", async () => {
    const team = await makeTeam();
    const id = await team.addMember("Was ended", "member", "active", Date.now() + 60_000);
    await action(team.adminId, id, "revoke");
    await db()
      .update(members)
      .set({ endsOn: Date.now() - 1 })
      .where(eq(members.id, id));
    await action(team.adminId, id, "restore");
    expect((await row(id))?.status).toBe("ended");
  });
});

describe("reset sign-in", () => {
  it("unlinks the account and signs them out, but keeps them on the team", async () => {
    const team = await makeTeam();
    const userId = `u-${team.memberId}`;
    await db()
      .insert(users)
      .values({
        id: userId,
        googleSub: `sub-${userId}`,
        email: "lead@example.com",
        name: "Lead",
        createdAt: Date.now(),
      });
    await db().update(members).set({ userId }).where(eq(members.id, team.memberId));
    await signedInEverywhere(team.teamId, team.memberId);
    const res = await action(team.adminId, team.memberId, "reset-sign-in");
    expect(res.status).toBe(200);
    expect(memberResponseSchema.parse(await res.json()).member).toMatchObject({
      linked: false,
      status: "invited",
      role: "lead",
    });
    await expectSignedOut(team.memberId);
  });
});

describe("other teams", () => {
  it("a manager gets 404 for another team's member on every route", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    for (const name of ["revoke", "restore", "reset-sign-in"] as const) {
      expect((await action(team.adminId, other.internId, name)).status).toBe(404);
    }
    expect((await edit(team.adminId, other.internId, { name: "Hacked" })).status).toBe(404);
    expect(await row(other.internId)).toMatchObject({ status: "active", name: "Intern" });
  });

  it("a manager can't give access to another team's project", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    const res = await as(team.adminId, "/api/members", {
      body: {
        name: "X",
        email: uniqueEmail(),
        role: "member",
        projectIds: [team.projectA, other.projectA],
      },
    });
    expect(res.status).toBe(400);
    expect((await edit(team.adminId, team.internId, { projectIds: [other.projectA] })).status).toBe(
      400,
    );
  });

  it("the list shows only this team, with your id and role", async () => {
    const team = await makeTeam();
    const other = await makeTeam("Elsewhere");
    const list = listMembersResponseSchema.parse(
      await (await as(team.adminId, "/api/members")).json(),
    );
    expect(list.youId).toBe(team.adminId);
    expect(list.yourRole).toBe("owner");
    expect(list.members.map((m) => m.id)).not.toContain(other.adminId);
  });
});

describe("audit log", () => {
  const entries = (teamId: string, target: string) =>
    db()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.teamId, teamId), eq(auditLog.target, target)));

  it("records each change with who and when", async () => {
    const team = await makeTeam();
    const before = Date.now();
    const member = await addMember(team.adminId);
    await edit(team.adminId, member.id, { role: "lead" });
    await edit(team.adminId, member.id, { email: uniqueEmail() });
    await edit(team.adminId, member.id, { name: "Renamed" });
    await action(team.adminId, member.id, "reset-sign-in");
    await action(team.adminId, member.id, "revoke");
    await action(team.adminId, member.id, "restore");
    const rows = await entries(team.teamId, member.id);
    expect(rows.map((r) => r.action)).toEqual([
      "member.added",
      "member.role_changed",
      "member.email_changed",
      "member.edited",
      "member.sign_in_reset",
      "member.revoked",
      "member.restored",
    ]);
    for (const entry of rows) {
      expect(entry.actorId).toBe(team.adminId);
      expect(entry.at).toBeGreaterThanOrEqual(before);
    }
  });

  it("writes nothing when the request fails", async () => {
    const team = await makeTeam();
    await action(team.memberId, team.internId, "revoke");
    await edit(team.adminId, team.internId, { email: "not-an-email" });
    expect(await entries(team.teamId, team.internId)).toEqual([]);
  });
});
