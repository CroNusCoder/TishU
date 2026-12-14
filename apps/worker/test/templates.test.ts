import { env } from "cloudflare:workers";
import {
  istDateTime,
  istDay,
  type ListTasksResponse,
  type ListTemplatesResponse,
  nextWeeklyAt,
  templateMeta,
} from "@tishu/shared";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { runCron } from "../src/cron";
import { buildSeed } from "../src/db/seed";
import { auditLog, notifications, reminders, tasks, templates, teams } from "../src/db/schema";
import type { Runtime } from "../src/notify";
import { as, db, makeTeam } from "./helpers";

type Team = Awaited<ReturnType<typeof makeTeam>>;

const runtime = (): Runtime => ({ db: db(), keys: {}, waitUntil: () => undefined });

// A run looks across every team, and storage is shared within a file, so each test starts empty.
beforeEach(async () => {
  await db().run("DELETE FROM teams");
  await db().run("DELETE FROM cron_runs");
});

const FRIDAY = 5;

async function save(who: string, body: Record<string, unknown>) {
  const res = await as(who, "/api/templates", { body });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

const taskRows = (teamId: string) => db().select().from(tasks).where(eq(tasks.teamId, teamId));

const list = async (who: string) =>
  ((await (await as(who, "/api/templates")).json()) as ListTemplatesResponse).templates;

describe("who can do what", () => {
  const steps = [{ dayOffset: 0, title: "One" }];

  it("owners, admins and leads can create, change or archive; members get 404", async () => {
    const team = await makeTeam();
    const id = await save(team.adminId, { title: "T", steps });
    // A lead (step 2.09).
    const leadsOwn = await save(team.memberId, { title: "Lead's", steps });
    expect(
      (
        await as(team.memberId, `/api/templates/${leadsOwn}`, {
          method: "PUT",
          body: { title: "Lead's, renamed", steps },
        })
      ).status,
    ).toBe(200);
    for (const who of [team.internId]) {
      expect((await as(who, "/api/templates", { body: { title: "T", steps } })).status).toBe(404);
      expect(
        (await as(who, `/api/templates/${id}`, { method: "PUT", body: { title: "T", steps } }))
          .status,
      ).toBe(404);
      expect((await as(who, `/api/templates/${id}/archive`, { body: {} })).status).toBe(404);
    }
  });

  it("using one follows Create tasks for others", async () => {
    const team = await makeTeam();
    const id = await save(team.adminId, { title: "T", steps });
    const use = (who: string) =>
      as(who, `/api/templates/${id}/use`, {
        body: { projectId: team.projectA, startDay: "2026-06-10" },
      });
    // A lead with only a grant can see the project, but tasks go in their own branches.
    await team.grant(team.memberId, team.projectA);
    expect((await use(team.memberId)).status).toBe(403);
    await team.own(team.memberId, team.projectA);
    expect((await use(team.memberId)).status).toBe(201);
    expect((await use(team.internId)).status).toBe(403);
    await db().update(teams).set({ membersCanAssign: true }).where(eq(teams.id, team.teamId));
    expect((await use(team.internId)).status).toBe(201);
  });

  it("nobody can use one on a project they can't see", async () => {
    const team = await makeTeam();
    const id = await save(team.adminId, { title: "T", steps });
    const res = await as(team.memberId, `/api/templates/${id}/use`, {
      body: { projectId: team.projectA, startDay: "2026-06-10" },
    });
    expect(res.status).toBe(404);
  });

  it("another team's templates can't be seen or touched", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    const id = await save(other.adminId, { title: "Theirs", steps });
    expect(await list(team.adminId)).toEqual([]);
    const paths: [string, string, unknown][] = [
      ["PUT", `/api/templates/${id}`, { title: "T", steps }],
      ["POST", `/api/templates/${id}/archive`, {}],
      ["POST", `/api/templates/${id}/use`, { projectId: team.projectA, startDay: "2026-06-10" }],
    ];
    for (const [method, path, body] of paths) {
      expect((await as(team.adminId, path, { method, body })).status, path).toBe(404);
    }
  });

  it("a template can't name someone, a prompt or a project from another team", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    const made = await as(other.adminId, "/api/prompts", { body: { title: "P", body: "B" } });
    const promptId = ((await made.json()) as { id: string }).id;
    const bad = [
      { steps: [{ dayOffset: 0, title: "T", defaultAssigneeId: other.internId }] },
      { steps: [{ dayOffset: 0, title: "T", promptId }] },
      {
        steps: [{ dayOffset: 0, title: "T" }],
        repeat: { weekday: FRIDAY, time: "18:00", projectId: other.projectA },
      },
    ];
    for (const fields of bad) {
      const res = await as(team.adminId, "/api/templates", { body: { title: "T", ...fields } });
      expect(res.status).toBe(400);
    }
  });

  it.each([
    ["no steps", { title: "T", steps: [] }],
    ["no title", { title: " ", steps: [{ dayOffset: 0, title: "x" }] }],
    ["a negative day", { title: "T", steps: [{ dayOffset: -1, title: "x" }] }],
    [
      "a bad time",
      {
        title: "T",
        steps: [{ dayOffset: 0, title: "x" }],
        repeat: { weekday: 1, time: "25:00", projectId: "ID" },
      },
    ],
    [
      "a bad weekday",
      {
        title: "T",
        steps: [{ dayOffset: 0, title: "x" }],
        repeat: { weekday: 7, time: "18:00", projectId: "ID" },
      },
    ],
  ])("rejects %s", async (_name, body) => {
    const team = await makeTeam();
    expect((await as(team.adminId, "/api/templates", { body })).status).toBe(400);
  });
});

