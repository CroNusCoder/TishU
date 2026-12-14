import {
  type Goal,
  type GoalResponse,
  type GoalsResponse,
  quarterOf,
  type WeeklyReviewDetail,
  type WeeklyReviewsResponse,
  zonedDateTime,
} from "@tishu/shared";
import { eq } from "drizzle-orm";
import { ulid } from "ulid";
import { beforeEach, describe, expect, it } from "vitest";
import { auditLog, goals, members, tasks, teams } from "../src/db/schema";
import { goalCounts } from "../src/lib/goals";
import { compileWeeklyReview } from "../src/lib/weekly-review";
import { as, db, errorBody, makeTeam } from "./helpers";

// Step 3.03. Quarter 2026-Q2 is 1 April to 30 June on the team's clock.

const IST = "Asia/Kolkata";
const LA = "America/Los_Angeles";
const Q = "2026-Q2";
const IN_Q = Date.UTC(2026, 4, 10);
const LONG_AGO = Date.UTC(2025, 0, 1);

type Team = Awaited<ReturnType<typeof makeTeam>>;

beforeEach(async () => {
  await db().run("DELETE FROM teams");
});

let seq = 0;
async function addTask(
  team: Team,
  projectId: string,
  createdAt: number,
  fields: Partial<typeof tasks.$inferInsert> = {},
) {
  seq += 1;
  await db()
    .insert(tasks)
    .values({
      id: ulid(),
      teamId: team.teamId,
      number: seq,
      projectId,
      title: `Task ${seq}`,
      createdBy: team.adminId,
      createdAt,
      updatedAt: createdAt,
      ...fields,
    });
}

const goalBody = (overrides: Record<string, unknown> = {}) => ({
  title: "Ship the beta",
  quarter: Q,
  progressMode: "manual",
  manualPercent: 10,
  ...overrides,
});

async function create(team: Team, overrides: Record<string, unknown> = {}) {
  const res = await as(team.adminId, "/api/goals", { method: "POST", body: goalBody(overrides) });
  expect(res.status).toBe(201);
  return ((await res.json()) as GoalResponse).goal;
}

async function list(memberId: string, quarter = Q) {
  const res = await as(memberId, `/api/goals?quarter=${quarter}`);
  expect(res.status).toBe(200);
  return (await res.json()) as GoalsResponse;
}

describe("goal progress", () => {
  it("counts approved tasks made this quarter in the linked branch and the branches under it", async () => {
    const team = await makeTeam();
    const child = await team.addProject("Child", team.projectA);
    const grandchild = await team.addProject("Grandchild", child);
    await addTask(team, team.projectA, IN_Q, { status: "done", doneAt: IN_Q });
    await addTask(team, child, IN_Q, { status: "done", doneAt: IN_Q });
    await addTask(team, grandchild, IN_Q, { status: "doing" });
    await addTask(team, team.projectA, IN_Q, { status: "submitted" });
    // Not counted: archived, made last quarter, in another branch.
    await addTask(team, team.projectA, IN_Q, { status: "done", archivedAt: IN_Q });
    await addTask(team, team.projectA, Date.UTC(2026, 2, 1), { status: "done" });
    await addTask(team, team.projectB, IN_Q, { status: "done" });

    const goal = await create(team, {
      progressMode: "tasks",
      manualPercent: null,
      projectIds: [team.projectA],
    });
    expect(goal).toMatchObject({ approved: 2, total: 4, percent: 50 });
  });

  it("shows no percent before there are tasks, and the set figure in manual mode", async () => {
    const team = await makeTeam();
    const empty = await create(team, {
      progressMode: "tasks",
      manualPercent: null,
      projectIds: [team.projectB],
    });
    expect(empty).toMatchObject({ percent: null, total: 0 });
    await addTask(team, team.projectB, IN_Q, { status: "done" });
    const manual = await create(team, { manualPercent: 35, projectIds: [team.projectB] });
    expect(manual).toMatchObject({ percent: 35, approved: 0, total: 0 });
  });

  it("draws the quarter's edges at the team's midnight", async () => {
    const team = await makeTeam();
    const goalId = ulid();
    await db().insert(goals).values({
      id: goalId,
      teamId: team.teamId,
      title: "Edges",
      quarter: Q,
      progressMode: "tasks",
      createdBy: team.adminId,
      createdAt: IN_Q,
      updatedAt: IN_Q,
    });
    await db().run(
      `INSERT INTO goal_projects (goal_id, project_id, team_id) VALUES ('${goalId}', '${team.projectA}', '${team.teamId}')`,
    );
    // 31 March 23:59 and 1 April 00:00, on each clock.
    for (const zone of [IST, LA]) {
      await addTask(team, team.projectA, zonedDateTime("2026-03-31", "23:59", zone));
      await addTask(team, team.projectA, zonedDateTime("2026-04-01", "00:00", zone));
      await addTask(team, team.projectA, zonedDateTime("2026-06-30", "23:59", zone));
      await addTask(team, team.projectA, zonedDateTime("2026-07-01", "00:00", zone));
    }
    // In Kolkata: its own two inner tasks, plus LA's 31 March 23:59 and 1 April 00:00 (both 1 April in Kolkata). LA's
    // 30 June 23:59 is 1 July in Kolkata, so out.
    const ist = await goalCounts(db(), team.teamId, [goalId], Q, IST);
    expect(ist.get(goalId)?.total).toBe(4);
    // In Los Angeles: its own two inner tasks, plus Kolkata's 30 June 23:59 and 1 July 00:00 (both 30 June in LA).
    // Kolkata's 31 March 23:59 and 1 April 00:00 are both 31 March in LA, so out.
    const la = await goalCounts(db(), team.teamId, [goalId], Q, LA);
    expect(la.get(goalId)?.total).toBe(4);
    expect(quarterOf(zonedDateTime("2026-03-31", "23:59", IST), IST)).toBe("2026-Q1");
  });
});

