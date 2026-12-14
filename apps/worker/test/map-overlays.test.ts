import {
  addDays,
  type MapOverlaysResponse,
  mapOverlaysResponseSchema,
  quarterOf,
  thisWeekIn,
  zonedDay,
  zonedDaySpan,
} from "@tishu/shared";
import { ulid } from "ulid";
import { describe, expect, it } from "vitest";
import { goalProjects, goals, guides, tasks } from "../src/db/schema";
import { as, db, errorBody, makeTeam } from "./helpers";

// Step 3.06: the map's overlays. The rules themselves are tested in packages/shared; these check the reads, the
// team's own clock and, above all, that nobody learns anything about projects they can't see.

const TZ = "Asia/Kolkata"; // makeTeam's default
const DAY = 86_400_000;
type Team = Awaited<ReturnType<typeof makeTeam>>;

async function addTask(
  team: Team,
  projectId: string,
  fields: { assigneeId?: string | null; status?: "todo" | "done"; dueAt?: number | null } = {},
) {
  const now = Date.now();
  await db()
    .insert(tasks)
    .values({
      id: ulid(),
      teamId: team.teamId,
      projectId,
      title: "T",
      createdBy: team.adminId,
      createdAt: now,
      updatedAt: now,
      ...fields,
    });
}

async function addGuide(team: Team, projectId: string, archivedAt: number | null = null) {
  const now = Date.now();
  await db().insert(guides).values({
    id: ulid(),
    teamId: team.teamId,
    projectId,
    title: "How we work",
    bodyMd: "Steps",
    updatedBy: team.adminId,
    updatedAt: now,
    createdAt: now,
    archivedAt,
  });
}

async function addGoal(
  team: Team,
  title: string,
  status: "on_track" | "at_risk" | "done" | "dropped",
  projectIds: string[],
  quarter = quarterOf(Date.now(), TZ),
) {
  const now = Date.now();
  const id = ulid();
  await db().insert(goals).values({
    id,
    teamId: team.teamId,
    title,
    quarter,
    progressMode: "manual",
    manualPercent: 0,
    status,
    createdBy: team.adminId,
    createdAt: now,
    updatedAt: now,
  });
  for (const projectId of projectIds) {
    await db().insert(goalProjects).values({ goalId: id, projectId, teamId: team.teamId });
  }
  return id;
}

async function overlaysFor(memberId: string) {
  const res = await as(memberId, "/api/projects/overlays");
  expect(res.status).toBe(200);
  return mapOverlaysResponseSchema.parse(await res.json());
}

/** The end of a team day `days` from today, minus a minute: a last day like the Members screen stores. */
const lastDay = (days: number) =>
  zonedDaySpan(addDays(zonedDay(Date.now(), TZ), days), TZ).end - 60_000;