describe("use template", () => {
  async function setUp() {
    const team = await makeTeam();
    const made = await as(team.adminId, "/api/prompts", { body: { title: "MCQ", body: "Hi" } });
    const promptId = ((await made.json()) as { id: string }).id;
    const id = await save(team.adminId, {
      title: "New lab pack",
      steps: [
        { dayOffset: 0, title: "Outline", defaultAssigneeId: team.internId },
        { dayOffset: 2, title: "Question bank", defaultAssigneeId: team.internId, promptId },
        { dayOffset: 6, title: "Review", defaultAssigneeId: team.adminId },
      ],
    });
    return { team, id, promptId };
  }

  const use = (team: Team, id: string, projectId = team.projectA, who = team.adminId) =>
    as(who, `/api/templates/${id}/use`, { body: { projectId, startDay: "2026-07-01" } });

  it("creates every task at once, due by day offset at 9 PM IST", async () => {
    const { team, id } = await setUp();
    const res = await use(team, id);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ created: 3, unassigned: 0 });

    const rows = await taskRows(team.teamId);
    const byTitle = (title: string) => rows.find((row) => row.title === title);
    expect(byTitle("Outline")?.dueAt).toBe(istDateTime("2026-07-01", "21:00"));
    expect(byTitle("Question bank")?.dueAt).toBe(istDateTime("2026-07-03", "21:00"));
    expect(byTitle("Review")?.dueAt).toBe(istDateTime("2026-07-07", "21:00"));
    expect(byTitle("Outline")).toMatchObject({
      assigneeId: team.internId,
      createdBy: team.adminId,
      projectId: team.projectA,
      status: "todo",
    });
  });

  it("numbers the tasks in turn after the team's last one, and records each with the template", async () => {
    const { team, id } = await setUp();
    await as(team.adminId, "/api/tasks", { body: { projectId: team.projectA, title: "Before" } });
    await use(team, id);
    const rows = await taskRows(team.teamId);
    expect(rows.map((row) => row.number).sort()).toEqual([1, 2, 3, 4]);
    expect(rows.find((row) => row.title === "Before")?.number).toBe(1);
    expect(rows.every((row) => row.title === "Before" || row.reviewerId === team.adminId)).toBe(
      true,
    );
    const [counter] = await db().select().from(teams).where(eq(teams.id, team.teamId));
    expect(counter?.taskSeq).toBe(4);

    const audit = await db().select().from(auditLog).where(eq(auditLog.teamId, team.teamId));
    const fromTemplate = audit.filter((row) => row.detail?.template === id);
    expect(fromTemplate).toHaveLength(3);
    expect(
      fromTemplate.every((row) => row.action === "task.created" && row.actorId === team.adminId),
    ).toBe(true);
  });

  it("gives each task its prompt's current version, at the moment it's used", async () => {
    const { team, id, promptId } = await setUp();
    await as(team.adminId, `/api/prompts/${promptId}`, { method: "PATCH", body: { body: "V2" } });
    await use(team, id);
    const rows = await taskRows(team.teamId);
    const withPrompt = rows.find((row) => row.title === "Question bank");
    const res = await as(team.adminId, `/api/tasks/${withPrompt?.id}`);
    expect(await res.json()).toMatchObject({ promptTitle: "MCQ", promptVersion: 2 });
  });

  it("someone who can't see the project isn't given their step, and the count says so", async () => {
    const { team, id } = await setUp();
    // The intern is only on project A.
    const res = await use(team, id, team.projectB);
    expect(await res.json()).toEqual({ created: 3, unassigned: 2 });
    const rows = await taskRows(team.teamId);
    expect(rows.find((row) => row.title === "Outline")?.assigneeId).toBeNull();
    expect(rows.find((row) => row.title === "Review")?.assigneeId).toBe(team.adminId);
  });

  it("writes reminders, and marks the team as changed", async () => {
    const { team, id } = await setUp();
    await db().update(teams).set({ changedAt: 1 }).where(eq(teams.id, team.teamId));
    // In the future from any test run, so nothing is skipped as past.
    const res = await as(team.adminId, `/api/templates/${id}/use`, {
      body: { projectId: team.projectA, startDay: "2099-01-05" },
    });
    expect(res.status).toBe(201);
    const rows = await db().select().from(reminders).where(eq(reminders.teamId, team.teamId));
    expect(rows).toHaveLength(6);
    const [row] = await db().select().from(teams).where(eq(teams.id, team.teamId));
    expect(row?.changedAt).toBeGreaterThan(1);
  });

  it("tells each person once, however many tasks they got, and not the person who used it", async () => {
    const { team, id } = await setUp();
    await use(team, id);
    const forIntern = await db()
      .select()
      .from(notifications)
      .where(eq(notifications.memberId, team.internId));
    expect(forIntern).toHaveLength(1);
    expect(forIntern[0]).toMatchObject({
      title: "Admin",
      body: 'assigned you 2 tasks from "New lab pack"',
      link: "/tasks",
    });
    const forAdmin = await db()
      .select()
      .from(notifications)
      .where(eq(notifications.memberId, team.adminId));
    expect(forAdmin).toEqual([]);
  });

  it("rejects a bad date", async () => {
    const { team, id } = await setUp();
    const res = await as(team.adminId, `/api/templates/${id}/use`, {
      body: { projectId: team.projectA, startDay: "2026-02-31" },
    });
    expect(res.status).toBe(400);
  });

  it("an archived template can't be used and leaves the list", async () => {
    const { team, id } = await setUp();
    await as(team.adminId, `/api/templates/${id}/archive`, { body: {} });
    expect((await use(team, id)).status).toBe(404);
    expect(await list(team.adminId)).toEqual([]);
  });
});

