import { istDateTime, type TodayResponse, zonedDateTime } from "@tishu/shared";
import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { auditLog, checkins, notifications, teams } from "../src/db/schema";
import { as, call, db, makeTeam } from "./helpers";

type Team = Awaited<ReturnType<typeof makeTeam>>;

afterEach(() => {
  vi.useRealTimers();
});

const clock = (now: number) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
};

const post = (who: string, body: Record<string, unknown>) => as(who, "/api/checkins", { body });

const today = async (who: string) => {
  const res = await as(who, "/api/checkins/today");
  expect(res.status).toBe(200);
  return (await res.json()) as TodayResponse;
};

const rowsFor = (memberId: string) =>
  db().select().from(checkins).where(eq(checkins.memberId, memberId));

const NEAR_MIDNIGHT = istDateTime("2026-06-10", "23:50");
const JUST_AFTER = istDateTime("2026-06-11", "00:10");

describe("one check-in per person per team day (the default team is in India)", () => {
  it("23:50 and 00:10 IST are different days, though the same UTC date", async () => {
    expect(new Date(NEAR_MIDNIGHT).getUTCDate()).toBe(new Date(JUST_AFTER).getUTCDate());
    clock(NEAR_MIDNIGHT);
    const team = await makeTeam();
    const first = await post(team.internId, { projectId: team.projectA, done: "Late night" });
    expect(await first.json()).toMatchObject({ day: "2026-06-10" });

    clock(JUST_AFTER);
    const second = await post(team.internId, { projectId: team.projectA, done: "New day" });
    expect(await second.json()).toMatchObject({ day: "2026-06-11" });

    const rows = await rowsFor(team.internId);
    expect(rows.map((r) => [r.day, r.done]).sort()).toEqual([
      ["2026-06-10", "Late night"],
      ["2026-06-11", "New day"],
    ]);
  });

  it("can be edited until midnight IST, keeping when it was first posted", async () => {
    clock(istDateTime("2026-06-10", "16:00"));
    const team = await makeTeam();
    await post(team.internId, { projectId: team.projectA, done: "First" });

    clock(istDateTime("2026-06-10", "23:59"));
    await post(team.internId, { projectId: team.projectA, done: "Edited", next: "More" });

    const rows = await rowsFor(team.internId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ done: "Edited", next: "More" });
    expect(rows[0]?.createdAt).toBe(istDateTime("2026-06-10", "16:00"));

    // After midnight, yesterday's can't be touched: this makes today's.
    clock(istDateTime("2026-06-11", "00:00"));
    await post(team.internId, { projectId: team.projectA, done: "Today" });
    const all = await rowsFor(team.internId);
    expect(all.find((r) => r.day === "2026-06-10")?.done).toBe("Edited");
    expect(all.find((r) => r.day === "2026-06-11")?.done).toBe("Today");
  });

  it("the day comes from the server, whatever the client sends", async () => {
    clock(NEAR_MIDNIGHT);
    const team = await makeTeam();
    const res = await post(team.internId, {
      projectId: team.projectA,
      done: "x",
      day: "2020-01-01",
    });
    expect(await res.json()).toMatchObject({ day: "2026-06-10" });
  });

  it("blank fields are stored as nothing", async () => {
    const team = await makeTeam();
    await post(team.internId, { projectId: team.projectA, done: "x", blocked: "  ", next: "" });
    const [row] = await rowsFor(team.internId);
    expect(row).toMatchObject({ blocked: null, next: null });
  });

  it.each([
    ["no project", { done: "x" }],
    ["text that's too long", { projectId: "ID", done: "x".repeat(2001) }],
  ])("rejects %s", async (_name, body) => {
    const team = await makeTeam();
    const fixed = { ...body, ...("projectId" in body ? { projectId: team.projectA } : {}) };
    expect((await post(team.internId, fixed)).status).toBe(400);
  });

  it("marks the team as changed", async () => {
    clock(NEAR_MIDNIGHT);
    const team = await makeTeam();
    clock(NEAR_MIDNIGHT + 1000);
    await post(team.internId, { projectId: team.projectA, done: "x" });
    const [row] = await db().select().from(teams).where(eq(teams.id, team.teamId));
    expect(row?.changedAt).toBe(NEAR_MIDNIGHT + 1000);
  });
});

