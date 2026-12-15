import { addDays, type RiskResponse, RISK_RULES, zonedDay } from "@tishu/shared";
import { eq } from "drizzle-orm";
import { ulid } from "ulid";
import { describe, expect, it } from "vitest";
import {
  checkins,
  checklistItems,
  members,
  reviews,
  submissions,
  tasks,
  unavailableDays,
} from "../src/db/schema";
import { as, db, makeTeam } from "./helpers";

const DAY = 86_400_000;
const TZ = "Asia/Kolkata";

type Team = Awaited<ReturnType<typeof makeTeam>>;

async function addTask(
  team: Team,
  values: {
    title: string;
    projectId?: string;
    assigneeId?: string | null;
    dueIn?: number | null;
    createdAgo?: number;
    updatedAgo?: number;
    status?: "todo" | "doing" | "submitted" | "changes_requested" | "done";
    doneAt?: number;
    archived?: boolean;
  },
) {
  const now = Date.now();
  const id = ulid();
  await db()
    .insert(tasks)
    .values({
      id,
      teamId: team.teamId,
      projectId: values.projectId ?? team.projectA,
      title: values.title,
      createdBy: team.adminId,
      assigneeId: values.assigneeId === undefined ? team.internId : values.assigneeId,
      status: values.status ?? "doing",
      dueAt: values.dueIn === null ? null : now + (values.dueIn ?? 2) * DAY,
      doneAt: values.doneAt ?? null,
      createdAt: now - (values.createdAgo ?? 2) * DAY,
      updatedAt: now - (values.updatedAgo ?? 0) * DAY,
      archivedAt: values.archived ? now : null,
    });
  return id;
}

async function radar(memberId: string) {
  const res = await as(memberId, "/api/risk");
  expect(res.status).toBe(200);
  return (await res.json()) as RiskResponse;
}
const titles = (body: RiskResponse) => body.tasks.map((t) => t.title);

