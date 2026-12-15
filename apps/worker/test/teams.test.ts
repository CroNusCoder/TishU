import { MAX_TEAMS_CREATED_PER_USER, TEAMS_PER_IP_PER_DAY } from "@tishu/shared";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { ulid } from "ulid";
import { describe, expect, it } from "vitest";
import {
  auditLog,
  checklistItems,
  guides,
  members,
  projects,
  pushSubscriptions,
  sessions,
  setupGrants,
  taskGuides,
  tasks,
  teams,
  users,
  waitlist,
} from "../src/db/schema";
import { sha256Hex } from "../src/lib/crypto";
import { creationBlock } from "../src/lib/teams";
import { cookieFrom, googleSignIn } from "./google";
import { as, call, db, errorBody, makeTeam, randomIp, signIn, userFor } from "./helpers";

const ORIGIN = { origin: "https://tishu.test" };
let counter = 0;
const unique = (base: string) => `${base}-${(counter += 1)}-${ulid().slice(-6).toLowerCase()}`;

const newTeam = (overrides: Record<string, unknown> = {}) => {
  const slug = unique("team");
  return {
    name: `Team ${slug}`,
    slug,
    timezone: "Europe/Berlin",
    taskPrefix: "TST",
    ...overrides,
  };
};

const approve = async (email: string, approved = true) => {
  await db()
    .insert(waitlist)
    .values({
      id: ulid(),
      email,
      teamSize: "2-5",
      approvedAt: approved ? Date.now() : null,
      createdAt: Date.now(),
    })
    .onConflictDoNothing();
};

/** Signs in with Google as someone in no team and returns the setup grant's cookie. */
async function setupCookie(email: string) {
  const result = await googleSignIn(email);
  expect(result.location).toMatch(/error=not_invited/);
  expect(result.session).toBeUndefined();
  const token = cookieFrom(result.res, "tishu_setup");
  expect(token).toBeTruthy();
  return `tishu_setup=${token}`;
}

const setupState = (cookie: string) => call("/api/setup", { headers: { cookie } });
const setupCreate = (cookie: string, body: unknown, ip = randomIp()) =>
  call("/api/setup/team", {
    body,
    headers: { ...ORIGIN, cookie, "cf-connecting-ip": ip },
  });

const bearerCall = (token: string, path: string, body?: unknown) =>
  call(path, { body, headers: { ...ORIGIN, authorization: `Bearer ${token}` } });

describe("the setup grant (step 5.01)", () => {
  it("is what a Google sign-in with no team gets: hashed, 30 minutes, only for /api/setup", async () => {
    const email = `${unique("nobody")}@example.com`;
    const result = await googleSignIn(email);
    const header = result.res.headers
      .getSetCookie()
      .find((line) => line.startsWith("tishu_setup="));
    expect(header).toMatch(/HttpOnly/);
    expect(header).toMatch(/Secure/);
    expect(header).toMatch(/Path=\/api\/setup/);
    expect(header).toMatch(/Max-Age=1800/);
    const token = cookieFrom(result.res, "tishu_setup") ?? "";
    const [grant] = await db()
      .select()
      .from(setupGrants)
      .where(eq(setupGrants.tokenHash, await sha256Hex(token)));
    expect(grant).toBeDefined();
    expect(grant?.tokenHash).not.toContain(token);
  });

  it("opens nothing else: no session, and the API still answers 401", async () => {
    const cookie = await setupCookie(`${unique("nobody")}@example.com`);
    expect((await call("/api/me", { headers: { cookie } })).status).toBe(401);
    expect((await call("/api/teams", { headers: { cookie } })).status).toBe(401);
  });

  it("answers 401 without a grant, with a made-up one, and once it has run out", async () => {
    expect((await setupState("")).status).toBe(401);
    expect((await setupState("tishu_setup=made-up")).status).toBe(401);
    const email = `${unique("late")}@example.com`;
    const cookie = await setupCookie(email);
    await db()
      .update(setupGrants)
      .set({ expiresAt: Date.now() - 1 })
      .where(eq(setupGrants.tokenHash, await sha256Hex(cookie.split("=")[1] ?? "")));
    expect((await setupState(cookie)).status).toBe(401);
    expect((await setupCreate(cookie, newTeam())).status).toBe(401);
  });
});