describe("weekly repeats", () => {
  // Monday 8 June 2026, noon IST.
  const MONDAY = istDateTime("2026-06-08", "12:00");
  const FRI_JUNE_12 = istDateTime("2026-06-12", "18:00");
  const FRI_JUNE_19 = istDateTime("2026-06-19", "18:00");

  async function setUp(now = MONDAY) {
    const team = await makeTeam();
    const id = await save(team.adminId, {
      title: "Weekly report",
      steps: [{ dayOffset: 0, title: "Weekly summary", defaultAssigneeId: team.internId }],
      repeat: { weekday: FRIDAY, time: "18:00", projectId: team.projectA },
    });
    await db()
      .update(templates)
      .set({ nextRunAt: nextWeeklyAt(now, FRIDAY, "18:00") })
      .where(eq(templates.id, id));
    return { team, id };
  }

  const nextRun = async (id: string) => {
    const [row] = await db().select().from(templates).where(eq(templates.id, id));
    return row?.nextRunAt;
  };

  it("finds the next time that weekday and time come round", () => {
    expect(nextWeeklyAt(MONDAY, FRIDAY, "18:00")).toBe(FRI_JUNE_12);
    // Earlier that Friday still counts. Exactly then, or later, means next week.
    expect(nextWeeklyAt(FRI_JUNE_12 - 1, FRIDAY, "18:00")).toBe(FRI_JUNE_12);
    expect(nextWeeklyAt(FRI_JUNE_12, FRIDAY, "18:00")).toBe(FRI_JUNE_19);
    expect(nextWeeklyAt(FRI_JUNE_12 + 1, FRIDAY, "18:00")).toBe(FRI_JUNE_19);
    // Across a month, and a year.
    expect(istDay(nextWeeklyAt(istDateTime("2026-06-27", "12:00"), FRIDAY, "18:00"))).toBe(
      "2026-07-03",
    );
    expect(istDay(nextWeeklyAt(istDateTime("2026-12-30", "12:00"), FRIDAY, "18:00"))).toBe(
      "2027-01-01",
    );
  });

  it("reads the weekday in IST: 00:30 IST on Saturday is still Friday in UTC", () => {
    const fridayLateUtc = istDateTime("2026-06-13", "00:30");
    expect(new Date(fridayLateUtc).getUTCDay()).toBe(FRIDAY);
    expect(istDay(nextWeeklyAt(fridayLateUtc, 6, "00:30"))).toBe("2026-06-20");
    expect(istDay(nextWeeklyAt(fridayLateUtc - 1, 6, "00:30"))).toBe("2026-06-13");
  });

  it("creates a week's tasks a day ahead, due at the set time", async () => {
    const { team, id } = await setUp();

    await runCron(runtime(), FRI_JUNE_12 - 25 * 3_600_000);
    expect(await taskRows(team.teamId)).toEqual([]);

    await runCron(runtime(), FRI_JUNE_12 - 24 * 3_600_000);
    const rows = await taskRows(team.teamId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      title: "Weekly summary",
      dueAt: FRI_JUNE_12,
      assigneeId: team.internId,
      createdBy: team.adminId,
    });
    expect(await nextRun(id)).toBe(FRI_JUNE_19);
  });

  it("a repeat's tasks are numbered too, and recorded as made by the schedule", async () => {
    const { team } = await setUp();
    await runCron(runtime(), FRI_JUNE_12 - 24 * 3_600_000);
    const [row] = await taskRows(team.teamId);
    expect(row?.number).toBe(1);
    const audit = await db()
      .select()
      .from(auditLog)
      .where(eq(auditLog.targetId, row?.id ?? ""));
    expect(audit.map((entry) => [entry.action, entry.actorId, entry.source])).toEqual([
      ["task.created", null, "cron"],
    ]);
  });

  it("makes one set a week, week after week, whatever runs in between", async () => {
    const { team } = await setUp();
    const FIVE_MINUTES = 5 * 60_000;
    const DAY = 24 * 3_600_000;
    const FRI_JUNE_26 = istDateTime("2026-06-26", "18:00");
    // The runs around each week's creation, and at the deadline, so the test stays fast.
    for (const clock of [
      FRI_JUNE_12 - DAY,
      FRI_JUNE_12 - DAY + FIVE_MINUTES,
      FRI_JUNE_12,
      FRI_JUNE_19 - DAY,
      FRI_JUNE_19 - DAY + FIVE_MINUTES,
      FRI_JUNE_19,
      FRI_JUNE_26 - DAY,
    ]) {
      await runCron(runtime(), clock);
    }
    const rows = await taskRows(team.teamId);
    expect(rows.map((row) => row.dueAt).sort()).toEqual([
      FRI_JUNE_12,
      FRI_JUNE_19,
      istDateTime("2026-06-26", "18:00"),
    ]);
  });

  it("after a long outage, it doesn't make a backlog, and moves to the next one", async () => {
    const { team, id } = await setUp();
    // Three weeks after the Friday it was waiting for.
    const later = FRI_JUNE_12 + 21 * 24 * 3_600_000 + 3_600_000;
    await runCron(runtime(), later);
    expect(await taskRows(team.teamId)).toEqual([]);
    expect(await nextRun(id)).toBe(nextWeeklyAt(later, FRIDAY, "18:00"));
  });

  it("two runs at the same moment make one set", async () => {
    const { team } = await setUp();
    const when = FRI_JUNE_12 - 24 * 3_600_000;
    await Promise.all([runCron(runtime(), when), runCron(runtime(), when)]);
    expect(await taskRows(team.teamId)).toHaveLength(1);
  });

  it("archiving stops it", async () => {
    const { team, id } = await setUp();
    await as(team.adminId, `/api/templates/${id}/archive`, { body: {} });
    await runCron(runtime(), FRI_JUNE_12);
    expect(await taskRows(team.teamId)).toEqual([]);
  });

  it("taking away the repeat stops it", async () => {
    const { team, id } = await setUp();
    await as(team.adminId, `/api/templates/${id}`, {
      method: "PUT",
      body: { title: "Now once", steps: [{ dayOffset: 0, title: "x" }], repeat: null },
    });
    expect(await nextRun(id)).toBeNull();
    await runCron(runtime(), FRI_JUNE_12);
    expect(await taskRows(team.teamId)).toEqual([]);
  });

  it("the people it reaches are told, by the template's name", async () => {
    const { team } = await setUp();
    await runCron(runtime(), FRI_JUNE_12 - 24 * 3_600_000);
    const [note] = await db()
      .select()
      .from(notifications)
      .where(eq(notifications.memberId, team.internId));
    expect(note).toMatchObject({ title: "Weekly report", body: 'assigned you "Weekly summary"' });
  });

  it("shows on the Tasks screen like any other task", async () => {
    const { team } = await setUp(Date.now());
    const next = nextWeeklyAt(Date.now(), FRIDAY, "18:00");
    await runCron(runtime(), next - 24 * 3_600_000);
    const res = await as(team.internId, "/api/tasks?scope=mine");
    const { tasks: mine } = (await res.json()) as ListTasksResponse;
    expect(mine.map((task) => task.title)).toEqual(["Weekly summary"]);
  });
});

