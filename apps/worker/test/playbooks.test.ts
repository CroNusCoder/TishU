import { env } from "cloudflare:workers";
import { addDays, type ListTemplatesResponse, zonedDateTime, zonedDay } from "@tishu/shared";
import { and, eq } from "drizzle-orm";
import { ulid } from "ulid";
import { beforeEach, describe, expect, it } from "vitest";
import { signInWithIdentity, type VerifiedIdentity } from "../src/auth/signin";
import { runCron } from "../src/cron";
import { buildSeed } from "../src/db/seed";
import {
  auditLog,
  checklistItems,
  guides,
  members,
  projectAccess,
  taskGuides,
  tasks,
  teams,
  templates,
  unavailableDays,
} from "../src/db/schema";
import type { Runtime } from "../src/notify";
import { firstDayBack } from "../src/templates";
import { as, db, makeTeam } from "./helpers";

/** Step 2.09: what templates gained, and onboarding playbooks. */

type Team = Awaited<ReturnType<typeof makeTeam>>;

const runtime = (): Runtime => ({ db: db(), keys: {}, waitUntil: () => undefined });

beforeEach(async () => {
  await db().run("DELETE FROM teams");
  await db().run("DELETE FROM cron_runs");
});

async function save(who: string, body: Record<string, unknown>) {
  const res = await as(who, "/api/templates", { body });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

const use = (who: string, id: string, body: Record<string, unknown>) =>
  as(who, `/api/templates/${id}/use`, { body });

const taskRows = (teamId: string) =>
  db().select().from(tasks).where(eq(tasks.teamId, teamId)).orderBy(tasks.number);

async function addGuide(team: Team, title: string, projectId: string | null = null) {
  const id = ulid();
  const now = Date.now();
  await db().insert(guides).values({
    id,
    teamId: team.teamId,
    projectId,
    title,
    bodyMd: "How to",
    updatedBy: team.adminId,
    updatedAt: now,
    createdAt: now,
  });
  return id;
}

async function away(team: Team, memberId: string, fromDay: string, toDay: string) {
  await db().insert(unavailableDays).values({
    id: ulid(),
    teamId: team.teamId,
    memberId,
    fromDay,
    toDay,
    reason: "leave",
    createdBy: memberId,
    createdAt: Date.now(),
  });
}

const ist = (day: string, time = "21:00") => zonedDateTime(day, time, "Asia/Kolkata");

describe("what a step carries", () => {
  it("becomes a task with its description, checklist and guide", async () => {
    const team = await makeTeam();
    const guideId = await addGuide(team, "Writing questions");
    const id = await save(team.adminId, {
      title: "Lab pack",
      steps: [
        {
          dayOffset: 1,
          title: "Question bank",
          description: "Fifteen problems, easy to hard.",
          checklist: ["Five easy", "Five medium", "Five hard"],
          guideId,
          defaultAssigneeId: team.adminId,
        },
      ],
    });
    expect(
      (await use(team.adminId, id, { projectId: team.projectA, startDay: "2026-06-10" })).status,
    ).toBe(201);

    const [task] = await taskRows(team.teamId);
    expect(task).toMatchObject({
      details: "Fifteen problems, easy to hard.",
      dueAt: ist("2026-06-11"),
    });
    const items = await db()
      .select()
      .from(checklistItems)
      .where(eq(checklistItems.taskId, task?.id ?? ""))
      .orderBy(checklistItems.sort);
    expect(items.map((item) => item.label)).toEqual(["Five easy", "Five medium", "Five hard"]);
    const linked = await db()
      .select()
      .from(taskGuides)
      .where(eq(taskGuides.taskId, task?.id ?? ""));
    expect(linked.map((row) => row.guideId)).toEqual([guideId]);
  });

  it("lists back what was saved, with the guide's name", async () => {
    const team = await makeTeam();
    const guideId = await addGuide(team, "Writing questions");
    await save(team.adminId, {
      title: "T",
      steps: [{ dayOffset: 0, title: "One", checklist: ["a"], guideId, forNewPerson: true }],
    });
    const res = await as(team.adminId, "/api/templates");
    const [template] = ((await res.json()) as ListTemplatesResponse).templates;
    expect(template?.steps[0]).toMatchObject({
      checklist: ["a"],
      guideId,
      guideTitle: "Writing questions",
      forNewPerson: true,
      defaultAssigneeId: null,
    });
  });

  it("refuses a guide from another team, or from a different project than the repeat's", async () => {
    const team = await makeTeam();
    const other = await makeTeam("Other");
    const theirs = await addGuide(other, "Theirs");
    const projectBGuide = await addGuide(team, "B's guide", team.projectB);
    const bad = (guideId: string, extra: Record<string, unknown> = {}) =>
      as(team.adminId, "/api/templates", {
        body: { title: "T", steps: [{ dayOffset: 0, title: "One", guideId }], ...extra },
      });
    expect((await bad(theirs)).status).toBe(400);
    expect(
      (
        await bad(projectBGuide, {
          repeat: { weekday: 5, time: "18:00", projectId: team.projectA },
        })
      ).status,
    ).toBe(400);
  });

  it("refuses a step that goes both to a named person and to the new person", async () => {
    const team = await makeTeam();
    const res = await as(team.adminId, "/api/templates", {
      body: {
        title: "T",
        steps: [
          { dayOffset: 0, title: "One", forNewPerson: true, defaultAssigneeId: team.adminId },
        ],
      },
    });
    expect(res.status).toBe(400);
  });

  it("refuses more checklist lines than fit in one request", async () => {
    const team = await makeTeam();
    const steps = Array.from({ length: 7 }, (_, i) => ({
      dayOffset: i,
      title: `Step ${i}`,
      checklist: Array.from({ length: 10 }, (__, j) => `Item ${j}`),
    }));
    expect((await as(team.adminId, "/api/templates", { body: { title: "T", steps } })).status).toBe(
      400,
    );
  });

  it("a lead can't point a repeat at a project hidden from them", async () => {
    const team = await makeTeam();
    const body = {
      title: "T",
      steps: [{ dayOffset: 0, title: "One" }],
      repeat: { weekday: 5, time: "18:00", projectId: team.projectA },
    };
    expect((await as(team.memberId, "/api/templates", { body })).status).toBe(400);
    await team.grant(team.memberId, team.projectA);
    expect((await as(team.memberId, "/api/templates", { body })).status).toBe(201);
  });
});

describe("the new person", () => {
  const steps = [
    { dayOffset: 0, title: "Set up your laptop", forNewPerson: true },
    { dayOffset: 0, title: "Welcome call" },
  ];

  it("gets the steps marked for them when the template is used for someone", async () => {
    const team = await makeTeam();
    const id = await save(team.adminId, { title: "Onboard", steps });
    const res = await use(team.adminId, id, {
      projectId: team.projectA,
      startDay: "2026-06-10",
      personId: team.internId,
    });
    expect(await res.json()).toEqual({ created: 2, unassigned: 0 });
    const rows = await taskRows(team.teamId);
    expect(rows.map((row) => [row.title, row.assigneeId])).toEqual([
      ["Set up your laptop", team.internId],
      ["Welcome call", null],
    ]);
  });

  it("without anyone named, their steps wait for someone", async () => {
    const team = await makeTeam();
    const id = await save(team.adminId, { title: "Onboard", steps });
    await use(team.adminId, id, { projectId: team.projectA, startDay: "2026-06-10" });
    expect((await taskRows(team.teamId)).every((row) => row.assigneeId === null)).toBe(true);
  });

  it("someone from another team, or who has left, can't be named", async () => {
    const team = await makeTeam();
    const other = await makeTeam("Other");
    const gone = await team.addMember("Gone", "member", "revoked");
    const id = await save(team.adminId, { title: "Onboard", steps });
    for (const personId of [other.internId, gone]) {
      const res = await use(team.adminId, id, {
        projectId: team.projectA,
        startDay: "2026-06-10",
        personId,
      });
      expect(res.status).toBe(404);
    }
    expect(await taskRows(team.teamId)).toEqual([]);
  });
});

describe("day offsets and away days", () => {
  it("finds the first day back, joining stretches that touch", () => {
    const spans = [
      { fromDay: "2026-06-11", toDay: "2026-06-12" },
      { fromDay: "2026-06-13", toDay: "2026-06-14" },
      { fromDay: "2026-06-20", toDay: "2026-06-20" },
    ];
    expect(firstDayBack(spans, "2026-06-10")).toBe("2026-06-10");
    expect(firstDayBack(spans, "2026-06-11")).toBe("2026-06-15");
    expect(firstDayBack(spans, "2026-06-14")).toBe("2026-06-15");
    expect(firstDayBack(spans, "2026-06-20")).toBe("2026-06-21");
    expect(firstDayBack([], "2026-06-20")).toBe("2026-06-20");
  });

  it("moves a step past its person's away days, and leaves everyone else's alone", async () => {
    const team = await makeTeam();
    await away(team, team.internId, "2026-06-11", "2026-06-12");
    await away(team, team.internId, "2026-06-13", "2026-06-13");
    const id = await save(team.adminId, {
      title: "Pack",
      steps: [
        { dayOffset: 0, title: "Before", defaultAssigneeId: team.internId },
        { dayOffset: 1, title: "During", defaultAssigneeId: team.internId },
        { dayOffset: 1, title: "Someone else's", defaultAssigneeId: team.adminId },
        { dayOffset: 2, title: "Nobody's" },
        { dayOffset: 5, title: "After", defaultAssigneeId: team.internId },
      ],
    });
    await use(team.adminId, id, { projectId: team.projectA, startDay: "2026-06-10" });

    const due = Object.fromEntries(
      (await taskRows(team.teamId)).map((row) => [row.title, row.dueAt]),
    );
    expect(due).toEqual({
      Before: ist("2026-06-10"),
      // Away 11 to 13 June, back on the 14th.
      During: ist("2026-06-14"),
      "Someone else's": ist("2026-06-11"),
      "Nobody's": ist("2026-06-12"),
      After: ist("2026-06-15"),
    });
  });

  it("another team's away days don't move anything", async () => {
    const team = await makeTeam();
    const other = await makeTeam("Other");
    await away(other, team.internId, "2026-06-10", "2026-06-12");
    const id = await save(team.adminId, {
      title: "Pack",
      steps: [{ dayOffset: 0, title: "One", defaultAssigneeId: team.internId }],
    });
    await use(team.adminId, id, { projectId: team.projectA, startDay: "2026-06-10" });
    expect((await taskRows(team.teamId))[0]?.dueAt).toBe(ist("2026-06-10"));
  });
});

describe("repeats in the team's timezone", () => {
  const NEW_YORK = "America/New_York";

  it("makes each week's set at the team's local time, across a clock change", async () => {
    const team = await makeTeam();
    await db().update(teams).set({ timezone: NEW_YORK }).where(eq(teams.id, team.teamId));
    // Wednesday 21 October 2026, noon in New York.
    const start = zonedDateTime("2026-10-21", "12:00", NEW_YORK);
    const id = await save(team.adminId, {
      title: "Weekly report",
      steps: [{ dayOffset: 0, title: "Report", defaultAssigneeId: team.internId }],
      repeat: { weekday: 5, time: "18:00", projectId: team.projectA },
    });
    // Saved now, so move the first run back to the week this test starts in.
    await db()
      .update(templates)
      .set({ nextRunAt: zonedDateTime("2026-10-23", "18:00", NEW_YORK) })
      .where(eq(templates.id, id));

    // A run every six hours for three weeks.
    for (let clock = start; clock < start + 21 * 86_400_000; clock += 6 * 3_600_000) {
      await runCron(runtime(), clock);
    }
    const rows = await taskRows(team.teamId);
    expect(rows.map((row) => new Date(row.dueAt ?? 0).toISOString())).toEqual([
      "2026-10-23T22:00:00.000Z",
      "2026-10-30T22:00:00.000Z",
      // Clocks went back on 1 November: still 18:00 in New York.
      "2026-11-06T23:00:00.000Z",
    ]);
    expect(rows.map((row) => zonedDay(row.dueAt ?? 0, NEW_YORK))).toEqual([
      "2026-10-23",
      "2026-10-30",
      "2026-11-06",
    ]);
  });

  it("a repeat skips its person's away week but still makes the task", async () => {
    const team = await makeTeam();
    const id = await save(team.adminId, {
      title: "Weekly report",
      steps: [{ dayOffset: 0, title: "Report", defaultAssigneeId: team.internId }],
      repeat: { weekday: 5, time: "18:00", projectId: team.projectA },
    });
    const friday = ist("2026-06-12", "18:00");
    await db().update(templates).set({ nextRunAt: friday }).where(eq(templates.id, id));
    await away(team, team.internId, "2026-06-12", "2026-06-12");
    await runCron(runtime(), friday - 24 * 3_600_000);
    expect((await taskRows(team.teamId))[0]?.dueAt).toBe(ist("2026-06-13", "18:00"));
  });
});

describe("playbooks", () => {
  const steps = [
    { dayOffset: 0, title: "Set up your laptop", forNewPerson: true, checklist: ["Install Node"] },
    { dayOffset: 2, title: "First small fix", forNewPerson: true },
    { dayOffset: 0, title: "Welcome them", defaultAssigneeId: "" },
  ];

  async function setUp() {
    const team = await makeTeam();
    const playbookSteps = steps.map((step) =>
      step.defaultAssigneeId === "" ? { ...step, defaultAssigneeId: team.adminId } : step,
    );
    const playbookId = await save(team.adminId, {
      title: "First week: developer intern",
      steps: playbookSteps,
      playbook: { role: "member", projectId: team.projectA },
    });
    return { team, playbookId };
  }

  async function addWithPlaybook(team: Team, playbookId: string, email: string, role = "member") {
    return as(team.adminId, "/api/members", {
      body: { name: "New Intern", email, role, playbookId },
    });
  }

  const identity = (email: string, sub = `sub-${email}`): VerifiedIdentity => ({
    provider: "google",
    subject: sub,
    email,
    name: "New Intern",
    avatarUrl: null,
  });

  async function newMember(email: string) {
    const [row] = await db().select().from(members).where(eq(members.email, email));
    if (!row) throw new Error("not added");
    return row;
  }

  it("shows as a playbook for its role, with its project", async () => {
    const { team } = await setUp();
    const res = await as(team.adminId, "/api/templates");
    const [template] = ((await res.json()) as ListTemplatesResponse).templates;
    expect(template?.playbook).toEqual({
      role: "member",
      projectId: team.projectA,
      projectName: "Project A",
    });
    expect(template?.repeat).toBeNull();
  });

  it("can't also repeat", async () => {
    const team = await makeTeam();
    const res = await as(team.adminId, "/api/templates", {
      body: {
        title: "T",
        steps: [{ dayOffset: 0, title: "One" }],
        repeat: { weekday: 5, time: "18:00", projectId: team.projectA },
        playbook: { role: "member", projectId: team.projectA },
      },
    });
    expect(res.status).toBe(400);
  });

  it("can't be for an owner or a guest", async () => {
    const team = await makeTeam();
    for (const role of ["owner", "guest"]) {
      const res = await as(team.adminId, "/api/templates", {
        body: {
          title: "T",
          steps: [{ dayOffset: 0, title: "One" }],
          playbook: { role, projectId: team.projectA },
        },
      });
      expect(res.status).toBe(400);
    }
  });

  it("adding someone with one gives them its project and waits for their first sign-in", async () => {
    const { team, playbookId } = await setUp();
    const res = await addWithPlaybook(team, playbookId, "new.intern@example.com");
    expect(res.status).toBe(201);
    const member = await newMember("new.intern@example.com");
    expect(member.playbookId).toBe(playbookId);
    const access = await db()
      .select()
      .from(projectAccess)
      .where(eq(projectAccess.memberId, member.id));
    expect(access.map((row) => row.projectId)).toEqual([team.projectA]);
    // Nothing yet: they haven't signed in.
    expect(await taskRows(team.teamId)).toEqual([]);
    const audits = await db()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.teamId, team.teamId), eq(auditLog.action, "member.playbook_set")));
    expect(audits).toHaveLength(1);
  });

  it("a playbook for another role, another team's, or an archived one can't be picked", async () => {
    const { team, playbookId } = await setUp();
    const other = await setUp();
    expect((await addWithPlaybook(team, playbookId, "a@example.com", "lead")).status).toBe(400);
    expect((await addWithPlaybook(team, other.playbookId, "b@example.com")).status).toBe(400);
    const plain = await save(team.adminId, {
      title: "Plain",
      steps: [{ dayOffset: 0, title: "x" }],
    });
    expect((await addWithPlaybook(team, plain, "c@example.com")).status).toBe(400);
    await as(team.adminId, `/api/templates/${playbookId}/archive`, { body: {} });
    expect((await addWithPlaybook(team, playbookId, "d@example.com")).status).toBe(400);
    expect(await db().select().from(members).where(eq(members.email, "a@example.com"))).toEqual([]);
  });

  it("fires exactly once, on their first sign-in, dated from that day", async () => {
    const { team, playbookId } = await setUp();
    await addWithPlaybook(team, playbookId, "first@example.com");
    const now = ist("2026-06-10", "10:00");

    const result = await signInWithIdentity(runtime(), identity("first@example.com"), now);
    expect(result.kind).toBe("signed_in");
    const member = await newMember("first@example.com");
    const rows = await taskRows(team.teamId);
    expect(rows.map((row) => [row.title, row.assigneeId, row.dueAt])).toEqual([
      ["Set up your laptop", member.id, ist("2026-06-10")],
      ["First small fix", member.id, ist("2026-06-12")],
      ["Welcome them", team.adminId, ist("2026-06-10")],
    ]);
    expect(member.playbookId).toBeNull();
    const items = await db()
      .select()
      .from(checklistItems)
      .where(eq(checklistItems.taskId, rows[0]?.id ?? ""));
    expect(items.map((item) => item.label)).toEqual(["Install Node"]);

    // Signing in again, on another day, makes nothing more.
    await signInWithIdentity(runtime(), identity("first@example.com"), ist("2026-06-11", "10:00"));
    expect(await taskRows(team.teamId)).toHaveLength(3);
  });

  it("two sign-ins at the same moment make one set", async () => {
    const { team, playbookId } = await setUp();
    await addWithPlaybook(team, playbookId, "twice@example.com");
    const now = ist("2026-06-10", "10:00");
    await signInWithIdentity(runtime(), identity("twice@example.com"), now);
    // The membership is now theirs; a second device signing in at once still finds the claim gone.
    await Promise.all([
      signInWithIdentity(runtime(), identity("twice@example.com"), now),
      signInWithIdentity(runtime(), identity("twice@example.com"), now),
    ]);
    expect(await taskRows(team.teamId)).toHaveLength(3);
  });

  it("their first-week steps move past away days marked before they started", async () => {
    const { team, playbookId } = await setUp();
    await addWithPlaybook(team, playbookId, "away@example.com");
    const member = await newMember("away@example.com");
    await away(team, member.id, "2026-06-12", "2026-06-12");
    await signInWithIdentity(runtime(), identity("away@example.com"), ist("2026-06-10", "10:00"));
    const fix = (await taskRows(team.teamId)).find((row) => row.title === "First small fix");
    expect(fix?.dueAt).toBe(ist("2026-06-13"));
  });

  it("a playbook archived before they sign in makes nothing, and doesn't block signing in", async () => {
    const { team, playbookId } = await setUp();
    await addWithPlaybook(team, playbookId, "late@example.com");
    await as(team.adminId, `/api/templates/${playbookId}/archive`, { body: {} });
    const result = await signInWithIdentity(runtime(), identity("late@example.com"), Date.now());
    expect(result.kind).toBe("signed_in");
    expect(await taskRows(team.teamId)).toEqual([]);
  });

  it("uses the team's timezone for 'that day'", async () => {
    const { team, playbookId } = await setUp();
    await db().update(teams).set({ timezone: "America/New_York" }).where(eq(teams.id, team.teamId));
    await addWithPlaybook(team, playbookId, "ny@example.com");
    // 08:00 on 11 June in Kolkata is still 10 June in New York.
    await signInWithIdentity(runtime(), identity("ny@example.com"), ist("2026-06-11", "08:00"));
    const first = (await taskRows(team.teamId))[0];
    expect(first?.dueAt).toBe(zonedDateTime("2026-06-10", "21:00", "America/New_York"));
    expect(zonedDay(first?.dueAt ?? 0, "America/New_York")).toBe(addDays("2026-06-09", 1));
  });
});

describe("the local seed", () => {
  it("has the three design templates and the developer intern playbook", async () => {
    for (const statement of buildSeed(Date.now())) await env.DB.prepare(statement).run();
    const rows = await db().select().from(templates);
    const playbook = rows.find((row) => row.title === "First week: developer intern");
    expect(playbook).toMatchObject({ playbookRole: "member", repeatRule: null });
    expect(playbook?.steps.some((step) => step.forNewPerson)).toBe(true);
    expect(
      rows
        .filter((row) => row.playbookRole === null)
        .map((row) => row.title)
        .sort(),
    ).toEqual(["Contest prep", "New lab content pack", "Weekly intern report"]);
  });
});