describe("creating a team from the sign-in screen", () => {
  it("is refused off the waitlist and while pending, and allowed once approved", async () => {
    const email = `${unique("ana")}@example.com`;
    const cookie = await setupCookie(email);

    let res = await setupState(cookie);
    expect(await res.json()).toEqual({
      email,
      name: "Signed In Person",
      canCreate: false,
      blocked: "not_on_waitlist",
    });
    res = await setupCreate(cookie, newTeam());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(errorBody("not_on_waitlist"));

    await approve(email, false);
    expect(await (await setupState(cookie)).json()).toMatchObject({ blocked: "waitlist_pending" });
    expect((await setupCreate(cookie, newTeam())).status).toBe(403);

    await db().update(waitlist).set({ approvedAt: Date.now() }).where(eq(waitlist.email, email));
    expect(await (await setupState(cookie)).json()).toMatchObject({
      canCreate: true,
      blocked: null,
    });
  });

  it("makes the team, its owner, the sample and a session, and ends the grant", async () => {
    const email = `${unique("bo")}@example.com`;
    await approve(email);
    const cookie = await setupCookie(email);
    const body = newTeam({ name: "  Bo's Lab ", taskPrefix: "BOL" });
    const res = await setupCreate(cookie, body);
    expect(res.status).toBe(201);
    const { teamId } = (await res.json()) as { teamId: string };
    const session = cookieFrom(res, "tishu_session");
    expect(session).toBeTruthy();
    expect(res.headers.getSetCookie().some((h) => h.startsWith("tishu_setup=;"))).toBe(true);
    // The grant is used up.
    expect((await setupState(cookie)).status).toBe(401);

    const [team] = await db().select().from(teams).where(eq(teams.id, teamId));
    expect(team).toMatchObject({
      name: "Bo's Lab",
      slug: body.slug,
      taskPrefix: "BOL",
      timezone: "Europe/Berlin",
      taskSeq: 1,
    });
    const [owner] = await db().select().from(members).where(eq(members.teamId, teamId));
    expect(owner).toMatchObject({ role: "owner", status: "active", email });
    expect(team?.createdBy).toBe(owner?.userId);

    const sampleTasks = await db().select().from(tasks).where(eq(tasks.teamId, teamId));
    expect(sampleTasks).toEqual([
      expect.objectContaining({ number: 1, assigneeId: owner?.id, status: "todo" }),
    ]);
    expect(await db().select().from(projects).where(eq(projects.teamId, teamId))).toHaveLength(1);
    expect(await db().select().from(guides).where(eq(guides.teamId, teamId))).toHaveLength(1);
    expect(
      await db().select().from(checklistItems).where(eq(checklistItems.teamId, teamId)),
    ).toHaveLength(5);
    expect(await db().select().from(taskGuides).where(eq(taskGuides.teamId, teamId))).toHaveLength(
      1,
    );
    const audit = await db().select().from(auditLog).where(eq(auditLog.teamId, teamId));
    expect(audit.map((row) => row.action)).toEqual(["team.created"]);

    // The new session is in the new team.
    const me = await call("/api/me", { headers: { cookie: `tishu_session=${session}` } });
    expect(await me.json()).toMatchObject({
      member: { role: "owner" },
      team: { name: "Bo's Lab", timezone: "Europe/Berlin" },
    });
  });

  it("refuses a taken slug, a bad body and a reserved slug, without counting them", async () => {
    const taken = newTeam();
    const first = `${unique("cy")}@example.com`;
    await approve(first);
    expect((await setupCreate(await setupCookie(first), taken)).status).toBe(201);

    const email = `${unique("di")}@example.com`;
    await approve(email);
    const cookie = await setupCookie(email);
    const ip = randomIp();
    let res = await setupCreate(cookie, { ...newTeam(), slug: taken.slug }, ip);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual(errorBody("slug_taken"));
    for (const bad of [
      { ...newTeam(), slug: "admin" },
      { ...newTeam(), timezone: "Mars/Base" },
      { ...newTeam(), taskPrefix: "lower" },
      { ...newTeam(), role: "owner" },
      { name: "No slug" },
    ]) {
      expect((await setupCreate(cookie, bad, ip)).status).toBe(400);
    }
    // None of those used up a creation: this one still goes through from the same address.
    res = await setupCreate(cookie, newTeam(), ip);
    expect(res.status).toBe(201);
  });
});