describe("GET /api/risk", () => {
  it("lists overdue tasks with their reasons, strongest first, and leaves healthy ones out", async () => {
    const team = await makeTeam("Risk basics");
    await addTask(team, { title: "Fine" });
    await addTask(team, { title: "Late three days", dueIn: -3 });
    await addTask(team, { title: "Late one day", dueIn: -1.2 });
    const body = await radar(team.adminId);
    expect(titles(body)).toEqual(["Late three days", "Late one day"]);
    expect(body.tasks[0]).toMatchObject({
      key: expect.stringMatching(/-\d+$/),
      projectName: "Project A",
      assigneeName: "Intern",
      score: 55,
      reasons: [{ kind: "overdue", days: 3, points: 55 }],
    });
    expect(body.total).toBe(2);
    expect(body.projects).toEqual([{ projectId: team.projectA, count: 2 }]);
  });

  it("leaves out done, archived, undated and far-off tasks", async () => {
    const team = await makeTeam("Risk filters");
    await addTask(team, { title: "Done", dueIn: -3, status: "done", doneAt: Date.now() });
    await addTask(team, { title: "Archived", dueIn: -3, archived: true });
    await addTask(team, { title: "No date", dueIn: null, updatedAgo: 30 });
    await addTask(team, { title: "Next month", dueIn: 30, updatedAgo: 30, createdAgo: 40 });
    expect((await radar(team.adminId)).tasks).toEqual([]);
  });

  it("counts the checklist, quiet days and review rounds", async () => {
    const team = await makeTeam("Risk signals");
    // 80% of the time gone, nothing ticked, quiet for 5 days: 32 + 12.
    const behind = await addTask(team, {
      title: "Behind",
      createdAgo: 8,
      dueIn: 2,
      updatedAgo: 5,
    });
    await db()
      .insert(checklistItems)
      .values(
        [0, 1, 2, 3].map((i) => ({
          id: ulid(),
          teamId: team.teamId,
          taskId: behind,
          label: `Item ${i}`,
          sort: i,
        })),
      );
    // Sent back twice; a comment today keeps it from being quiet: 16, under the threshold, so not listed.
    const bounced = await addTask(team, {
      title: "Bounced",
      status: "changes_requested",
      updatedAgo: 4,
    });
    for (const round of [1, 2]) {
      const submissionId = ulid();
      await db()
        .insert(submissions)
        .values({
          id: submissionId,
          teamId: team.teamId,
          taskId: bounced,
          memberId: team.internId,
          links: [],
          round,
          createdAt: Date.now() - (5 - round) * DAY,
        });
      await db()
        .insert(reviews)
        .values({
          id: ulid(),
          teamId: team.teamId,
          submissionId,
          reviewerId: team.adminId,
          decision: "changes_requested",
          createdAt: Date.now() - (4 - round) * DAY,
        });
    }
    const body = await radar(team.adminId);
    expect(titles(body)).toEqual(["Behind"]);
    expect(body.tasks[0]?.reasons.map((r) => r.kind)).toEqual(["behind", "quiet"]);
    expect(body.tasks[0]?.score).toBe(44);
  });

  it("counts working days the assignee is away before the deadline, and a blocked check-in on the branch", async () => {
    const team = await makeTeam("Risk away");
    const now = Date.now();
    const today = zonedDay(now, TZ);
    // Quiet for four days too (8 points), so each task clears the threshold.
    await addTask(team, { title: "Away", dueIn: 6, updatedAgo: 4 });
    await db()
      .insert(unavailableDays)
      .values({
        id: ulid(),
        teamId: team.teamId,
        memberId: team.internId,
        fromDay: today,
        toDay: addDays(today, 10),
        reason: "leave",
        createdBy: team.adminId,
        createdAt: now,
      });
    await addTask(team, {
      title: "Blocked",
      projectId: team.projectB,
      assigneeId: null,
      updatedAgo: 4,
    });
    await db().insert(checkins).values({
      id: ulid(),
      teamId: team.teamId,
      memberId: team.memberId,
      projectId: team.projectB,
      day: today,
      blocked: "waiting on the vendor",
      isBlocked: true,
      createdAt: now,
    });
    const body = await radar(team.adminId);
    const away = body.tasks.find((t) => t.title === "Away");
    // Six days ahead always holds at least four working days, so the cap is reached.
    expect(away?.reasons[0]).toMatchObject({ kind: "away", points: RISK_RULES.awayMax });
    expect(body.tasks.find((t) => t.title === "Blocked")?.reasons).toEqual([
      { kind: "blocked", count: 1, points: 25 },
      { kind: "quiet", days: 4, points: 8 },
    ]);
  });

  it("weighs an assignee's late finishes from the last 90 days", async () => {
    const team = await makeTeam("Risk history");
    const now = Date.now();
    for (const [late, ago] of [
      [true, 10],
      [true, 20],
      [false, 30],
      [true, 200],
    ] as const) {
      const id = await addTask(team, {
        title: `Old ${ago}`,
        status: "done",
        dueIn: -ago,
        createdAgo: ago + 5,
        doneAt: now - ago * DAY + (late ? DAY : -DAY),
      });
      expect(id).toBeTruthy();
    }
    // Overdue by a day, plus 2 of 3 late (the 200-day-old one is outside the window): 45 + 13.
    await addTask(team, { title: "Again", dueIn: -1.1 });
    const body = await radar(team.adminId);
    expect(body.tasks[0]?.reasons).toEqual([
      { kind: "overdue", days: 1, points: 45 },
      { kind: "late_before", late: 2, finished: 3, points: 13 },
    ]);
  });

  it("counts each person's late finishes once a day and keeps the count on the member", async () => {
    const team = await makeTeam("Risk kept");
    const now = Date.now();
    for (const [ago, late] of [
      [10, true],
      [20, true],
      [30, false],
    ] as const) {
      await addTask(team, {
        title: `Old ${ago}`,
        status: "done",
        dueIn: -ago,
        createdAgo: ago + 5,
        doneAt: now - ago * DAY + (late ? DAY : -DAY),
      });
    }
    await addTask(team, { title: "Again", dueIn: -1.1 });
    const first = await radar(team.adminId);
    expect(first.tasks[0]?.reasons).toContainEqual(
      expect.objectContaining({ kind: "late_before", late: 2, finished: 3 }),
    );
    const [kept] = await db()
      .select({ record: members.lateRecord })
      .from(members)
      .where(eq(members.id, team.internId));
    expect(kept?.record).toEqual({ day: zonedDay(now, TZ), finished: 3, late: 2 });

    // Another late finish today counts from tomorrow: the rest of the day reads the kept count.
    await addTask(team, {
      title: "Late twice",
      status: "done",
      dueIn: -3,
      createdAgo: 5,
      doneAt: now - DAY,
    });
    const second = await radar(team.adminId);
    expect(second.tasks[0]?.reasons).toContainEqual(
      expect.objectContaining({ late: 2, finished: 3 }),
    );

    // A count kept on an earlier day is counted again.
    await db()
      .update(members)
      .set({ lateRecord: { day: addDays(zonedDay(now, TZ), -1), finished: 3, late: 2 } })
      .where(eq(members.id, team.internId));
    const third = await radar(team.adminId);
    expect(third.tasks[0]?.reasons).toContainEqual(
      expect.objectContaining({ late: 3, finished: 4 }),
    );
  });

  it("shows at most ten, and counts the rest", async () => {
    const team = await makeTeam("Risk many");
    for (let i = 0; i < 12; i++) await addTask(team, { title: `Late ${i}`, dueIn: -1 - i });
    const body = await radar(team.adminId);
    expect(body.tasks).toHaveLength(RISK_RULES.listMax);
    expect(body.total).toBe(12);
    expect(body.tasks[0]?.title).toBe("Late 11");
  });

  it("gives a lead only the branches they lead, and members and guests nothing", async () => {
    const team = await makeTeam("Risk scope");
    await team.own(team.memberId, team.projectB);
    const child = await team.addProject("Inside B", team.projectB);
    await addTask(team, { title: "In A", dueIn: -2 });
    await addTask(team, { title: "In B", projectId: team.projectB, dueIn: -2 });
    await addTask(team, { title: "In B's child", projectId: child, dueIn: -2 });
    // The lead can see A as well, but doesn't lead it.
    await team.grant(team.memberId, team.projectA);
    expect(titles(await radar(team.memberId)).sort()).toEqual(["In B", "In B's child"]);
    expect(titles(await radar(team.adminId)).sort()).toEqual(["In A", "In B", "In B's child"]);
    const intern = await radar(team.internId);
    expect(intern).toEqual({ tasks: [], projects: [], total: 0 });
    const guestId = await team.addMember("Guest", "guest");
    await team.grant(guestId, team.projectA);
    expect((await radar(guestId)).tasks).toEqual([]);
  });

  it("never shows another team's tasks", async () => {
    const mine = await makeTeam("Risk mine");
    const theirs = await makeTeam("Risk theirs");
    await addTask(theirs, { title: "Theirs", dueIn: -5 });
    await addTask(mine, { title: "Mine", dueIn: -5 });
    expect(titles(await radar(mine.adminId))).toEqual(["Mine"]);
  });
});