describe("listing", () => {
  it("gives names for the people, prompts and project it refers to", async () => {
    const team = await makeTeam();
    const made = await as(team.adminId, "/api/prompts", { body: { title: "MCQ", body: "Hi" } });
    const promptId = ((await made.json()) as { id: string }).id;
    await save(team.adminId, {
      title: "T",
      steps: [{ dayOffset: 1, title: "S", defaultAssigneeId: team.internId, promptId }],
      repeat: { weekday: FRIDAY, time: "18:00", projectId: team.projectA },
    });
    const [template] = await list(team.internId);
    expect(template?.steps[0]).toMatchObject({ assigneeName: "Intern", promptTitle: "MCQ" });
    expect(template?.repeat).toMatchObject({ weekday: FRIDAY, projectName: "Project A" });
  });

  it("describes itself the way the design does", () => {
    const steps = (offsets: number[]) =>
      offsets.map((dayOffset) => ({
        dayOffset,
        title: "x",
        description: null,
        checklist: [],
        defaultAssigneeId: null,
        assigneeName: null,
        forNewPerson: false,
        guideId: null,
        guideTitle: null,
        skills: [],
        promptId: null,
        promptTitle: null,
      }));
    expect(templateMeta({ steps: steps([0, 2, 3, 5, 6]), repeat: null })).toBe("5 tasks · 1 week");
    expect(templateMeta({ steps: steps([0, 1, 2, 4]), repeat: null })).toBe("4 tasks · 5 days");
    expect(templateMeta({ steps: steps([0]), repeat: null })).toBe("1 task · 1 day");
    expect(
      templateMeta({
        steps: steps([0]),
        repeat: { weekday: FRIDAY, time: "18:00", projectId: "p", projectName: "P" },
      }),
    ).toBe("1 task · every Friday");
  });
});