describe("creation limits", () => {
  it("allow 3 new teams a day per account, then 429", async () => {
    const { adminId } = await makeTeam(unique("limits"));
    const { userId } = await userFor(adminId);
    const email = (await db().select().from(users).where(eq(users.id, userId)))[0]?.email ?? "";
    await approve(email);
    const { token } = await signIn(adminId);
    for (let i = 0; i < 3; i += 1) {
      expect((await bearerCall(token, "/api/teams", newTeam())).status).toBe(201);
    }
    const res = await bearerCall(token, "/api/teams", newTeam());
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual(errorBody("rate_limited"));
  });

  it(`allow ${TEAMS_PER_IP_PER_DAY} new teams a day from one address, whoever is signed in`, async () => {
    const ip = randomIp();
    for (let i = 0; i < TEAMS_PER_IP_PER_DAY; i += 1) {
      const email = `${unique("ip")}@example.com`;
      await approve(email);
      expect((await setupCreate(await setupCookie(email), newTeam(), ip)).status).toBe(201);
    }
    const email = `${unique("ip")}@example.com`;
    await approve(email);
    expect((await setupCreate(await setupCookie(email), newTeam(), ip)).status).toBe(429);
  });

  it(`stop at ${MAX_TEAMS_CREATED_PER_USER} teams an account has created, in either mode`, async () => {
    const userId = ulid();
    const email = `${unique("many")}@example.com`;
    await db()
      .insert(users)
      .values({
        id: userId,
        googleSub: `sub-${userId}`,
        email,
        name: "Many",
        createdAt: Date.now(),
      });
    await approve(email);
    for (let i = 0; i < MAX_TEAMS_CREATED_PER_USER; i += 1) {
      await db()
        .insert(teams)
        .values({ id: ulid(), name: "Made", createdBy: userId, changedAt: 0, createdAt: 0 });
    }
    const user = { id: userId, email };
    expect(await creationBlock(db(), { TEAM_CREATION: "waitlist" }, user)).toBe("too_many_teams");
    expect(await creationBlock(db(), { TEAM_CREATION: "open" }, user)).toBe("too_many_teams");
  });

  it("in open mode let anyone create, and in waitlist mode only approved addresses", async () => {
    const user = { id: ulid(), email: `${unique("open")}@example.com` };
    expect(await creationBlock(db(), { TEAM_CREATION: "open" }, user)).toBeNull();
    expect(await creationBlock(db(), { TEAM_CREATION: "waitlist" }, user)).toBe("not_on_waitlist");
    // Anything else is read as the stricter setting.
    expect(await creationBlock(db(), { TEAM_CREATION: "yes" }, user)).toBe("not_on_waitlist");
    expect(await creationBlock(db(), {}, user)).toBe("not_on_waitlist");
    expect(env.TEAM_CREATION).toBe("waitlist");
  });
});

