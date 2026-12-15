import {
  addDays,
  type HomeResponse,
  type ShippedReactionResponse,
  type ShippedResponse,
  type TeamResponse,
  weekdayOf,
  zonedDaySpan,
} from "@tishu/shared";
import { and, eq } from "drizzle-orm";
import { ulid } from "ulid";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  auditLog,
  checkins,
  members,
  reviews,
  submissions,
  tasks,
  teams,
  unavailableDays,
} from "../src/db/schema";
import { as, db, errorBody, makeTeam } from "./helpers";

// Step 3.05: check-in streaks, the team's working days and the shipped wall.

type Team = Awaited<ReturnType<typeof makeTeam>>;

const IST = "Asia/Kolkata";
const NY = "America/New_York";
const LONG_AGO = Date.UTC(2026, 0, 1);
// 02:00 UTC on Tuesday 15 December 2026: 07:30 on Tuesday the 15th in Kolkata, 21:00 on Monday the 14th in New York.
const NOW = Date.UTC(2026, 11, 15, 2, 0);

beforeEach(async () => {
  await db().run("DELETE FROM teams");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

/** A team in `timezone` whose people joined long ago. */
async function oldTeam(timezone: string) {
  const team = await makeTeam();
  await db().update(teams).set({ timezone, createdAt: LONG_AGO }).where(eq(teams.id, team.teamId));
  await db().update(members).set({ createdAt: LONG_AGO }).where(eq(members.teamId, team.teamId));
  return team;
}

async function checkIn(team: Team, memberId: string, ...days: string[]) {
  for (const day of days) {
    await db().insert(checkins).values({
      id: ulid(),
      teamId: team.teamId,
      memberId,
      projectId: team.projectA,
      day,
      done: "Worked",
      createdAt: NOW,
    });
  }
}

async function away(team: Team, memberId: string, fromDay: string, toDay: string) {
  await db().insert(unavailableDays).values({
    id: ulid(),
    teamId: team.teamId,
    memberId,
    fromDay,
    toDay,
    reason: "leave",
    createdBy: team.adminId,
    createdAt: NOW,
  });
}

async function home(memberId: string) {
  const res = await as(memberId, "/api/home");
  expect(res.status).toBe(200);
  return (await res.json()) as HomeResponse;
}

const streakOf = async (memberId: string) => (await home(memberId)).streak?.days ?? null;

async function teamOf(memberId: string) {
  const res = await as(memberId, "/api/team");
  expect(res.status).toBe(200);
  return (await res.json()) as TeamResponse;
}

const rhythm = (memberId: string, body: unknown) =>
  as(memberId, "/api/team/rhythm", { method: "PATCH", body });

describe("check-in streaks", () => {
  it("count from the team's own today, in two timezones at the same instant", async () => {
    const india = await oldTeam(IST);
    const york = await oldTeam(NY);
    // Both posted on Thursday the 10th and Friday the 11th, and nothing since.
    await checkIn(india, india.internId, "2026-12-10", "2026-12-11");
    await checkIn(york, york.internId, "2026-12-10", "2026-12-11");
    // Kolkata is on Tuesday: Monday the 14th was missed, so the streak has ended.
    expect(await streakOf(india.internId)).toBe(0);
    // New York is still on Monday, which isn't over yet.
    expect(await streakOf(york.internId)).toBe(2);
    // Posting Monday's check-in takes New York's to 3.
    await checkIn(york, york.internId, "2026-12-14");
    expect(await streakOf(york.internId)).toBe(3);
  });

  it("skip the weekend: it neither breaks nor extends", async () => {
    const team = await oldTeam(IST);
    await checkIn(team, team.internId, "2026-12-11", "2026-12-13", "2026-12-14");
    // Friday, (Sunday adds nothing), Monday; Tuesday not posted yet.
    expect(await streakOf(team.internId)).toBe(2);
    await checkIn(team, team.internId, "2026-12-15");
    expect(await streakOf(team.internId)).toBe(3);
  });

  it("skip away days: they neither break nor extend", async () => {
    const team = await oldTeam(IST);
    await checkIn(team, team.internId, "2026-12-09", "2026-12-10");
    await away(team, team.internId, "2026-12-11", "2026-12-14");
    expect(await streakOf(team.internId)).toBe(2);
  });

  it("run past the last month, which costs a second read only then", async () => {
    const team = await oldTeam(IST);
    // Every weekday from Monday 2 November to Monday 14 December: 31 working days.
    const days: string[] = [];
    for (let day = "2026-11-02"; day <= "2026-12-14"; day = addDays(day, 1)) {
      if (weekdayOf(day) >= 1 && weekdayOf(day) <= 5) days.push(day);
    }
    await checkIn(team, team.internId, ...days);
    expect(await streakOf(team.internId)).toBe(31);
  });

  it("keep where a long streak stood, so later counts stop there", async () => {
    const team = await oldTeam(IST);
    const days: string[] = [];
    for (let day = "2026-11-02"; day <= "2026-12-14"; day = addDays(day, 1)) {
      if (weekdayOf(day) >= 1 && weekdayOf(day) <= 5) days.push(day);
    }
    await checkIn(team, team.internId, ...days);
    expect(await streakOf(team.internId)).toBe(31);
    const anchorOf = async () =>
      (
        await db()
          .select({ anchor: members.streakAnchor })
          .from(members)
          .where(eq(members.id, team.internId))
      )[0]?.anchor;
    expect(await anchorOf()).toEqual({ day: "2026-12-14", days: 31, capped: false });

    // With the anchor kept, check-ins before it are no longer read: removing them changes nothing.
    await db().run(
      `DELETE FROM checkins WHERE member_id = '${team.internId}' AND day < '2026-12-01'`,
    );
    expect(await streakOf(team.internId)).toBe(31);
    await checkIn(team, team.internId, "2026-12-15");
    expect(await streakOf(team.internId)).toBe(32);

    // Away days and a change to the working days can change any past count, so both clear the anchor.
    const res = await as(team.internId, "/api/availability", {
      body: {
        reason: "exams",
        memberId: team.internId,
        fromDay: "2026-12-21",
        toDay: "2026-12-21",
      },
    });
    expect(res.status).toBe(201);
    expect(await anchorOf()).toBeNull();
  });

  it("end after more than a month with no check-in, even while away", async () => {
    const team = await oldTeam(IST);
    await checkIn(team, team.internId, "2026-10-30");
    await away(team, team.internId, "2026-11-01", "2026-12-14");
    expect(await streakOf(team.internId)).toBe(0);
    await checkIn(team, team.internId, "2026-12-15");
    expect(await streakOf(team.internId)).toBe(1);
  });

  it("end at a missed working day", async () => {
    const team = await oldTeam(IST);
    // Thursday the 10th missed.
    await checkIn(team, team.internId, "2026-12-09", "2026-12-11", "2026-12-14", "2026-12-15");
    expect(await streakOf(team.internId)).toBe(3);
  });

  it("follow the team's working days once an owner changes them", async () => {
    const team = await oldTeam(IST);
    await checkIn(team, team.internId, "2026-12-10", "2026-12-13", "2026-12-14");
    // Monday to Friday: Friday the 11th was missed.
    expect(await streakOf(team.internId)).toBe(1);
    // Sunday to Thursday: Friday is a day off, and Sunday counts.
    expect((await rhythm(team.adminId, { workingDays: [4, 3, 2, 1, 0] })).status).toBe(200);
    expect(await streakOf(team.internId)).toBe(3);
    expect((await teamOf(team.internId)).rhythm).toEqual({
      workingDays: [0, 1, 2, 3, 4],
      streaksOn: true,
    });
  });

  it("are only for leads and members, and only when the team has them on", async () => {
    const team = await oldTeam(IST);
    await checkIn(team, team.adminId, "2026-12-14");
    await checkIn(team, team.internId, "2026-12-14");
    expect(await streakOf(team.adminId)).toBeNull();
    expect(await streakOf(team.internId)).toBe(1);
    expect((await rhythm(team.adminId, { streaksOn: false })).status).toBe(200);
    expect(await streakOf(team.internId)).toBeNull();
    const list = await teamOf(team.adminId);
    expect(list.rhythm.streaksOn).toBe(false);
    expect(list.members.every((m) => m.streak === null)).toBe(true);
  });

  it("show on the Team screen only from 2 days up", async () => {
    const team = await oldTeam(IST);
    await checkIn(team, team.internId, "2026-12-11", "2026-12-14");
    await checkIn(team, team.memberId, "2026-12-14");
    const list = await teamOf(team.internId);
    expect(Object.fromEntries(list.members.map((m) => [m.id, m.streak?.days ?? null]))).toEqual({
      [team.adminId]: null,
      [team.memberId]: null,
      [team.internId]: 2,
    });
  });
});

describe("the team's working days", () => {
  it("are changed only by owners and admins, with a record of it", async () => {
    const team = await oldTeam(IST);
    expect((await teamOf(team.internId)).rhythm).toEqual({
      workingDays: [1, 2, 3, 4, 5],
      streaksOn: true,
    });
    for (const who of [team.internId, team.memberId]) {
      expect((await rhythm(who, { streaksOn: false })).status).toBe(404);
    }
    const res = await rhythm(team.adminId, { workingDays: [1, 2, 3, 4, 5, 6] });
    expect(res.status).toBe(200);
    const [row] = await db()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.teamId, team.teamId), eq(auditLog.action, "rhythm.changed")));
    expect(row?.actorId).toBe(team.adminId);
  });

  it("need at least one day, each once", async () => {
    const team = await oldTeam(IST);
    for (const body of [{ workingDays: [] }, { workingDays: [1, 1] }, { workingDays: [7] }, {}]) {
      const res = await rhythm(team.adminId, body);
      expect(res.status).toBe(400);
    }
    expect((await rhythm(team.adminId, { other: true })).status).toBe(400);
  });
});