describe("map overlays", () => {
  it("guides: marks projects with open tasks and no guide here or above", async () => {
    const team = await makeTeam();
    const child = await team.addProject("Child", team.projectA);
    await addTask(team, team.projectA);
    await addTask(team, child);
    await addTask(team, team.projectB);
    // Project B only has done work: nothing to guide.
    const done = await team.addProject("Done");
    await addTask(team, done, { status: "done" });
    let missing = (await overlaysFor(team.adminId)).guides.missing.map((p) => p.name);
    expect(missing.sort()).toEqual(["Child", "Project A", "Project B"]);

    // A guide on Project A covers its child too; an archived one counts for nothing.
    await addGuide(team, team.projectA);
    await addGuide(team, team.projectB, Date.now());
    missing = (await overlaysFor(team.adminId)).guides.missing.map((p) => p.name);
    expect(missing).toEqual(["Project B"]);
  });

  it("ending soon: people leaving within 14 team days, on the projects where they hold open tasks", async () => {
    const team = await makeTeam();
    const soon = await team.addMember("Soon", "member", "active", lastDay(10));
    const later = await team.addMember("Later", "member", "active", lastDay(15));
    const gone = await team.addMember("Gone", "member", "ended", lastDay(3));
    const today = await team.addMember("Today", "member", "active", lastDay(0));
    for (const id of [soon, later, gone, today]) {
      await team.grant(id, team.projectA);
      await addTask(team, team.projectA, { assigneeId: id });
    }
    await addTask(team, team.projectB, { assigneeId: soon });
    await addTask(team, team.projectB, { assigneeId: soon });
    // Done work doesn't put someone on a project.
    const quiet = await team.addProject("Quiet");
    await addTask(team, quiet, { assigneeId: soon, status: "done" });

    const { ending } = await overlaysFor(team.adminId);
    expect(ending.map((e) => e.name)).toEqual(["Today", "Soon"]);
    const soonRow = ending.find((e) => e.name === "Soon");
    expect(soonRow?.projects.map((p) => [p.name, p.open])).toEqual([
      ["Project A", 1],
      ["Project B", 2],
    ]);
  });

  it("workload: each person's open tasks and those due this team week, and the branches one person holds", async () => {
    const team = await makeTeam();
    const now = Date.now();
    const week = thisWeekIn(TZ, now);
    const bee = await team.addMember("Bee", "member");
    await team.grant(bee, team.projectA);
    await addTask(team, team.projectA, { assigneeId: team.internId, dueAt: week.start });
    await addTask(team, team.projectA, { assigneeId: team.internId, dueAt: week.end });
    await addTask(team, team.projectA, { assigneeId: team.internId, dueAt: week.end + 1 });
    await addTask(team, team.projectA, { assigneeId: bee, dueAt: week.start - 1 });
    await addTask(team, team.projectA, { assigneeId: team.internId, status: "done" });
    await addTask(team, team.projectB, { assigneeId: bee });
    await addTask(team, team.projectB, { assigneeId: null });

    const { workload } = await overlaysFor(team.adminId);
    expect(workload.people).toEqual([
      { id: team.internId, name: "Intern", open: 3, dueThisWeek: 2 },
      { id: bee, name: "Bee", open: 2, dueThisWeek: 0 },
    ]);
    // Intern holds 3 of Project A's 4. Project B is 1 and 1 (with one unassigned): no one holds more than half.
    expect(workload.heavy).toEqual([
      {
        id: team.projectA,
        name: "Project A",
        memberId: team.internId,
        personName: "Intern",
        held: 3,
        open: 4,
      },
    ]);
  });

  it("goals: this quarter's goals with their linked projects, but not dropped or other quarters' ones", async () => {
    const team = await makeTeam();
    await addGoal(team, "Grow", "at_risk", [team.projectA, team.projectB]);
    await addGoal(team, "Ship", "on_track", [team.projectB]);
    await addGoal(team, "Dropped", "dropped", [team.projectA]);
    await addGoal(team, "Old", "on_track", [team.projectA], "2020-Q1");
    await addGoal(team, "Unlinked", "done", []);
    const { goals: list } = await overlaysFor(team.adminId);
    expect(list.map((g) => [g.title, g.status, g.projects.map((p) => p.name)])).toEqual([
      ["Grow", "at_risk", ["Project A", "Project B"]],
      ["Ship", "on_track", ["Project B"]],
    ]);
  });

  it("tells a member only about the projects they're on, whatever the overlay", async () => {
    const team = await makeTeam();
    const other = await team.addMember("Other", "member", "active", lastDay(5));
    await team.grant(other, team.projectB);
    // Project B, which the intern isn't on: Other's work, no guide, a goal.
    await addTask(team, team.projectB, { assigneeId: other });
    await addTask(team, team.projectB, { assigneeId: other });
    // Project A, the intern's: Other has one task here too, and so does the intern.
    await addTask(team, team.projectA, { assigneeId: other });
    await addTask(team, team.projectA, { assigneeId: team.internId });
    await addGoal(team, "Secret", "on_track", [team.projectB]);
    await addGoal(team, "Shared", "on_track", [team.projectA, team.projectB]);

    const seen = await overlaysFor(team.internId);
    const ids = (overlays: MapOverlaysResponse) =>
      new Set([
        ...overlays.guides.missing.map((p) => p.id),
        ...overlays.ending.flatMap((e) => e.projects.map((p) => p.id)),
        ...overlays.workload.heavy.map((p) => p.id),
        ...overlays.goals.flatMap((g) => g.projects.map((p) => p.id)),
      ]);
    expect([...ids(seen)]).toEqual([team.projectA]);
    expect(seen.guides.missing).toEqual([{ id: team.projectA, name: "Project A", open: 2 }]);
    // Other's total counts only what's in Project A.
    expect(seen.workload.people.find((p) => p.id === other)?.open).toBe(1);
    expect(seen.ending.map((e) => [e.name, e.projects.map((p) => p.open)])).toEqual([
      ["Other", [1]],
    ]);
    expect(seen.goals.map((g) => [g.title, g.projects.map((p) => p.name)])).toEqual([
      ["Shared", ["Project A"]],
    ]);
    // The owner sees both projects.
    const all = await overlaysFor(team.adminId);
    expect(ids(all)).toEqual(new Set([team.projectA, team.projectB]));
    expect(all.workload.people.find((p) => p.id === other)?.open).toBe(3);
  });

  it("is a 404 for guests, and never shows another team's projects", async () => {
    const team = await makeTeam();
    const guest = await team.addMember("Guest", "guest");
    await team.grant(guest, team.projectA);
    const res = await as(guest, "/api/projects/overlays");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(errorBody("not_found"));

    const otherTeam = await makeTeam("Other team");
    await addTask(otherTeam, otherTeam.projectA, { assigneeId: otherTeam.internId });
    await addGoal(otherTeam, "Theirs", "on_track", [otherTeam.projectA]);
    const mine = await overlaysFor(team.adminId);
    expect(mine).toEqual({
      guides: { missing: [] },
      ending: [],
      workload: { people: [], heavy: [] },
      goals: [],
    });
  });

  it("marks every branch one person holds, the parent included", async () => {
    const team = await makeTeam();
    for (let i = 0; i < 5; i += 1) {
      const project = await team.addProject(`P${i}`, team.projectA);
      await addTask(team, project, { assigneeId: team.internId, dueAt: Date.now() + i * DAY });
    }
    const overlays = await overlaysFor(team.adminId);
    expect(overlays.guides.missing).toHaveLength(5);
    expect(overlays.workload.heavy.map((h) => h.name)).toContain("Project A");
  });
});
