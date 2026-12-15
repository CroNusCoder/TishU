import {
  addMonths,
  monthDays,
  type MonthlyFactsResponse,
  type UpdateDetail,
  type UpdatesResponse,
  zonedDay,
  zonedDaySpan,
} from "@tishu/shared";
import { eq } from "drizzle-orm";
import { ulid } from "ulid";
import { describe, expect, it } from "vitest";
import { decisions, goals, tasks, teamUpdates } from "../src/db/schema";
import { as, db, makeTeam } from "./helpers";

// Step 4.08: the facts a monthly update may use, and the updates kept per team (owners and admins only).

const TZ = "Asia/Kolkata";
const DAY = 86_400_000;
const thisMonth = () => zonedDay(Date.now(), TZ).slice(0, 7);
/** Last month: every fact in it is settled. */
const lastMonth = () => addMonths(thisMonth(), -1);
/** Noon on a day of a month, on the team's clock. */
const at = (month: string, dayOfMonth: number) =>
  zonedDaySpan(`${month}-${String(dayOfMonth).padStart(2, "0")}`, TZ).start + 12 * 3_600_000;

type Team = Awaited<ReturnType<typeof makeTeam>>;

async function task(
  team: Team,
  values: Partial<typeof tasks.$inferInsert> & { title: string },
): Promise<string> {
  const id = ulid();
  const now = Date.now();
  await db()
    .insert(tasks)
    .values({
      id,
      teamId: team.teamId,
      projectId: team.projectA,
      createdBy: team.adminId,
      assigneeId: team.internId,
      status: "todo",
      createdAt: now - 60 * DAY,
      updatedAt: now,
      ...values,
    });
  return id;
}

async function factsFor(team: Team, month: string) {
  const res = await as(team.adminId, `/api/updates/facts?month=${month}`);
  expect(res.status).toBe(200);
  return ((await res.json()) as MonthlyFactsResponse).facts;
}

describe("GET /api/updates/facts", () => {
  it("counts the month's approved work, goals, slips, decisions and what's due next", async () => {
    const team = await makeTeam("Facts month");
    const month = lastMonth();
    const { last } = monthDays(month);
    // Approved in the month: two in A (one first time), one in B.
    await task(team, {
      title: "Pricing page",
      status: "done",
      doneAt: at(month, 5),
      acceptedFirstTime: true,
    });
    await task(team, {
      title: "Signup emails",
      status: "done",
      doneAt: at(month, 9),
      acceptedFirstTime: false,
    });
    await task(team, {
      title: "Onboarding tour",
      projectId: team.projectB,
      status: "done",
      doneAt: at(month, 12),
      acceptedFirstTime: true,
    });
    // Not counted: approved the month before, archived, and another team's.
    await task(team, { title: "Old work", status: "done", doneAt: at(addMonths(month, -1), 20) });
    await task(team, {
      title: "Archived work",
      status: "done",
      doneAt: at(month, 6),
      archivedAt: Date.now(),
    });
    const other = await makeTeam("Facts other");
    await task(other, { title: "Their work", status: "done", doneAt: at(month, 6) });
    // Slipped: approved after its deadline, and still open; one approved on time is not.
    await task(team, {
      title: "Invoice export",
      status: "done",
      dueAt: at(month, 10),
      doneAt: at(month, 13),
    });
    await task(team, { title: "Bank reconciliation", status: "doing", dueAt: at(month, 20) });
    await task(team, {
      title: "On time",
      status: "done",
      dueAt: at(month, 15),
      doneAt: at(month, 14),
    });
    // Due next month and open.
    await task(team, {
      title: "Launch checklist",
      status: "todo",
      dueAt: at(thisMonth(), 28),
      priority: "high",
    });
    // A goal of the quarter the month ends in, set by hand to 40%.
    const now = Date.now();
    const quarter = `${last.slice(0, 4)}-Q${Math.floor((Number(last.slice(5, 7)) - 1) / 3) + 1}`;
    await db().insert(goals).values({
      id: ulid(),
      teamId: team.teamId,
      title: "Ten paying teams",
      quarter,
      progressMode: "manual",
      manualPercent: 40,
      status: "on_track",
      createdBy: team.adminId,
      createdAt: now,
      updatedAt: now,
    });
    await db()
      .insert(decisions)
      .values({
        id: ulid(),
        teamId: team.teamId,
        title: "Keep the free plan for students",
        decisionMd: "Yes.",
        decidedBy: team.adminId,
        decidedOn: `${month}-08`,
        createdBy: team.adminId,
        createdAt: now,
      });

    const facts = await factsFor(team, month);
    const value = (start: string) => facts.find((fact) => fact.label.startsWith(start))?.value;
    expect(value("Tasks approved in ")).toBe(5);
    // Two of the five passed first time.
    expect(value("Per cent of tasks approved")).toBe(40);
    expect(
      facts.filter((fact) => fact.label.includes('in the project "Project A"'))[0]?.value,
    ).toBe(4);
    expect(
      facts.filter((fact) => fact.label.includes('in the project "Project B"'))[0]?.value,
    ).toBe(1);
    expect(value('Per cent progress on the goal "Ten paying teams"')).toBe(40);
    expect(value("Tasks due in ")).toBe(2);
    const labels = facts.map((fact) => fact.label);
    expect(labels).toContainEqual(
      expect.stringMatching(/"Invoice export": approved 3 days after its deadline$/),
    );
    expect(labels).toContainEqual(
      expect.stringMatching(/"Bank reconciliation": still open, \d+ days past/),
    );
    expect(value("Decisions recorded in ")).toBe(1);
    expect(labels).toContain('Decision: "Keep the free plan for students"');
    expect(value("Open tasks due in ")).toBe(1);
    expect(labels).toContainEqual(expect.stringMatching(/"Launch checklist": due \d{4}-\d{2}-28$/));
    // Ids run f1, f2…; every source is a path in the app; no one is named.
    expect(facts.map((fact) => fact.id)).toEqual(facts.map((_, i) => `f${i + 1}`));
    expect(facts.every((fact) => fact.source.path.startsWith("/"))).toBe(true);
    const all = JSON.stringify(facts);
    expect(all).not.toContain("Intern");
    expect(all).not.toContain("Admin");
    expect(all).not.toContain("Their work");
    expect(all).not.toContain("Archived work");
  });

  it("refuses a month that hasn't happened, and a malformed one", async () => {
    const team = await makeTeam("Facts future");
    expect(
      (await as(team.adminId, `/api/updates/facts?month=${addMonths(thisMonth(), 1)}`)).status,
    ).toBe(400);
    expect((await as(team.adminId, "/api/updates/facts?month=2026-13")).status).toBe(400);
    expect((await as(team.adminId, `/api/updates/facts?month=${thisMonth()}`)).status).toBe(200);
  });
});

