import { env } from "cloudflare:workers";
import {
  addDays,
  type MapHistoryResponse,
  mapHistoryResponseSchema,
  zonedDay,
} from "@tishu/shared";
import { and, eq } from "drizzle-orm";
import { ulid } from "ulid";
import { beforeEach, describe, expect, it } from "vitest";
import { runCron, teamJobs } from "../src/cron";
import { getDb } from "../src/db/client";
import { buildSeed } from "../src/db/seed";
import { mapSnapshots, projects, tasks, teams } from "../src/db/schema";
import { snapshotDay, snapshotMap } from "../src/lib/map-history";
import type { Runtime } from "../src/notify";
import { as, db, errorBody, makeTeam } from "./helpers";
import { meter } from "./meter";

// Step 3.07: the map's history. The roll-up rules are tested in packages/shared; these check the nightly write on a
// fake clock (one row per project per day, nothing twice, 180 days kept), what it costs, and who can read it.

const TZ = "Asia/Kolkata"; // makeTeam's default
const DAY = 86_400_000;
type Team = Awaited<ReturnType<typeof makeTeam>>;

// The cron looks across every team, and storage is shared within a file, so each test starts empty.
beforeEach(async () => {
  await db().run("DELETE FROM teams");
  await db().run("DELETE FROM cron_runs");
});

// makeTeam's projects are made now, so a run a day later records today, when they all existed.
const tomorrow = () => Date.now() + DAY;
const team = (t: Team) => ({ id: t.teamId, timezone: TZ });

async function addTask(
  t: Team,
  projectId: string,
  fields: { assigneeId?: string | null; status?: "todo" | "done"; dueAt?: number | null } = {},
) {
  const now = Date.now();
  await db()
    .insert(tasks)
    .values({
      id: ulid(),
      teamId: t.teamId,
      projectId,
      title: "T",
      createdBy: t.adminId,
      createdAt: now,
      updatedAt: now,
      ...fields,
    });
}

const rowsFor = (t: Team) =>
  db().select().from(mapSnapshots).where(eq(mapSnapshots.teamId, t.teamId));

const runtime = (): Runtime => ({ db: db(), keys: {}, waitUntil: () => undefined });

async function history(t: Team, memberId: string, day: string) {
  const res = await as(memberId, `/api/projects/history?day=${day}`);
  expect(res.status).toBe(200);
  return mapHistoryResponseSchema.parse(await res.json());
}

const node = (body: MapHistoryResponse, id: string) => body.nodes.find((n) => n.id === id);

describe("the nightly snapshot", () => {
  it("stores one row per project for the day that has just ended, with its own numbers", async () => {
    const t = await makeTeam();
    const child = await t.addProject("Child", t.projectA);
    await addTask(t, t.projectA, { assigneeId: t.internId });
    // Overdue by about 12 hours when the run happens tomorrow: amber, not yet red.
    await addTask(t, child, { dueAt: Date.now() + DAY / 2 });
    await addTask(t, child, { status: "done" });

    const now = tomorrow();
    expect(await snapshotMap(db(), team(t), now)).toBe(true);
    const rows = await rowsFor(t);
    const day = zonedDay(Date.now(), TZ);
    expect(snapshotDay(team(t), now)).toBe(day);
    expect(rows.map((row) => row.projectId).sort()).toEqual([t.projectA, t.projectB, child].sort());
    expect(rows.every((row) => row.day === day)).toBe(true);
    const a = rows.find((row) => row.projectId === t.projectA);
    const c = rows.find((row) => row.projectId === child);
    // Each project's own counts: the parent doesn't include its child's.
    expect(a).toMatchObject({ open: 1, overdue: 0, done: 0, health: "green" });
    expect(c).toMatchObject({ open: 1, overdue: 1, done: 1, health: "amber" });
    expect(c?.reason).toEqual({ kind: "overdue", count: 1 });
  });

  it("writes nothing twice when a run repeats, and the cron records it once a team day", async () => {
    const t = await makeTeam();
    const now = tomorrow();
    await snapshotMap(db(), team(t), now);
    expect(await snapshotMap(db(), team(t), now + 5 * 60_000)).toBe(true);
    expect(await rowsFor(t)).toHaveLength(2);

    await runCron(runtime(), now + 10 * 60_000);
    await runCron(runtime(), now + 15 * 60_000);
    expect(await rowsFor(t)).toHaveLength(2);
    expect((await teamJobs(db(), t.teamId)).map((job) => job.name)).toContain(
      `team:${t.teamId}:snapshot`,
    );

    // The next team day adds the next day's rows.
    await runCron(runtime(), now + DAY);
    const days = new Set((await rowsFor(t)).map((row) => row.day));
    expect(days).toEqual(new Set([zonedDay(now - DAY, TZ), zonedDay(now, TZ)]));
    expect(await rowsFor(t)).toHaveLength(4);
  });

  it("leaves out projects made after the day ended, and archived ones", async () => {
    const t = await makeTeam();
    await db().update(projects).set({ archivedAt: Date.now() }).where(eq(projects.id, t.projectB));
    const later = await t.addProject("Later");
    await db()
      .update(projects)
      .set({ createdAt: Date.now() + 2 * DAY })
      .where(eq(projects.id, later));
    await snapshotMap(db(), team(t), tomorrow());
    expect((await rowsFor(t)).map((row) => row.projectId)).toEqual([t.projectA]);
  });

  it("keeps 180 days and prunes older ones", async () => {
    const t = await makeTeam();
    const now = tomorrow();
    const today = zonedDay(now, TZ);
    const old = (day: string) => ({
      teamId: t.teamId,
      day,
      projectId: t.projectA,
      open: 0,
      overdue: 0,
      done: 0,
      health: "grey" as const,
      reason: { kind: "nothing_open" },
    });
    await db()
      .insert(mapSnapshots)
      .values([old(addDays(today, -181)), old(addDays(today, -180)), old(addDays(today, -179))]);
    await snapshotMap(db(), team(t), now);
    const days = (await rowsFor(t)).map((row) => row.day);
    expect(days).not.toContain(addDays(today, -181));
    expect(days).toContain(addDays(today, -180));
    expect(days).toContain(addDays(today, -179));
  });

  it("uses each team's own day", async () => {
    const t = await makeTeam();
    await db().update(teams).set({ timezone: "America/Los_Angeles" }).where(eq(teams.id, t.teamId));
    const now = tomorrow();
    await snapshotMap(db(), { id: t.teamId, timezone: "America/Los_Angeles" }, now);
    const [row] = await rowsFor(t);
    expect(row?.day).toBe(addDays(zonedDay(now, "America/Los_Angeles"), -1));
  });

  it("writes few enough rows a day for the seeded team to fit the free plan many times over", async () => {
    await env.DB.batch(buildSeed(Date.now()).map((statement) => env.DB.prepare(statement)));
    const [seeded] = await db().select().from(teams);
    if (!seeded) throw new Error("The seed has changed");
    // The seed already holds two weeks of history; this counts only the day the run adds.
    const storedRows = async () =>
      (await db().select().from(mapSnapshots).where(eq(mapSnapshots.teamId, seeded.id))).length;
    const before = await storedRows();
    const { database, totals } = meter(env.DB);
    await snapshotMap(getDb({ ...env, DB: database } as typeof env), seeded, tomorrow());
    const projectCount = (await db().select().from(projects).where(eq(projects.teamId, seeded.id)))
      .length;
    expect((await storedRows()) - before).toBe(projectCount);
    console.log(
      `SNAPSHOT-ROWS projects=${projectCount} written=${totals.written} read=${totals.rows}`,
    );
    // A row and its primary key entry for each project. docs/load-report.md has the numbers against the
    // 100,000 rows a day the free plan allows.
    expect(totals.written).toBeLessThanOrEqual(2 * projectCount);
  });
});

