import { zonedDateTime, type WeeklyReviewDetail, type WeeklyReviewsResponse } from "@tishu/shared";
import { eq } from "drizzle-orm";
import { ulid } from "ulid";
import { beforeEach, describe, expect, it } from "vitest";
import {
  auditLog,
  checkins,
  members,
  reviews,
  submissions,
  tasks,
  teams,
  unavailableDays,
  weeklyReviews,
} from "../src/db/schema";
import { blockedSpells, compileWeeklyReview, lastWeekOf } from "../src/lib/weekly-review";
import { as, db, makeTeam } from "./helpers";

// Step 3.02. The reviewed week is Monday 30 November to Sunday 6 December 2026; the review is compiled on Monday 7
// December. Times are on the team's clock.

const IST = "Asia/Kolkata";
const LA = "America/Los_Angeles";
const HOUR = 3_600_000;
const LONG_AGO = Date.UTC(2026, 0, 1);

type Team = Awaited<ReturnType<typeof makeTeam>>;

beforeEach(async () => {
  await db().run("DELETE FROM teams");
});

async function oldTeam(timezone = IST) {
  const team = await makeTeam();
  await db().update(teams).set({ timezone, createdAt: LONG_AGO }).where(eq(teams.id, team.teamId));
  await db().update(members).set({ createdAt: LONG_AGO }).where(eq(members.teamId, team.teamId));
  return team;
}

let seq = 0;
async function addTask(
  team: Team,
  fields: Partial<typeof tasks.$inferInsert> & { projectId: string },
) {
  const id = ulid();
  seq += 1;
  await db()
    .insert(tasks)
    .values({
      id,
      teamId: team.teamId,
      number: seq,
      title: `Task ${seq}`,
      createdBy: team.adminId,
      createdAt: LONG_AGO,
      updatedAt: LONG_AGO,
      ...fields,
    });
  return id;
}

/** A hand-in on `round`, approved (or sent back) at `at`. */
async function handIn(
  team: Team,
  taskId: string,
  memberId: string,
  round: number,
  at: number,
  decision: "approved" | "changes_requested" = "approved",
) {
  const submissionId = ulid();
  await db()
    .insert(submissions)
    .values({
      id: submissionId,
      teamId: team.teamId,
      taskId,
      memberId,
      links: [],
      round,
      createdAt: at - HOUR,
    });
  await db().insert(reviews).values({
    id: ulid(),
    teamId: team.teamId,
    submissionId,
    reviewerId: team.adminId,
    decision,
    createdAt: at,
  });
}

async function checkIn(
  team: Team,
  memberId: string,
  projectId: string,
  day: string,
  {
    blocked = null,
    resolvedAt = null,
  }: { blocked?: string | null; resolvedAt?: number | null } = {},
) {
  await db()
    .insert(checkins)
    .values({
      id: ulid(),
      teamId: team.teamId,
      memberId,
      projectId,
      day,
      done: "Work",
      blocked,
      isBlocked: blocked !== null && resolvedAt === null,
      resolvedAt,
      resolvedBy: resolvedAt === null ? null : team.adminId,
      createdAt: zonedDateTime(day, "18:00", IST),
    });
}

const ist = (day: string, time: string) => zonedDateTime(day, time, IST);
const COMPILE_AT = ist("2026-12-07", "00:10");