describe("/api/updates", () => {
  it("saves, lists, edits and deletes an update, with the facts kept as they stood", async () => {
    const team = await makeTeam("Updates crud");
    const month = lastMonth();
    await task(team, { title: "Pricing page", status: "done", doneAt: at(month, 5) });
    const made = await as(team.adminId, "/api/updates", {
      body: { month, audience: "investor", bodyMd: "## Highlights\n\nWe approved 1 task." },
    });
    expect(made.status).toBe(201);
    const update = (await made.json()) as UpdateDetail;
    expect(update).toMatchObject({ month, audience: "investor", updatedBy: "Admin" });
    expect(update.facts.find((fact) => fact.label.startsWith("Tasks approved"))?.value).toBe(1);

    // Later work doesn't change the saved facts.
    await task(team, { title: "Signup emails", status: "done", doneAt: at(month, 6) });
    const read = (await (
      await as(team.adminId, `/api/updates/${update.id}`)
    ).json()) as UpdateDetail;
    expect(read.facts.find((fact) => fact.label.startsWith("Tasks approved"))?.value).toBe(1);

    const edited = await as(team.adminId, `/api/updates/${update.id}`, {
      method: "PUT",
      body: { bodyMd: "## Highlights\n\nWe approved 1 task, and more is coming." },
    });
    expect(edited.status).toBe(200);
    expect(((await edited.json()) as UpdateDetail).bodyMd).toContain("more is coming");

    const list = (await (await as(team.adminId, "/api/updates")).json()) as UpdatesResponse;
    expect(list.updates.map((row) => row.id)).toEqual([update.id]);

    expect((await as(team.adminId, `/api/updates/${update.id}`, { method: "DELETE" })).status).toBe(
      200,
    );
    expect((await as(team.adminId, `/api/updates/${update.id}`)).status).toBe(404);
  });

  it("is for owners and admins only, and keeps each team's to itself", async () => {
    const team = await makeTeam("Updates access");
    const adminRole = await team.addMember("Second admin", "admin");
    const guest = await team.addMember("Guest", "guest");
    const month = lastMonth();
    const made = await as(team.adminId, "/api/updates", {
      body: { month, audience: "team", bodyMd: "Hello" },
    });
    const { id } = (await made.json()) as UpdateDetail;
    expect((await as(adminRole, `/api/updates/${id}`)).status).toBe(200);
    for (const who of [team.memberId, team.internId, guest]) {
      expect((await as(who, "/api/updates")).status).toBe(404);
      expect((await as(who, `/api/updates/${id}`)).status).toBe(404);
      expect((await as(who, `/api/updates/facts?month=${month}`)).status).toBe(404);
      expect(
        (await as(who, "/api/updates", { body: { month, audience: "team", bodyMd: "x" } })).status,
      ).toBe(404);
    }
    const other = await makeTeam("Updates elsewhere");
    expect((await as(other.adminId, `/api/updates/${id}`)).status).toBe(404);
    expect(
      (await as(other.adminId, `/api/updates/${id}`, { method: "PUT", body: { bodyMd: "mine" } }))
        .status,
    ).toBe(404);
    expect((await as(other.adminId, `/api/updates/${id}`, { method: "DELETE" })).status).toBe(404);
    const [row] = await db().select().from(teamUpdates).where(eq(teamUpdates.id, id));
    expect(row?.bodyMd).toBe("Hello");
  });

  it("checks what it's given", async () => {
    const team = await makeTeam("Updates input");
    const month = lastMonth();
    const post = (body: unknown) => as(team.adminId, "/api/updates", { body });
    expect((await post({ month, audience: "press", bodyMd: "x" })).status).toBe(400);
    expect((await post({ month, audience: "team", bodyMd: "x".repeat(20_001) })).status).toBe(400);
    expect(
      (await post({ month: addMonths(thisMonth(), 2), audience: "team", bodyMd: "x" })).status,
    ).toBe(400);
    expect((await post({ month, audience: "team", bodyMd: "x", facts: [] })).status).toBe(400);
  });
});