describe("today's feed", () => {
  async function setUp() {
    const team = await makeTeam();
    await team.grant(team.memberId, team.projectB);
    return team;
  }
  const namesIn = (body: TodayResponse) => body.feed.map((c) => c.memberName);

  it("counts who's posted, and lists who hasn't", async () => {
    const team = await setUp();
    let body = await today(team.adminId);
    expect(body).toMatchObject({ expected: 2, posted: 0, mine: null, feed: [] });
    expect(body.missing.map((m) => m.name)).toEqual(["Intern", "Member"]);

    await post(team.internId, { projectId: team.projectA, done: "Stuff" });
    body = await today(team.adminId);
    expect(body).toMatchObject({ expected: 2, posted: 1 });
    expect(body.missing.map((m) => m.name)).toEqual(["Member"]);
    expect(body.feed[0]).toMatchObject({
      memberName: "Intern",
      projectName: "Project A",
      done: "Stuff",
    });
  });

  it("an admin can post, and isn't counted or chased", async () => {
    const team = await setUp();
    await post(team.adminId, { projectId: team.projectA, done: "Admin things" });
    const body = await today(team.adminId);
    expect(body).toMatchObject({ expected: 2, posted: 0 });
    expect(body.mine?.done).toBe("Admin things");
    expect(namesIn(body)).toEqual(["Admin"]);
    expect(body.missing.map((m) => m.name)).not.toContain("Admin");
  });

  it("leaves out anyone revoked or who hasn't joined", async () => {
    const team = await setUp();
    await team.addMember("Revoked", "member", "revoked");
    await team.addMember("Invited", "member", "invited");
    const body = await today(team.adminId);
    expect(body.expected).toBe(2);
    expect(body.missing.map((m) => m.name)).toEqual(["Intern", "Member"]);
  });

  it("only shows words from projects you can see, though your own is always there", async () => {
    const team = await setUp();
    await post(team.memberId, { projectId: team.projectB, blocked: "Secret blocker" });
    await post(team.internId, { projectId: team.projectA, done: "Mine" });

    const intern = await today(team.internId);
    expect(namesIn(intern)).toEqual(["Intern"]);
    expect(JSON.stringify(intern)).not.toContain("Secret blocker");
    // Counts and names are only of people who share a project with them: here, nobody else.
    expect(intern).toMatchObject({ expected: 1, posted: 1, missing: [] });
    expect(intern.mine?.done).toBe("Mine");

    const member = await today(team.memberId);
    expect(namesIn(member)).toEqual(["Member"]);
    expect(member.mine?.blocked).toBe("Secret blocker");

    const admin = await today(team.adminId);
    expect(namesIn(admin).sort()).toEqual(["Intern", "Member"]);
  });

  it("access to a parent project covers check-ins on what's under it", async () => {
    const team = await setUp();
    const child = await team.addProject("Child", team.projectA);
    await team.grant(team.memberId, child);
    await post(team.memberId, { projectId: child, done: "Child work" });
    expect(namesIn(await today(team.internId))).toEqual(["Member"]);
  });

  it("yesterday's aren't there", async () => {
    clock(NEAR_MIDNIGHT);
    const team = await setUp();
    await post(team.internId, { projectId: team.projectA, done: "Old" });
    clock(JUST_AFTER);
    const body = await today(team.adminId);
    expect(body.day).toBe("2026-06-11");
    expect(body.feed).toEqual([]);
    expect(body.posted).toBe(0);
  });

  it("another team's aren't there", async () => {
    const team: Team = await setUp();
    const other = await makeTeam();
    await post(other.internId, { projectId: other.projectA, done: "Theirs" });
    const body = await today(team.adminId);
    expect(body.feed).toEqual([]);
    expect(JSON.stringify(body)).not.toContain("Theirs");
  });

  it("needs a session", async () => {
    expect((await call("/api/checkins/today")).status).toBe(401);
  });
});

describe("the blocked alert links to the check-in screen", () => {
  it("opens where they can read it", async () => {
    const team = await makeTeam();
    await post(team.internId, { projectId: team.projectA, blocked: "Stuck" });
    const res = await as(team.adminId, "/api/notifications");
    const { groups } = (await res.json()) as {
      groups: { items: { kind: string; link: string }[] }[];
    };
    expect(groups[0]?.items[0]).toMatchObject({ kind: "blocked", link: "/checkin" });
  });
});