describe("the local seed", () => {
  it("has the three templates in the design", async () => {
    const statements = buildSeed(Date.now());
    for (const statement of statements) await env.DB.prepare(statement).run();
    const rows = await db().select().from(templates);
    // Plus the playbook, checked in playbooks.test.ts.
    expect(
      rows
        .filter((row) => row.playbookRole === null)
        .map((row) => row.title)
        .sort(),
    ).toEqual(["Contest prep", "New lab content pack", "Weekly intern report"]);
    const weekly = rows.find((row) => row.title === "Weekly intern report");
    expect(weekly?.repeatRule).toEqual({ weekday: FRIDAY, time: "18:00" });
    expect(weekly?.nextRunAt).toBeGreaterThan(Date.now());
  });
});

describe("what the list gives away", () => {
  it("a repeat's project stays hidden from someone who can't see it", async () => {
    const team = await makeTeam();
    await save(team.adminId, {
      title: "T",
      steps: [{ dayOffset: 0, title: "S" }],
      repeat: { weekday: FRIDAY, time: "18:00", projectId: team.projectB },
    });
    const [forIntern] = await list(team.internId);
    expect(forIntern?.repeat).toMatchObject({ projectId: null, projectName: null });
    const [forAdmin] = await list(team.adminId);
    expect(forAdmin?.repeat).toMatchObject({ projectId: team.projectB, projectName: "Project B" });
  });
});