async function reviewRow(team: Team) {
  const rows = await db().select().from(weeklyReviews).where(eq(weeklyReviews.teamId, team.teamId));
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

describe("last week", () => {
  it("is Monday to Sunday on the team's clock, in India and in California", () => {
    // 00:10 on Monday 7 December in India is still Sunday 6 December in California.
    const india = lastWeekOf(COMPILE_AT, IST);
    expect(india).toEqual({
      weekStart: "2026-11-30",
      weekEnd: "2026-12-06",
      start: zonedDateTime("2026-11-30", "00:00", IST),
      end: zonedDateTime("2026-12-07", "00:00", IST) - 1,
    });
    const california = lastWeekOf(COMPILE_AT, LA);
    expect(california.weekStart).toBe("2026-11-23");
    expect(california.weekEnd).toBe("2026-11-29");
    const laMonday = zonedDateTime("2026-12-07", "00:10", LA);
    expect(lastWeekOf(laMonday, LA)).toEqual({
      weekStart: "2026-11-30",
      weekEnd: "2026-12-06",
      start: zonedDateTime("2026-11-30", "00:00", LA),
      end: zonedDateTime("2026-12-07", "00:00", LA) - 1,
    });
    // Sunday evening still belongs to the week it ends.
    expect(lastWeekOf(zonedDateTime("2026-12-06", "23:50", LA), LA).weekStart).toBe("2026-11-23");
  });

  it("counts an approval by the week on the team's clock", async () => {
    const team = await oldTeam(LA);
    const task = await addTask(team, { projectId: team.projectA, status: "done" });
    const other = await addTask(team, { projectId: team.projectA, status: "done" });
    const early = await addTask(team, { projectId: team.projectA, status: "done" });
    await handIn(team, task, team.internId, 1, zonedDateTime("2026-11-30", "00:30", LA));
    await handIn(team, other, team.internId, 1, zonedDateTime("2026-12-06", "23:30", LA));
    // Sunday 29 November in California: the week before.
    await handIn(team, early, team.internId, 1, zonedDateTime("2026-11-29", "23:30", LA));
    expect(
      await compileWeeklyReview(
        db(),
        { id: team.teamId, timezone: LA },
        zonedDateTime("2026-12-07", "08:00", LA),
      ),
    ).toEqual(expect.any(String));
    const row = await reviewRow(team);
    expect(row.weekStart).toBe("2026-11-30");
    expect((row.facts as { approved: unknown[] }).approved).toEqual([
      { projectId: team.projectA, memberId: team.internId, count: 2, firstTime: 2 },
    ]);
  });
});

describe("compiling", () => {
  it("counts only the team's working days for 'no check-ins' (step 3.05)", async () => {
    const away = async (workingDays?: number[]) => {
      const team = await oldTeam();
      const person = await team.addMember("Away", "member");
      await db().update(members).set({ createdAt: LONG_AGO }).where(eq(members.id, person));
      // Away Monday to Thursday of the week of 30 November, with no check-ins.
      await db().insert(unavailableDays).values({
        id: ulid(),
        teamId: team.teamId,
        memberId: person,
        fromDay: "2026-11-30",
        toDay: "2026-12-03",
        reason: "leave",
        createdBy: team.adminId,
        createdAt: LONG_AGO,
      });
      await compileWeeklyReview(db(), { id: team.teamId, timezone: IST, workingDays }, COMPILE_AT);
      const facts = (await reviewRow(team)).facts as { noCheckins: string[] };
      return facts.noCheckins.includes(person);
    };
    // Monday to Friday (the default): Friday was a working day they could have posted on.
    expect(await away()).toBe(true);
    // Monday to Thursday: they were away on every working day.
    expect(await away([1, 2, 3, 4])).toBe(false);
  });

  it("collects every fact from a seeded week", async () => {
    const team = await oldTeam();
    const zone = { id: team.teamId, timezone: IST };
    const quiet = await team.addMember("Quiet", "member");
    const away = await team.addMember("Away", "member");
    const late = await team.addMember("Late joiner", "member");
    await db().update(members).set({ createdAt: LONG_AGO }).where(eq(members.id, quiet));
    await db().update(members).set({ createdAt: LONG_AGO }).where(eq(members.id, away));
    await db()
      .update(members)
      .set({ createdAt: ist("2026-12-07", "09:00") })
      .where(eq(members.id, late));
    await db().insert(unavailableDays).values({
      id: ulid(),
      teamId: team.teamId,
      memberId: away,
      fromDay: "2026-11-28",
      toDay: "2026-12-04",
      reason: "leave",
      createdBy: team.adminId,
      createdAt: LONG_AGO,
    });

    // Approvals: two in A by the intern (one on the first round), one in B by the lead on the second round; one on
    // the Sunday before and one on the Monday after don't count; a sent-back hand-in doesn't either.
    const a1 = await addTask(team, { projectId: team.projectA, status: "done" });
    const a2 = await addTask(team, { projectId: team.projectA, status: "done" });
    const b1 = await addTask(team, { projectId: team.projectB, status: "done" });
    const before = await addTask(team, { projectId: team.projectA, status: "done" });
    const after = await addTask(team, { projectId: team.projectA, status: "done" });
    const sentBack = await addTask(team, { projectId: team.projectA, status: "changes_requested" });
    await handIn(team, a1, team.internId, 1, ist("2026-12-02", "11:00"));
    await handIn(team, a2, team.internId, 2, ist("2026-12-03", "11:00"));
    await handIn(team, b1, team.memberId, 2, ist("2026-12-04", "11:00"));
    await handIn(team, before, team.internId, 1, ist("2026-11-29", "23:00"));
    await handIn(team, after, team.internId, 1, ist("2026-12-07", "00:05"));
    await handIn(team, sentBack, team.internId, 1, ist("2026-12-02", "12:00"), "changes_requested");

    // Slipped: due in the week and still open. Done, archived, or due outside the week don't count.
    const slipped = await addTask(team, {
      projectId: team.projectA,
      status: "doing",
      assigneeId: team.internId,
      dueAt: ist("2026-12-04", "17:00"),
      title: "Ship the pricing page",
    });
    const lastMinute = await addTask(team, {
      projectId: team.projectB,
      status: "todo",
      dueAt: ist("2026-12-06", "23:59"),
    });
    await addTask(team, {
      projectId: team.projectA,
      status: "done",
      dueAt: ist("2026-12-04", "17:00"),
      doneAt: ist("2026-12-04", "16:00"),
    });
    await addTask(team, {
      projectId: team.projectA,
      status: "todo",
      dueAt: ist("2026-12-04", "17:00"),
      archivedAt: ist("2026-12-05", "10:00"),
    });
    await addTask(team, {
      projectId: team.projectA,
      status: "todo",
      dueAt: ist("2026-12-07", "10:00"),
    });

    // Red: a task in B due the Tuesday before and still open is more than 48 hours overdue during the week. One due
    // Saturday isn't 48 hours late until after the week; one done before the week doesn't count.
    const overdue = await addTask(team, {
      projectId: team.projectB,
      status: "doing",
      dueAt: ist("2026-11-24", "17:00"),
    });
    await addTask(team, {
      projectId: team.projectB,
      status: "done",
      dueAt: ist("2026-11-10", "17:00"),
      doneAt: ist("2026-11-20", "17:00"),
    });
    void overdue;

    // Blocked: the intern on A, Tuesday and Wednesday, moving again Thursday; the lead on B on Friday, resolved on
    // Saturday; the quiet member says nothing at all.
    await checkIn(team, team.internId, team.projectA, "2026-12-01", {
      blocked: "Waiting for keys",
    });
    await checkIn(team, team.internId, team.projectA, "2026-12-02", {
      blocked: "Waiting for keys",
    });
    await checkIn(team, team.internId, team.projectA, "2026-12-03");
    await checkIn(team, team.memberId, team.projectB, "2026-12-04", {
      blocked: "No design",
      resolvedAt: ist("2026-12-05", "10:00"),
    });

    expect(await compileWeeklyReview(db(), zone, COMPILE_AT)).toEqual(expect.any(String));
    const row = await reviewRow(team);
    expect(row.weekStart).toBe("2026-11-30");
    expect(row.publishedAt).toBeNull();
    expect(row.facts).toEqual({
      version: 1,
      approved: [
        { projectId: team.projectA, memberId: team.internId, count: 2, firstTime: 1 },
        { projectId: team.projectB, memberId: team.memberId, count: 1, firstTime: 0 },
      ].sort((x, y) => x.projectId.localeCompare(y.projectId)),
      slipped: [
        {
          taskId: slipped,
          number: expect.any(Number),
          title: "Ship the pricing page",
          projectId: team.projectA,
          assigneeId: team.internId,
          dueAt: ist("2026-12-04", "17:00"),
        },
        {
          taskId: lastMinute,
          number: expect.any(Number),
          title: expect.any(String),
          projectId: team.projectB,
          assigneeId: null,
          dueAt: ist("2026-12-06", "23:59"),
        },
      ],
      slippedCut: false,
      red: [
        // The slipped task was more than 48 hours late by Sunday evening; the archived one went before that.
        { projectId: team.projectA, longOverdue: 1, blocked: 1 },
        { projectId: team.projectB, longOverdue: 1, blocked: 1 },
      ].sort((x, y) => x.projectId.localeCompare(y.projectId)),
      blocked: [
        {
          memberId: team.internId,
          projectId: team.projectA,
          fromDay: "2026-12-01",
          from: ist("2026-12-01", "18:00"),
          until: ist("2026-12-03", "18:00"),
        },
        {
          memberId: team.memberId,
          projectId: team.projectB,
          fromDay: "2026-12-04",
          from: ist("2026-12-04", "18:00"),
          until: ist("2026-12-05", "10:00"),
        },
      ],
      noCheckins: [quiet],
      goals: [],
    });
  });

  it("makes one review a week, however often the cron runs", async () => {
    const team = await oldTeam();
    const zone = { id: team.teamId, timezone: IST };
    expect(await compileWeeklyReview(db(), zone, COMPILE_AT)).toEqual(expect.any(String));
    expect(await compileWeeklyReview(db(), zone, COMPILE_AT + 5 * 60_000)).toBeNull();
    // A missed Monday is caught up on Tuesday, for the same week.
    const other = await oldTeam();
    expect(
      await compileWeeklyReview(
        db(),
        { id: other.teamId, timezone: IST },
        ist("2026-12-08", "09:00"),
      ),
    ).toEqual(expect.any(String));
    expect((await reviewRow(other)).weekStart).toBe("2026-11-30");
    expect((await reviewRow(team)).weekStart).toBe("2026-11-30");
  });

  it("makes none for a team that started after the week", async () => {
    const team = await makeTeam();
    await db()
      .update(teams)
      .set({ createdAt: ist("2026-12-07", "00:05") })
      .where(eq(teams.id, team.teamId));
    expect(
      await compileWeeklyReview(db(), { id: team.teamId, timezone: IST }, COMPILE_AT),
    ).toBeNull();
  });

  it("keeps a spell that started before the week, and one still going", () => {
    const week = lastWeekOf(COMPILE_AT, IST);
    const row = (day: string, blocked: string | null, resolvedAt: number | null = null) => ({
      memberId: "m1",
      projectId: "p1",
      day,
      blocked,
      createdAt: ist(day, "18:00"),
      resolvedAt,
    });
    expect(
      blockedSpells(
        [
          row("2026-11-20", "Old", ist("2026-11-21", "09:00")),
          row("2026-11-27", "Keys"),
          row("2026-11-28", "Keys"),
          row("2026-12-01", null),
          row("2026-12-05", "Server"),
        ],
        week,
      ),
    ).toEqual([
      {
        memberId: "m1",
        projectId: "p1",
        fromDay: "2026-11-27",
        from: ist("2026-11-27", "18:00"),
        until: ist("2026-12-01", "18:00"),
      },
      {
        memberId: "m1",
        projectId: "p1",
        fromDay: "2026-12-05",
        from: ist("2026-12-05", "18:00"),
        until: null,
      },
    ]);
  });
});

describe("reading and publishing", () => {
  async function compiled() {
    const team = await oldTeam();
    const guest = await team.addMember("Guest", "guest");
    await team.grant(guest, team.projectA);
    // The lead owns B, so may resolve blocked flags there; the intern sees A only.
    await team.own(team.memberId, team.projectB);
    const a1 = await addTask(team, { projectId: team.projectA, status: "done" });
    const b1 = await addTask(team, { projectId: team.projectB, status: "done" });
    await handIn(team, a1, team.internId, 1, ist("2026-12-02", "11:00"));
    await handIn(team, b1, team.memberId, 2, ist("2026-12-03", "11:00"));
    await addTask(team, {
      projectId: team.projectB,
      status: "doing",
      dueAt: ist("2026-12-04", "17:00"),
      title: "B work",
    });
    await checkIn(team, team.internId, team.projectA, "2026-12-01", { blocked: "Keys" });
    await checkIn(team, team.memberId, team.projectB, "2026-12-02", { blocked: "Design" });
    await compileWeeklyReview(db(), { id: team.teamId, timezone: IST }, COMPILE_AT);
    const row = await reviewRow(team);
    return { team, guest, id: row.id };
  }

  const list = async (memberId: string) => {
    const res = await as(memberId, "/api/reviews");
    return { status: res.status, body: (await res.json()) as WeeklyReviewsResponse };
  };
  const get = async (memberId: string, id: string) => {
    const res = await as(memberId, `/api/reviews/${id}`);
    return { status: res.status, body: (await res.json()) as WeeklyReviewDetail };
  };

  it("shows the draft to owners and admins only", async () => {
    const { team, id } = await compiled();
    const admin = await list(team.adminId);
    expect(admin.body).toEqual({
      reviews: [{ id, weekStart: "2026-11-30", weekEnd: "2026-12-06", publishedAt: null }],
      canManage: true,
    });
    expect((await list(team.internId)).body.reviews).toEqual([]);
    expect((await get(team.internId, id)).status).toBe(404);
    expect((await get(team.memberId, id)).status).toBe(404);
    const draft = await get(team.adminId, id);
    expect(draft.status).toBe(200);
    expect(draft.body.approvedTotal).toBe(2);
    expect(draft.body.firstTimeRate).toBe(0.5);
    expect(draft.body.noCheckins).toEqual([]);
    expect(draft.body.blocked).toHaveLength(2);
  });

  it("lets owners write notes until it's published, then keeps it as it was", async () => {
    const { team, id } = await compiled();
    const saved = await as(team.adminId, `/api/reviews/${id}/notes`, {
      method: "PUT",
      body: { notesMd: "A good week. **Ship** the pricing page." },
    });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as WeeklyReviewDetail).notesMd).toBe(
      "A good week. **Ship** the pricing page.",
    );
    expect(
      (
        await as(team.memberId, `/api/reviews/${id}/notes`, {
          method: "PUT",
          body: { notesMd: "x" },
        })
      ).status,
    ).toBe(404);
    expect(
      (await as(team.memberId, `/api/reviews/${id}/publish`, { method: "POST", body: {} })).status,
    ).toBe(404);

    const published = await as(team.adminId, `/api/reviews/${id}/publish`, {
      method: "POST",
      body: {},
    });
    expect(published.status).toBe(200);
    const body = (await published.json()) as WeeklyReviewDetail;
    expect(body.publishedAt).toEqual(expect.any(Number));
    expect(body.publishedBy).toBe("Admin");

    expect(
      (await as(team.adminId, `/api/reviews/${id}/publish`, { method: "POST", body: {} })).status,
    ).toBe(409);
    const locked = await as(team.adminId, `/api/reviews/${id}/notes`, {
      method: "PUT",
      body: { notesMd: "Changed" },
    });
    expect(locked.status).toBe(409);
    expect(((await locked.json()) as { error: string }).error).toBe("review_published");

    const audit = await db().select().from(auditLog).where(eq(auditLog.teamId, team.teamId));
    expect(audit.map((entry) => entry.action).sort()).toEqual([
      "weekly_review.notes_saved",
      "weekly_review.published",
    ]);
    expect(JSON.stringify(audit)).not.toContain("pricing page");
  });

  it("shows each person only the projects they see, once published", async () => {
    const { team, guest, id } = await compiled();
    await as(team.adminId, `/api/reviews/${id}/publish`, { method: "POST", body: {} });

    const intern = await get(team.internId, id);
    expect(intern.status).toBe(200);
    expect(intern.body.approved.map((row) => row.project.id)).toEqual([team.projectA]);
    expect(intern.body.approvedTotal).toBe(1);
    expect(intern.body.firstTimeRate).toBe(1);
    expect(intern.body.slipped).toEqual([]);
    expect(intern.body.red.map((row) => row.project.id)).toEqual([team.projectA]);
    // Blocked flags are for those who may clear them; people with no check-ins for owners and admins.
    expect(intern.body.blocked).toBeNull();
    expect(intern.body.noCheckins).toBeNull();
    expect(intern.body.canManage).toBe(false);

    const lead = await get(team.memberId, id);
    expect(lead.body.slipped.map((task) => task.title)).toEqual(["B work"]);
    expect(lead.body.blocked?.map((row) => row.project.id)).toEqual([team.projectB]);
    expect(lead.body.noCheckins).toBeNull();
    expect(lead.body.approved.map((row) => row.project.id)).toContain(team.projectB);

    // Guests are outside the team's rhythm.
    expect((await as(guest, "/api/reviews")).status).toBe(404);
    expect((await as(guest, `/api/reviews/${id}`)).status).toBe(404);
  });

  it("returns 404 for another team's review", async () => {
    const { id } = await compiled();
    const other = await makeTeam("Other");
    expect((await get(other.adminId, id)).status).toBe(404);
    expect(
      (await as(other.adminId, `/api/reviews/${id}/publish`, { method: "POST", body: {} })).status,
    ).toBe(404);
    expect((await as(other.adminId, "/api/reviews/not a valid id")).status).toBe(404);
  });

  it("refuses notes that are too long", async () => {
    const { team, id } = await compiled();
    const res = await as(team.adminId, `/api/reviews/${id}/notes`, {
      method: "PUT",
      body: { notesMd: "x".repeat(10_001) },
    });
    expect(res.status).toBe(400);
  });
});