describe("the day is the team's own (step 1.14)", () => {
  const zone = (teamId: string, timezone: string) =>
    db().update(teams).set({ timezone }).where(eq(teams.id, teamId));

  it("one instant is a different day for a team in New York and one in India", async () => {
    // 03:00 UTC on June 10: 08:30 in Kolkata, 23:00 the evening before in New York.
    const instant = Date.UTC(2026, 5, 10, 3, 0);
    clock(instant);
    const india = await makeTeam();
    const newYork = await makeTeam();
    await zone(newYork.teamId, "America/New_York");

    expect(
      await (await post(india.internId, { projectId: india.projectA, done: "x" })).json(),
    ).toMatchObject({
      day: "2026-06-10",
    });
    expect(
      await (await post(newYork.internId, { projectId: newYork.projectA, done: "x" })).json(),
    ).toMatchObject({
      day: "2026-06-09",
    });
    expect(await today(newYork.adminId)).toMatchObject({
      day: "2026-06-09",
      timeZone: "America/New_York",
      posted: 1,
    });

    // Half past midnight in New York is a new day there, and still the same day in India.
    clock(zonedDateTime("2026-06-10", "00:30", "America/New_York"));
    await post(newYork.internId, { projectId: newYork.projectA, done: "Next day" });
    await post(india.internId, { projectId: india.projectA, done: "Same day" });
    expect((await rowsFor(newYork.internId)).map((r) => r.day).sort()).toEqual([
      "2026-06-09",
      "2026-06-10",
    ]);
    const indiaRows = await rowsFor(india.internId);
    expect(indiaRows.map((r) => [r.day, r.done])).toEqual([["2026-06-10", "Same day"]]);
    expect((await today(newYork.adminId)).feed.map((c) => c.done)).toEqual(["Next day"]);
  });

  it("a team ahead of UTC by 14 hours is already on tomorrow", async () => {
    clock(Date.UTC(2026, 5, 10, 13, 30));
    const team = await makeTeam();
    await zone(team.teamId, "Pacific/Kiritimati");
    expect(
      await (await post(team.internId, { projectId: team.projectA, done: "x" })).json(),
    ).toMatchObject({
      day: "2026-06-11",
    });
  });

  it("an edit keeps when it was first posted and says when it changed", async () => {
    clock(istDateTime("2026-06-10", "10:00"));
    const team = await makeTeam();
    await post(team.internId, { projectId: team.projectA, done: "First" });
    expect((await today(team.internId)).mine).toMatchObject({ updatedAt: null });
    clock(istDateTime("2026-06-10", "18:00"));
    await post(team.internId, { projectId: team.projectA, done: "Second" });
    expect((await today(team.internId)).mine).toMatchObject({
      done: "Second",
      createdAt: istDateTime("2026-06-10", "10:00"),
      updatedAt: istDateTime("2026-06-10", "18:00"),
    });
  });
});

describe("who is counted, and whose names you see", () => {
  it("owners, admins and guests aren't expected; leads and members are", async () => {
    const team = await makeTeam();
    await team.addMember("Second admin", "admin");
    const guest = await team.addMember("Guest", "guest");
    await team.grant(guest, team.projectA);
    const body = await today(team.adminId);
    expect(body.missing.map((m) => m.name)).toEqual(["Intern", "Member"]);
    expect(body.expected).toBe(2);
  });

  it("guests can't post", async () => {
    const team = await makeTeam();
    const guest = await team.addMember("Guest", "guest");
    await team.grant(guest, team.projectA);
    expect((await post(guest, { projectId: team.projectA, done: "x" })).status).toBe(403);
  });

  it("a member sees only people who share a project with them, through access above it too", async () => {
    const team = await makeTeam();
    const child = await team.addProject("Child", team.projectA);
    const onChild = await team.addMember("On child", "member");
    await team.grant(onChild, child);
    const onB = await team.addMember("On B", "member");
    await team.grant(onB, team.projectB);
    // The lead is in charge of A, so they can see everything in it.
    await team.own(team.memberId, team.projectA);

    // The intern has A, and so the child under it: they see who's on the child, and the lead in charge of A.
    const intern = await today(team.internId);
    expect(intern.missing.map((m) => m.name)).toEqual(["Intern", "Member", "On child"]);

    // On child sees the intern too (A is above the child), but not who's on B.
    const child1 = await today(onChild);
    expect(child1.missing.map((m) => m.name)).toEqual(["Intern", "Member", "On child"]);

    const b = await today(onB);
    expect(b.missing.map((m) => m.name)).toEqual(["On B"]);
    expect(JSON.stringify(b)).not.toContain("Intern");

    // The owner sees everyone.
    expect((await today(team.adminId)).missing.map((m) => m.name)).toEqual([
      "Intern",
      "Member",
      "On B",
      "On child",
    ]);
  });

  it("someone who has posted on a project you can't see still counts as posted, without their words", async () => {
    const team = await makeTeam();
    await team.grant(team.memberId, team.projectA);
    await team.grant(team.memberId, team.projectB);
    await post(team.memberId, { projectId: team.projectB, done: "Secret B work" });
    const intern = await today(team.internId);
    expect(intern).toMatchObject({ expected: 2, posted: 1 });
    expect(intern.missing.map((m) => m.name)).toEqual(["Intern"]);
    expect(JSON.stringify(intern)).not.toContain("Secret B work");
  });
});

