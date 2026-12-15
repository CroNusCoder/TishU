import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import app from "../src/index";
import { members, projects, tasks, teams } from "../src/db/schema";
import { snapshotDay, snapshotMap } from "../src/lib/map-history";
import { buildSeed, SEED_OWNER_EMAIL } from "../src/db/seed";
import { db, signIn } from "./helpers";
import { meter } from "./meter";

// Step 2.14: D1 rows read by one request to each screen's endpoint, on the seeded sample team, as the owner (who sees
// the most) and as an intern. The free plan counts rows read, so anything over 50 is either fixed or listed in
// OVER_50 with the reason it's fine and a ceiling it must stay under. docs/load-report.md has the table.

const LIMIT = 50;

/**
 * Endpoints allowed over 50 rows, with a ceiling on the seeded team (about 1.5 times today's reading). Each reads a
 * whole-team list or total in one pass, so it grows in step with the team, not faster. The reasons are in
 * docs/load-report.md; the "grows in step" part for tags is checked below.
 */
const OVER_50: Record<string, number> = {
  "owner /api/projects/tree": 105,
  "intern /api/projects/tree": 100,
  "owner /api/projects/overlays": 90,
  "intern /api/projects/overlays": 85,
  "owner /api/tasks?scope=everyone": 120,
  "owner /api/tasks/:id": 130,
  "intern /api/tasks/:id": 125,
  "owner /api/search?q=problem": 105,
  "owner /api/prompts": 85,
  "owner /api/members": 90,
  "owner /api/members/:id/handover": 110,
  "owner /api/skills": 135,
  "owner /api/skills/map": 135,
  "owner /api/skills/people/:id": 100,
  "owner /api/handover/:id": 80,
  "owner /api/certificates/facts?memberId=:id": 110,
  "owner /api/risk": 155,
  "owner /api/updates/facts?month=<month>": 190,
};

async function seededTeam() {
  await env.DB.batch(buildSeed(Date.now()).map((statement) => env.DB.prepare(statement)));
  const everyone = await db().select().from(members);
  const owner = everyone.find((member) => member.email === SEED_OWNER_EMAIL);
  const asha = everyone.find((member) => member.name === "Asha Rao");
  if (!owner || !asha) throw new Error("The seed has changed");
  await db()
    .update(members)
    .set({ status: "active" })
    .where(and(eq(members.id, owner.id), eq(members.teamId, owner.teamId)));
  const task = (await db().select().from(tasks).where(eq(tasks.assigneeId, asha.id)))[0];
  const project = (await db().select().from(projects).where(eq(projects.name, "Coding Lab")))[0];
  if (!task || !project) throw new Error("The seed has changed");
  // Step 3.07: a day of the map's history to read back. A run "tomorrow" records today.
  const [team] = await db().select().from(teams).where(eq(teams.id, owner.teamId));
  if (!team) throw new Error("The seed has changed");
  const later = Date.now() + 86_400_000;
  await snapshotMap(db(), team, later);
  const historyDay = snapshotDay(team, later);
  return { owner: owner.id, intern: asha.id, taskId: task.id, projectId: project.id, historyDay };
}

async function rowsFor(memberId: string, path: string) {
  const session = await signIn(memberId);
  const { database, totals } = meter(env.DB);
  const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined };
  const res = await app.fetch(
    new Request(`https://tishu.test${path}`, {
      headers: { authorization: `Bearer ${session.token}` },
    }),
    { ...env, DB: database } as typeof env,
    ctx as unknown as ExecutionContext,
  );
  return { status: res.status, rows: totals.rows, statements: totals.statements };
}