/** One person who is the owner of team A and a member of team B. */
async function twoTeams() {
  const a = await makeTeam(unique("Alpha"));
  const b = await makeTeam(unique("Beta"));
  const { userId } = await userFor(a.adminId);
  const inB = await b.addMember("Same person", "member");
  await db().update(members).set({ userId }).where(eq(members.id, inB));
  await b.grant(inB, b.projectA);
  const taskIn = async (team: typeof a, assigneeId: string) => {
    const id = ulid();
    await db()
      .insert(tasks)
      .values({
        id,
        teamId: team.teamId,
        projectId: team.projectA,
        title: `Task in ${team.teamId}`,
        assigneeId,
        createdBy: team.adminId,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    return id;
  };
  const taskA = await taskIn(a, a.adminId);
  const taskB = await taskIn(b, inB);
  const { token } = await signIn(a.adminId);
  return { a, b, inB, userId, token, taskA, taskB };
}

describe("switching teams", () => {
  it("lists the account's live teams, marking the current one", async () => {
    const { a, b, token } = await twoTeams();
    const res = await bearerCall(token, "/api/teams");
    const body = (await res.json()) as { teams: { id: string; role: string; current: boolean }[] };
    expect(body.teams).toEqual([
      expect.objectContaining({ id: a.teamId, role: "owner", current: true }),
      expect.objectContaining({ id: b.teamId, role: "member", current: false }),
    ]);
  });

  it("moves this session only, and never leaks data between the two teams", async () => {
    const { a, b, inB, token, taskA, taskB, userId } = await twoTeams();
    const other = await signIn(a.adminId);

    expect((await bearerCall(token, `/api/tasks/${taskA}`)).status).toBe(200);
    expect((await bearerCall(token, `/api/tasks/${taskB}`)).status).toBe(404);

    const res = await bearerCall(token, "/api/teams/switch", { teamId: b.teamId });
    expect(res.status).toBe(200);

    const me = (await (await bearerCall(token, "/api/me")).json()) as {
      member: { id: string; role: string };
    };
    expect(me.member).toMatchObject({ id: inB, role: "member" });
    expect((await bearerCall(token, `/api/tasks/${taskB}`)).status).toBe(200);
    expect((await bearerCall(token, `/api/tasks/${taskA}`)).status).toBe(404);
    const list = (await (await bearerCall(token, "/api/tasks")).json()) as {
      tasks: { id: string }[];
    };
    expect(list.tasks.map((t) => t.id)).toEqual([taskB]);
    // As a member of B they can't do what they could as A's owner.
    expect((await bearerCall(token, "/api/members")).status).toBe(404);

    // Their other device stays where it was.
    const otherMe = (await (await bearerCall(other.token, "/api/me")).json()) as {
      member: { id: string };
    };
    expect(otherMe.member.id).toBe(a.adminId);
    const [user] = await db().select().from(users).where(eq(users.id, userId));
    expect(user?.currentTeamId).toBe(b.teamId);
  });

  it("refuses a team they aren't in, have left, or were revoked from, with the same 404", async () => {
    const { b, inB, token } = await twoTeams();
    const stranger = await makeTeam(unique("Stranger"));
    for (const teamId of [stranger.teamId, ulid()]) {
      const res = await bearerCall(token, "/api/teams/switch", { teamId });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(errorBody("not_found"));
    }
    for (const change of [
      { status: "revoked" as const },
      { status: "ended" as const },
      { status: "active" as const, endsOn: Date.now() - 1000 },
    ]) {
      await db().update(members).set(change).where(eq(members.id, inB));
      expect((await bearerCall(token, "/api/teams/switch", { teamId: b.teamId })).status).toBe(404);
    }
  });

  it("drops this device's push subscription, which belonged to the old team", async () => {
    const { a, b, token } = await twoTeams();
    const [session] = await db()
      .select()
      .from(sessions)
      .where(eq(sessions.tokenHash, await sha256Hex(token)));
    await db()
      .insert(pushSubscriptions)
      .values({
        id: ulid(),
        teamId: a.teamId,
        memberId: a.adminId,
        sessionId: session?.id ?? "",
        platform: "web",
        endpoint: "https://push.example/1",
        createdAt: Date.now(),
      });
    await bearerCall(token, "/api/teams/switch", { teamId: b.teamId });
    expect(
      await db().select().from(pushSubscriptions).where(eq(pushSubscriptions.memberId, a.adminId)),
    ).toEqual([]);
  });
});

describe("leaving a team", () => {
  it("ends the membership, signs out their other devices there and moves this one on", async () => {
    const { a, b, inB, token } = await twoTeams();
    await bearerCall(token, "/api/teams/switch", { teamId: b.teamId });
    const otherInB = await signIn(inB);

    const res = await bearerCall(token, "/api/teams/leave", {});
    expect(await res.json()).toEqual({ ok: true, next: "team" });
    const [row] = await db().select().from(members).where(eq(members.id, inB));
    expect(row).toMatchObject({ status: "ended", endsOn: expect.any(Number) });
    expect((await bearerCall(otherInB.token, "/api/me")).status).toBe(401);
    const me = (await (await bearerCall(token, "/api/me")).json()) as { member: { id: string } };
    expect(me.member.id).toBe(a.adminId);
    const audit = await db()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.teamId, b.teamId), eq(auditLog.action, "member.left")));
    expect(audit).toHaveLength(1);
  });

  it("signs them out when it was their last team", async () => {
    const team = await makeTeam(unique("Solo"));
    const { token } = await signIn(team.internId);
    const res = await bearerCall(token, "/api/teams/leave", {});
    expect(await res.json()).toEqual({ ok: true, next: "signed_out" });
    expect((await bearerCall(token, "/api/me")).status).toBe(401);
  });

  it("refuses the only owner, and lets an owner go when another owner remains", async () => {
    const team = await makeTeam(unique("Owners"));
    const { token } = await signIn(team.adminId);
    let res = await bearerCall(token, "/api/teams/leave", {});
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual(errorBody("sole_owner"));
    await team.addMember("Second owner", "owner");
    res = await bearerCall(token, "/api/teams/leave", {});
    expect(res.status).toBe(200);
  });
});