// The shipped wall.

let seq = 0;
async function addTask(team: Team, projectId: string, archived = false) {
  seq += 1;
  const id = ulid();
  await db()
    .insert(tasks)
    .values({
      id,
      teamId: team.teamId,
      number: seq,
      projectId,
      title: `Task ${seq}`,
      status: "done",
      createdBy: team.adminId,
      createdAt: LONG_AGO,
      updatedAt: LONG_AGO,
      archivedAt: archived ? NOW : null,
    });
  return id;
}

/** Hands a task in and answers it at `at`. Returns the review's id. */
async function approve(
  team: Team,
  taskId: string,
  memberId: string,
  at: number,
  { decision = "approved", note = "Did the thing" } = {},
) {
  const submissionId = ulid();
  await db()
    .insert(submissions)
    .values({
      id: submissionId,
      teamId: team.teamId,
      taskId,
      memberId,
      noteMd: note,
      links: [],
      round: 1,
      createdAt: at - 60_000,
    });
  const id = ulid();
  await db()
    .insert(reviews)
    .values({
      id,
      teamId: team.teamId,
      submissionId,
      reviewerId: team.adminId,
      decision: decision as "approved" | "changes_requested",
      createdAt: at,
    });
  return id;
}

async function wall(memberId: string) {
  const res = await as(memberId, "/api/shipped");
  expect(res.status).toBe(200);
  return (await res.json()) as ShippedResponse;
}