describe("blocked check-ins are flagged for owners, admins and the branch lead", () => {
  async function setUp() {
    const team = await makeTeam();
    // The lead runs A; another lead runs B and can see nothing of A.
    await team.own(team.memberId, team.projectA);
    const otherLead = await team.addMember("Other lead", "lead");
    await team.own(otherLead, team.projectB);
    const admin = await team.addMember("Second admin", "admin");
    return { ...team, otherLead, admin };
  }
  const resolve = (who: string, id: string) =>
    as(who, `/api/checkins/${id}/resolve`, { method: "POST", body: {} });
  const blockedInbox = async (memberId: string) =>
    db()
      .select()
      .from(notifications)
      .where(and(eq(notifications.memberId, memberId), eq(notifications.kind, "blocked")));

  it("reaches the owner, the admins and the lead of that branch, and nobody else", async () => {
    const team = await setUp();
    await post(team.internId, { projectId: team.projectA, blocked: "Waiting for the API key" });
    for (const who of [team.adminId, team.admin, team.memberId]) {
      expect(await blockedInbox(who)).toHaveLength(1);
    }
    expect(await blockedInbox(team.otherLead)).toEqual([]);
    expect(await blockedInbox(team.internId)).toEqual([]);
  });

  it("a lead in charge of a project higher up counts as that branch's lead", async () => {
    const team = await setUp();
    const child = await team.addProject("Child", team.projectB);
    await team.grant(team.internId, child);
    await post(team.internId, { projectId: child, blocked: "Stuck" });
    expect(await blockedInbox(team.otherLead)).toHaveLength(1);
    expect(await blockedInbox(team.memberId)).toEqual([]);
  });

  it("shows in the flagged list for those who may resolve it", async () => {
    const team = await setUp();
    await post(team.internId, { projectId: team.projectA, blocked: "Stuck" });
    for (const who of [team.adminId, team.admin, team.memberId]) {
      const body = await today(who);
      expect(body.flagged).toHaveLength(1);
      expect(body.flagged[0]).toMatchObject({
        memberName: "Intern",
        isBlocked: true,
        canResolve: true,
      });
    }
    expect((await today(team.otherLead)).flagged).toEqual([]);
    const intern = await today(team.internId);
    expect(intern.flagged).toEqual([]);
    expect(intern.mine).toMatchObject({ isBlocked: true, canResolve: false });
  });

  it("yesterday's stays flagged today; the day before drops off", async () => {
    clock(istDateTime("2026-06-09", "18:00"));
    const team = await setUp();
    await post(team.internId, { projectId: team.projectA, blocked: "Two days ago" });
    clock(istDateTime("2026-06-10", "18:00"));
    await post(team.memberId, { projectId: team.projectA, blocked: "Yesterday" });
    clock(istDateTime("2026-06-11", "09:00"));
    const body = await today(team.adminId);
    expect(body.flagged.map((c) => [c.day, c.blocked])).toEqual([["2026-06-10", "Yesterday"]]);
  });

  it("clears when they post a check-in that doesn't say they're blocked, keeping the words", async () => {
    clock(istDateTime("2026-06-10", "18:00"));
    const team = await setUp();
    await post(team.internId, { projectId: team.projectA, blocked: "Stuck" });
    clock(istDateTime("2026-06-11", "18:00"));
    expect((await today(team.adminId)).flagged).toHaveLength(1);
    await post(team.internId, { projectId: team.projectA, done: "Unstuck" });
    expect((await today(team.adminId)).flagged).toEqual([]);
    const old = (await rowsFor(team.internId)).find((r) => r.day === "2026-06-10");
    expect(old).toMatchObject({ blocked: "Stuck", isBlocked: false, resolvedBy: null });
  });

  it("editing today's to take the blocker out clears it too", async () => {
    const team = await setUp();
    await post(team.internId, { projectId: team.projectA, blocked: "Stuck" });
    await post(team.internId, { projectId: team.projectA, done: "Sorted it myself" });
    expect((await today(team.adminId)).flagged).toEqual([]);
  });

  it("the branch lead marks it resolved: the flag goes, the words and who resolved it stay", async () => {
    const team = await setUp();
    const res = await post(team.internId, { projectId: team.projectA, blocked: "Stuck" });
    const { id } = (await res.json()) as { id: string };
    const answer = await resolve(team.memberId, id);
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ id, isBlocked: false });

    const body = await today(team.adminId);
    expect(body.flagged).toEqual([]);
    expect(body.feed[0]).toMatchObject({
      blocked: "Stuck",
      isBlocked: false,
      resolvedByName: "Member",
      canResolve: false,
    });
    const audit = await db().select().from(auditLog).where(eq(auditLog.targetId, id));
    expect(audit).toMatchObject([{ action: "checkin.resolved", actorId: team.memberId }]);

    // A second tap changes nothing and keeps the first name.
    expect((await resolve(team.adminId, id)).status).toBe(200);
    expect((await today(team.adminId)).feed[0]?.resolvedByName).toBe("Member");
  });

  it("saving again with the same blocker keeps it resolved; new words raise it again, and tell people again", async () => {
    const team = await setUp();
    const { id } = (await (
      await post(team.internId, { projectId: team.projectA, blocked: "Stuck" })
    ).json()) as {
      id: string;
    };
    await resolve(team.adminId, id);
    await post(team.internId, { projectId: team.projectA, blocked: "Stuck", done: "Some work" });
    expect((await today(team.adminId)).flagged).toEqual([]);
    expect(await blockedInbox(team.memberId)).toHaveLength(1);

    await post(team.internId, { projectId: team.projectA, blocked: "Stuck on something else" });
    const body = await today(team.adminId);
    expect(body.flagged).toHaveLength(1);
    expect(body.flagged[0]).toMatchObject({ resolvedByName: null, resolvedAt: null });
    expect(await blockedInbox(team.memberId)).toHaveLength(2);
  });

  it("who may resolve: not the person, not a member, not a lead elsewhere", async () => {
    const team = await setUp();
    const onA = await team.addMember("Also on A", "member");
    await team.grant(onA, team.projectA);
    await team.grant(team.otherLead, team.projectA);
    const { id } = (await (
      await post(team.internId, { projectId: team.projectA, blocked: "Stuck" })
    ).json()) as {
      id: string;
    };
    expect((await resolve(team.internId, id)).status).toBe(403);
    expect((await resolve(onA, id)).status).toBe(403);
    // The other lead can see A (given it) but isn't in charge of it.
    expect((await resolve(team.otherLead, id)).status).toBe(403);
    expect((await today(team.adminId)).flagged).toHaveLength(1);
  });

  it("is a 404 where they can't see the project, and for another team's", async () => {
    const team = await setUp();
    const { id } = (await (
      await post(team.internId, { projectId: team.projectA, blocked: "Stuck" })
    ).json()) as {
      id: string;
    };
    expect((await resolve(team.otherLead, id)).status).toBe(404);
    const other = await makeTeam();
    expect((await resolve(other.adminId, id)).status).toBe(404);
    expect((await resolve(team.adminId, "01HZZZZZZZZZZZZZZZZZZZZZZZ")).status).toBe(404);
  });

  it("a check-in that never said they were blocked can't be resolved", async () => {
    const team = await setUp();
    const { id } = (await (
      await post(team.internId, { projectId: team.projectA, done: "Fine" })
    ).json()) as {
      id: string;
    };
    const res = await resolve(team.adminId, id);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "not_blocked" });
  });
});