describe("transferring ownership", () => {
  it("makes the target the owner and the old owner an admin, in one go", async () => {
    const team = await makeTeam(unique("Hand"));
    await userFor(team.memberId);
    const res = await as(team.adminId, "/api/teams/transfer", {
      body: { memberId: team.memberId },
      headers: ORIGIN,
    });
    expect(res.status).toBe(200);
    const rows = await db().select().from(members).where(eq(members.teamId, team.teamId));
    const roleOf = (id: string) => rows.find((r) => r.id === id)?.role;
    expect(roleOf(team.memberId)).toBe("owner");
    expect(roleOf(team.adminId)).toBe("admin");
    expect(rows.filter((r) => r.role === "owner")).toHaveLength(1);
    // The old owner can no longer hand it on again.
    const again = await as(team.adminId, "/api/teams/transfer", {
      body: { memberId: team.internId },
      headers: ORIGIN,
    });
    expect(again.status).toBe(404);
  });

  it("is only for owners, and only to an active, signed-in, non-guest member of this team", async () => {
    const team = await makeTeam(unique("Rules"));
    const other = await makeTeam(unique("Elsewhere"));
    await userFor(other.memberId);
    const invited = await team.addMember("Invited", "member", "invited");
    const guest = await team.addMember("Guest", "guest");
    await userFor(guest);
    const ended = await team.addMember("Ended", "member", "ended");
    await userFor(ended);

    for (const id of [team.memberId, team.internId]) {
      const res = await as(id, "/api/teams/transfer", {
        body: { memberId: team.internId },
        headers: ORIGIN,
      });
      expect(res.status).toBe(404);
    }
    const send = (memberId: string) =>
      as(team.adminId, "/api/teams/transfer", { body: { memberId }, headers: ORIGIN });
    expect((await send(other.memberId)).status).toBe(404);
    expect((await send(team.adminId)).status).toBe(409);
    for (const id of [invited, guest, ended]) {
      const res = await send(id);
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual(errorBody("not_eligible"));
    }
    const [owner] = await db().select().from(members).where(eq(members.id, team.adminId));
    expect(owner?.role).toBe("owner");
  });
});

describe("the setup checklist", () => {
  it("ticks each item from the team's own work, never the sample, and can be dismissed", async () => {
    const email = `${unique("check")}@example.com`;
    await approve(email);
    const res = await setupCreate(await setupCookie(email), newTeam());
    const { teamId } = (await res.json()) as { teamId: string };
    const token = cookieFrom(res, "tishu_session") ?? "";
    const checklist = async () =>
      (
        (await (await bearerCall(token, "/api/teams/checklist")).json()) as {
          checklist: { items: { key: string; done: boolean }[] } | null;
        }
      ).checklist;

    expect(await checklist()).toEqual({
      items: [
        { key: "invite", done: false },
        { key: "tree", done: false },
        { key: "guide", done: false },
        { key: "assign", done: false },
      ],
    });

    const [owner] = await db().select().from(members).where(eq(members.teamId, teamId));
    const personId = ulid();
    await db()
      .insert(members)
      .values({ id: personId, teamId, name: "New", role: "member", createdAt: Date.now() });
    const projectId = ulid();
    await db()
      .insert(projects)
      .values({ id: projectId, teamId, name: "Real work", createdAt: Date.now() });
    expect((await checklist())?.items.filter((i) => i.done).map((i) => i.key)).toEqual([
      "invite",
      "tree",
    ]);
    await db()
      .insert(tasks)
      .values({
        id: ulid(),
        teamId,
        projectId,
        title: "Real",
        assigneeId: personId,
        createdBy: owner?.id ?? "",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    expect((await checklist())?.items.find((i) => i.key === "assign")?.done).toBe(true);

    expect((await bearerCall(token, "/api/teams/checklist/dismiss", {})).status).toBe(200);
    expect(await checklist()).toBeNull();
  });

  it("is null for teams made before step 5.01, and 404 for leads, members and guests", async () => {
    const team = await makeTeam(unique("Old"));
    const res = await as(team.adminId, "/api/teams/checklist");
    expect(await res.json()).toEqual({ checklist: null });
    for (const id of [team.memberId, team.internId]) {
      expect((await as(id, "/api/teams/checklist")).status).toBe(404);
    }
  });
});