describe("D1 rows read per request, seeded team", () => {
  it("every screen's endpoint reads 50 rows or fewer, or is listed with its reason", async () => {
    const ids = await seededTeam();
    const today = new Date().toISOString().slice(0, 10);
    const everyone: string[] = [
      "/api/me",
      "/api/changes?since=1",
      "/api/home",
      "/api/risk",
      "/api/notifications",
      "/api/notifications/unread",
      "/api/team",
      "/api/devices",
      "/api/projects/tree",
      "/api/projects/overlays",
      `/api/projects/history?day=${ids.historyDay}`,
      "/api/shipped",
      `/api/projects/${ids.projectId}`,
      `/api/projects/${ids.projectId}/people`,
      "/api/tasks?scope=mine",
      "/api/tasks?scope=everyone",
      `/api/tasks/${ids.taskId}`,
      "/api/search?q=problem",
      "/api/prompts",
      "/api/guides",
      "/api/templates",
      "/api/checkins/today",
      "/api/handover/wrap-up",
    ];
    const ownerOnly: string[] = [
      "/api/team/health",
      "/api/members",
      "/api/members/options",
      `/api/members/${ids.intern}/handover`,
      "/api/projects/owners",
      `/api/availability?from=${today}&to=${today}`,
      "/api/skills",
      "/api/skills/map",
      `/api/skills/people/${ids.intern}`,
      `/api/handover/${ids.intern}`,
      "/api/certificates",
      "/api/certificates/settings",
      `/api/certificates/facts?memberId=${ids.intern}`,
      "/api/updates",
      `/api/updates/facts?month=${today.slice(0, 7)}`,
    ];
    const rows: string[] = [];
    const over: string[] = [];
    for (const [who, memberId, paths] of [
      ["owner", ids.owner, [...everyone, ...ownerOnly]],
      ["intern", ids.intern, everyone],
    ] as const) {
      for (const path of paths) {
        const result = await rowsFor(memberId, path);
        expect(result.status, `${who} ${path}`).toBe(200);
        const key = path
          .replace(ids.projectId, ":id")
          .replace(ids.taskId, ":id")
          .replace(ids.intern, ":id")
          .replace(/=\d{4}-\d\d-\d\d/g, "=<day>")
          .replace(/=\d{4}-\d\d(?!-)/g, "=<month>");
        rows.push(`| ${who} | \`${key}\` | ${result.rows} | ${result.statements} |`);
        const ceiling = OVER_50[`${who} ${key}`];
        if (result.rows > (ceiling ?? LIMIT)) over.push(`${who} ${key}: ${result.rows}`);
      }
    }
    console.log(`ROWS-TABLE\n${rows.join("\n")}`);
    expect(over).toEqual([]);
  });
});

describe("tags grow the skills screens in step, not faster", () => {
  it("120 more tags add at most 4 rows each to the skills list, and nothing to another task's page", async () => {
    const ids = await seededTeam();
    const before = await rowsFor(ids.owner, "/api/skills");
    const taskBefore = await rowsFor(ids.owner, `/api/tasks/${ids.taskId}`);
    const team = (await db().select().from(members).where(eq(members.id, ids.owner)))[0];
    const skillRows = await env.DB.prepare("SELECT id FROM skills WHERE team_id = ?")
      .bind(team?.teamId)
      .all<{ id: string }>();
    const statements: D1PreparedStatement[] = [];
    for (let i = 0; i < 40; i++) {
      const taskId = `01JLOADTEST${String(i).padStart(15, "0")}`;
      statements.push(
        env.DB.prepare(
          "INSERT INTO tasks (id, team_id, project_id, title, created_by, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'todo', ?, ?)",
        ).bind(taskId, team?.teamId, ids.projectId, `Load ${i}`, ids.owner, Date.now(), Date.now()),
      );
      for (const skill of skillRows.results.slice(0, 3)) {
        statements.push(
          env.DB.prepare(
            "INSERT INTO task_skills (team_id, task_id, skill_id) VALUES (?, ?, ?)",
          ).bind(team?.teamId, taskId, skill.id),
        );
      }
    }
    await env.DB.batch(statements);
    const after = await rowsFor(ids.owner, "/api/skills");
    const taskAfter = await rowsFor(ids.owner, `/api/tasks/${ids.taskId}`);
    expect(after.status).toBe(200);
    // Before the two-column indexes, every skill rescanned every tag in the team: at least 7 rows per tag here.
    expect(after.rows - before.rows).toBeLessThanOrEqual(120 * 4);
    // A task's own tags are found through its key, so other tasks' tags cost it nothing.
    expect(taskAfter.rows - taskBefore.rows).toBeLessThanOrEqual(5);
  });
});