describe("the five-goal limit", () => {
  it("allows five active goals a quarter, and done or dropped ones free a place", async () => {
    const team = await makeTeam();
    const made: Goal[] = [];
    for (let i = 0; i < 5; i += 1) made.push(await create(team, { title: `Goal ${i}` }));
    const sixth = await as(team.adminId, "/api/goals", { method: "POST", body: goalBody() });
    expect(sixth.status).toBe(409);
    expect(await sixth.json()).toEqual(errorBody("goal_limit"));

    // A done goal can still be added, and another quarter has its own five.
    await create(team, { title: "Already done", status: "done" });
    await create(team, { title: "Next quarter", quarter: "2026-Q3" });

    const first = made[0];
    if (!first) throw new Error("no goal");
    const dropped = await as(team.adminId, `/api/goals/${first.id}`, {
      method: "PUT",
      body: goalBody({ title: first.title, status: "dropped" }),
    });
    expect(dropped.status).toBe(200);
    await create(team, { title: "In its place" });

    const page = await list(team.adminId);
    expect(page.activeCount).toBe(5);
    expect(page.limit).toBe(5);
    expect(page.goals).toHaveLength(7);
    // At risk first, then on track, then done, then dropped.
    expect(page.goals.at(-1)?.status).toBe("dropped");

    // Putting the dropped goal back on track would make six.
    const back = await as(team.adminId, `/api/goals/${first.id}`, {
      method: "PUT",
      body: goalBody({ title: first.title, status: "on_track" }),
    });
    expect(back.status).toBe(409);
  });

  it("counts a goal moved into a full quarter, but not the goal itself when it stays", async () => {
    const team = await makeTeam();
    for (let i = 0; i < 5; i += 1) await create(team, { title: `Goal ${i}` });
    const later = await create(team, { title: "Later", quarter: "2026-Q3" });
    const move = await as(team.adminId, `/api/goals/${later.id}`, {
      method: "PUT",
      body: goalBody({ title: "Later", quarter: Q }),
    });
    expect(move.status).toBe(409);

    const page = await list(team.adminId);
    const one = page.goals[0];
    if (!one) throw new Error("no goal");
    const edit = await as(team.adminId, `/api/goals/${one.id}`, {
      method: "PUT",
      body: goalBody({ title: "Renamed", status: "at_risk" }),
    });
    expect(edit.status).toBe(200);
    expect(((await edit.json()) as GoalResponse).goal).toMatchObject({
      title: "Renamed",
      status: "at_risk",
    });
  });

  it("archiving frees a place and hides the goal", async () => {
    const team = await makeTeam();
    const made: Goal[] = [];
    for (let i = 0; i < 5; i += 1) made.push(await create(team, { title: `Goal ${i}` }));
    const goal = made[2];
    if (!goal) throw new Error("no goal");
    const res = await as(team.adminId, `/api/goals/${goal.id}/archive`, {
      method: "POST",
      body: {},
    });
    expect(res.status).toBe(200);
    expect((await as(team.adminId, `/api/goals/${goal.id}`)).status).toBe(404);
    await create(team, { title: "New" });
    const [entry] = await db().select().from(auditLog).where(eq(auditLog.action, "goal.archived"));
    expect(entry).toMatchObject({ targetKind: "goal", targetId: goal.id, actorId: team.adminId });
  });
});