describe("GET /api/projects/history", () => {
  async function withSnapshot() {
    const t = await makeTeam();
    const child = await t.addProject("Child", t.projectA);
    await addTask(t, child, { dueAt: Date.now() - 3 * DAY });
    await addTask(t, t.projectB, { assigneeId: t.memberId });
    await snapshotMap(db(), team(t), tomorrow());
    return { t, child, day: zonedDay(Date.now(), TZ) };
  }

  it("rolls the day up today's tree for an owner", async () => {
    const { t, child, day } = await withSnapshot();
    const body = await history(t, t.adminId, day);
    expect(body).toMatchObject({ day, oldestDay: day, newestDay: day, taken: true });
    expect(node(body, t.projectA)).toMatchObject({ existed: true, open: 1, overdue: 1 });
    expect(node(body, t.projectA)?.health).toMatchObject({
      level: "red",
      from: { id: child, name: "Child" },
    });
    expect(node(body, t.projectB)).toMatchObject({ open: 1, overdue: 0 });
  });

  it("greys projects that weren't there that day", async () => {
    const { t, day } = await withSnapshot();
    const newer = await t.addProject("Newer");
    const body = await history(t, t.adminId, day);
    expect(node(body, newer)).toMatchObject({ existed: false, open: 0 });
    expect(node(body, newer)?.health.level).toBe("grey");
  });

  it("shows a member only the projects they see today, counting only those", async () => {
    const { t, child, day } = await withSnapshot();
    // The intern has Project A and so its child, not Project B.
    const body = await history(t, t.internId, day);
    expect(body.nodes.map((n) => n.id).sort()).toEqual([t.projectA, child].sort());
    expect(node(body, t.projectA)).toMatchObject({ open: 1, overdue: 1 });
    expect(JSON.stringify(body)).not.toContain(t.projectB);
  });

  it("says when no snapshot was taken that day", async () => {
    const { t, day } = await withSnapshot();
    const body = await history(t, t.adminId, addDays(day, -3));
    expect(body.taken).toBe(false);
    expect(body.nodes.every((n) => !n.existed && n.open === 0)).toBe(true);
  });

  it("never shows another team's day", async () => {
    const { t, day } = await withSnapshot();
    const other = await makeTeam("Other");
    const body = await history(other, other.adminId, day);
    expect(body).toMatchObject({ taken: false, oldestDay: null, newestDay: null });
    expect(JSON.stringify(body)).not.toContain(t.projectA);
  });

  it("is a 404 for guests and a 400 for a bad date", async () => {
    const { t, day } = await withSnapshot();
    const guest = await t.addMember("Guest", "guest");
    const asGuest = await as(guest, `/api/projects/history?day=${day}`);
    expect(asGuest.status).toBe(404);
    const bad = await as(t.adminId, "/api/projects/history?day=2026-13-40");
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject(errorBody("bad_request"));
  });

  it("drops a stored reason it can't read instead of failing", async () => {
    const { t, day } = await withSnapshot();
    await db()
      .update(mapSnapshots)
      .set({ reason: { kind: "made_up" } })
      .where(and(eq(mapSnapshots.teamId, t.teamId), eq(mapSnapshots.projectId, t.projectB)));
    const body = await history(t, t.adminId, day);
    expect(node(body, t.projectB)?.health.level).toBe("grey");
  });
});