const react = (memberId: string, id: string, method: "PUT" | "DELETE" = "PUT") =>
  as(memberId, `/api/shipped/${id}/reaction`, { method, body: {} });

async function reacted(memberId: string, id: string, method: "PUT" | "DELETE" = "PUT") {
  const res = await react(memberId, id, method);
  expect(res.status).toBe(200);
  return (await res.json()) as ShippedReactionResponse;
}

describe("the shipped wall", () => {
  it("lists this team week's approvals, newest first, by project access", async () => {
    const team = await oldTeam(IST);
    // The lead hands in work in Project A too, and only the owner sees Project B.
    await team.grant(team.memberId, team.projectA);
    const monday = zonedDaySpan("2026-12-14", IST).start;
    const first = await approve(team, await addTask(team, team.projectA), team.internId, monday, {
      note: "\n## Wrote the **intro** page\nand more",
    });
    const latest = await approve(
      team,
      await addTask(team, team.projectA),
      team.memberId,
      NOW - 1000,
    );
    // The Sunday before ends last week.
    await approve(team, await addTask(team, team.projectA), team.internId, monday - 1);
    await approve(team, await addTask(team, team.projectA), team.internId, NOW - 2000, {
      decision: "changes_requested",
    });
    await approve(team, await addTask(team, team.projectA, true), team.internId, NOW - 3000);
    const elsewhere = await approve(
      team,
      await addTask(team, team.projectB),
      team.memberId,
      NOW - 4000,
    );

    const intern = await wall(team.internId);
    expect(intern).toMatchObject({ weekStart: "2026-12-14", weekEnd: "2026-12-20" });
    expect(intern.items.map((item) => item.id)).toEqual([latest, first]);
    expect(intern.items[1]).toMatchObject({
      person: { id: team.internId, name: "Intern" },
      project: { id: team.projectA, name: "Project A" },
      note: "Wrote the intro page",
      approvedAt: monday,
      reactions: 0,
      reacted: false,
    });
    expect(intern.items[1]?.task.key).toMatch(/^TSK-\d+$/);
    // The owner sees every project.
    expect((await wall(team.adminId)).items.map((item) => item.id)).toEqual([
      latest,
      elsewhere,
      first,
    ]);
  });

  it("uses each team's own week", async () => {
    // 03:00 UTC on Monday the 14th: Monday morning in Kolkata, still Sunday evening in New York.
    const at = Date.UTC(2026, 11, 14, 3, 0);
    const india = await oldTeam(IST);
    const york = await oldTeam(NY);
    const inIndia = await approve(india, await addTask(india, india.projectA), india.internId, at);
    await approve(york, await addTask(york, york.projectA), york.internId, at);
    expect((await wall(india.internId)).items.map((item) => item.id)).toEqual([inIndia]);
    expect(await wall(york.internId)).toMatchObject({ weekStart: "2026-12-14", items: [] });
  });

  it("takes one reaction per person, and lets them take it back", async () => {
    const team = await oldTeam(IST);
    await team.grant(team.memberId, team.projectA);
    const id = await approve(team, await addTask(team, team.projectA), team.internId, NOW - 1000);
    expect(await reacted(team.internId, id)).toEqual({ reactions: 1, reacted: true });
    expect(await reacted(team.internId, id)).toEqual({ reactions: 1, reacted: true });
    expect(await reacted(team.memberId, id)).toEqual({ reactions: 2, reacted: true });
    expect((await wall(team.internId)).items[0]).toMatchObject({ reactions: 2, reacted: true });
    expect(await reacted(team.internId, id, "DELETE")).toEqual({ reactions: 1, reacted: false });
    expect(await reacted(team.internId, id, "DELETE")).toEqual({ reactions: 1, reacted: false });
    expect((await wall(team.adminId)).items[0]).toMatchObject({ reactions: 1, reacted: false });
  });

  it("is a 404 for guests, other teams and work the member can't see", async () => {
    const team = await oldTeam(IST);
    const other = await oldTeam(IST);
    const guest = await team.addMember("Guest", "guest");
    await team.grant(guest, team.projectA);
    const seen = await approve(team, await addTask(team, team.projectA), team.internId, NOW - 1000);
    const hidden = await approve(
      team,
      await addTask(team, team.projectB),
      team.memberId,
      NOW - 1000,
    );
    const archived = await approve(
      team,
      await addTask(team, team.projectA, true),
      team.internId,
      NOW - 1000,
    );

    const res = await as(guest, "/api/shipped");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(errorBody("not_found"));
    expect((await react(guest, seen)).status).toBe(404);
    expect((await react(team.internId, hidden)).status).toBe(404);
    expect((await react(team.internId, archived)).status).toBe(404);
    expect((await react(other.adminId, seen)).status).toBe(404);
    expect((await react(other.adminId, seen, "DELETE")).status).toBe(404);
    expect((await react(team.internId, "01JUNKNOWN000000000000000")).status).toBe(404);
    expect((await wall(other.adminId)).items).toEqual([]);
  });
});