describe("who sees and sets goals", () => {
  it("lets leads and members read, not write, and keeps guests out", async () => {
    const team = await makeTeam();
    const guest = await team.addMember("Guest", "guest");
    const goal = await create(team);
    for (const id of [team.memberId, team.internId]) {
      const page = await list(id);
      expect(page.canManage).toBe(false);
      expect(page.goals.map((g) => g.id)).toEqual([goal.id]);
      const post = await as(id, "/api/goals", { method: "POST", body: goalBody() });
      expect(post.status).toBe(404);
      const put = await as(id, `/api/goals/${goal.id}`, { method: "PUT", body: goalBody() });
      expect(put.status).toBe(404);
    }
    expect((await as(guest, `/api/goals?quarter=${Q}`)).status).toBe(404);
    expect((await as(guest, `/api/goals/${goal.id}`)).status).toBe(404);
  });

  it("names only the branches the reader may see", async () => {
    const team = await makeTeam();
    await create(team, { projectIds: [team.projectA, team.projectB] });
    const [mine] = (await list(team.internId)).goals;
    expect(mine?.projects.map((p) => p.name)).toEqual(["Project A"]);
    expect(mine?.hiddenProjects).toBe(1);
    const [all] = (await list(team.adminId)).goals;
    expect(all?.projects).toHaveLength(2);
    expect(all?.hiddenProjects).toBe(0);
  });

  it("keeps each team's goals to itself", async () => {
    const team = await makeTeam();
    const other = await makeTeam("Other");
    const theirs = await create(other);
    expect((await list(team.adminId)).goals).toEqual([]);
    expect((await as(team.adminId, `/api/goals/${theirs.id}`)).status).toBe(404);
    const put = await as(team.adminId, `/api/goals/${theirs.id}`, {
      method: "PUT",
      body: goalBody(),
    });
    expect(put.status).toBe(404);
    const archive = await as(team.adminId, `/api/goals/${theirs.id}/archive`, {
      method: "POST",
      body: {},
    });
    expect(archive.status).toBe(404);
    // Nor can another team's branch or person be linked.
    const branch = await as(team.adminId, "/api/goals", {
      method: "POST",
      body: goalBody({ projectIds: [other.projectA] }),
    });
    expect(branch.status).toBe(400);
    const owner = await as(team.adminId, "/api/goals", {
      method: "POST",
      body: goalBody({ ownerMemberId: other.memberId }),
    });
    expect(owner.status).toBe(400);
  });

  it("refuses a guest or someone who has left as the owner", async () => {
    const team = await makeTeam();
    const guest = await team.addMember("Guest", "guest");
    const gone = await team.addMember("Gone", "member", "ended");
    for (const id of [guest, gone]) {
      const res = await as(team.adminId, "/api/goals", {
        method: "POST",
        body: goalBody({ ownerMemberId: id }),
      });
      expect(res.status).toBe(400);
    }
    const goal = await create(team, { ownerMemberId: team.memberId });
    expect(goal.owner).toEqual({ id: team.memberId, name: "Member" });
  });
});

describe("goals in the weekly review", () => {
  it("shows each goal's progress and its change since last week", async () => {
    const team = await makeTeam();
    await db().update(teams).set({ createdAt: LONG_AGO }).where(eq(teams.id, team.teamId));
    await db().update(members).set({ createdAt: LONG_AGO }).where(eq(members.teamId, team.teamId));
    const manual = await create(team, { title: "By hand", manualPercent: 20 });
    const byTasks = await create(team, {
      title: "By tasks",
      progressMode: "tasks",
      manualPercent: null,
      projectIds: [team.projectA],
    });
    await addTask(team, team.projectA, IN_Q, { status: "done" });
    await addTask(team, team.projectA, IN_Q);

    // The review of 4–10 May, compiled on Monday 11 May.
    await compileWeeklyReview(
      db(),
      { id: team.teamId, timezone: IST },
      zonedDateTime("2026-05-11", "06:00", IST),
    );
    await as(team.adminId, `/api/goals/${manual.id}`, {
      method: "PUT",
      body: goalBody({ title: "By hand", manualPercent: 45 }),
    });
    await addTask(team, team.projectA, IN_Q, { status: "done" });
    await addTask(team, team.projectA, IN_Q, { status: "done" });
    await compileWeeklyReview(
      db(),
      { id: team.teamId, timezone: IST },
      zonedDateTime("2026-05-18", "06:00", IST),
    );

    const reviews = (await (
      await as(team.adminId, "/api/reviews")
    ).json()) as WeeklyReviewsResponse;
    const latest = reviews.reviews.find((r) => r.weekStart === "2026-05-11");
    const earlier = reviews.reviews.find((r) => r.weekStart === "2026-05-04");
    if (!latest || !earlier) throw new Error("no reviews");
    const detail = (await (
      await as(team.adminId, `/api/reviews/${latest.id}`)
    ).json()) as WeeklyReviewDetail;
    expect(detail.goals).toEqual([
      { id: manual.id, title: "By hand", status: "on_track", percent: 45, change: 25 },
      { id: byTasks.id, title: "By tasks", status: "on_track", percent: 75, change: 25 },
    ]);
    const first = (await (
      await as(team.adminId, `/api/reviews/${earlier.id}`)
    ).json()) as WeeklyReviewDetail;
    expect(first.goals.map((g) => g.change)).toEqual([null, null]);
    expect(first.goals.map((g) => g.percent)).toEqual([20, 50]);
  });
});