describe("how much one request can do", () => {
  it("refuses more steps than fit in the CPU limit", async () => {
    const team = await makeTeam();
    const steps = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ dayOffset: i, title: `S${i}` }));
    expect(
      (await as(team.adminId, "/api/templates", { body: { title: "T", steps: steps(26) } })).status,
    ).toBe(400);
    expect(
      (await as(team.adminId, "/api/templates", { body: { title: "T", steps: steps(25) } })).status,
    ).toBe(201);
  });

  it("a cron run stops when it's done enough, and the next one carries on", async () => {
    const team = await makeTeam();
    const when = istDateTime("2026-06-12", "18:00");
    const repeat = { weekday: FRIDAY, time: "18:00", projectId: team.projectA };
    const big = Array.from({ length: 25 }, (_, i) => ({ dayOffset: 0, title: `S${i}` }));
    for (const title of ["First", "Second"])
      await save(team.adminId, { title, steps: big, repeat });
    await db().update(templates).set({ nextRunAt: when }).where(eq(templates.teamId, team.teamId));

    await runCron(runtime(), when - 24 * 3_600_000);
    expect(await taskRows(team.teamId)).toHaveLength(25);
    await runCron(runtime(), when - 24 * 3_600_000 + 5 * 60_000);
    expect(await taskRows(team.teamId)).toHaveLength(50);
  });
});
