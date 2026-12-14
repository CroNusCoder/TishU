import {
  can,
  type Goal,
  type GoalResponse,
  type GoalsResponse,
  goalsQuerySchema,
  idSchema,
  isActiveGoalStatus,
  MAX_ACTIVE_GOALS,
  quarterOf,
  saveGoalRequestSchema,
} from "@tishu/shared";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import type { z } from "zod";
import { actorFor, requireCan } from "../auth/permissions";
import { type Db, getDb } from "../db/client";
import { auditLog, goalProjects, goals, members, projects } from "../db/schema";
import { activeGoalCount, goalProgress, roomFor } from "../lib/goals";
import { apiError, parseJson, parseQuery } from "../lib/http";
import { auditSource, type AppEnv, type AuthContext } from "../types";

// Step 3.03: goals. The whole team reads the quarter's goals; owners and admins set them. At most five are active.

export const goalRoutes = new Hono<AppEnv>();
goalRoutes.use("*", requireCan("see_goals"));

type Row = typeof goals.$inferSelect;
type Body = z.output<typeof saveGoalRequestSchema>;

async function findGoal(db: Db, teamId: string, rawId: string) {
  const id = idSchema.safeParse(rawId);
  if (!id.success) throw apiError(404, "not_found");
  const [row] = await db
    .select()
    .from(goals)
    .where(and(eq(goals.id, id.data), eq(goals.teamId, teamId), isNull(goals.archivedAt)));
  if (!row) throw apiError(404, "not_found");
  return row;
}

/** The goals as this reader sees them: linked branches they can't see are counted, never named. */
async function viewOf(db: Db, auth: AuthContext, rows: Row[]): Promise<Goal[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const ownerIds = [
    ...new Set(rows.flatMap((row) => (row.ownerMemberId ? [row.ownerMemberId] : []))),
  ];
  const [links, owners, progress, visibleIds] = await Promise.all([
    db
      .select({ goalId: goalProjects.goalId, id: projects.id, name: projects.name })
      .from(goalProjects)
      .innerJoin(projects, eq(projects.id, goalProjects.projectId))
      .where(
        and(
          eq(goalProjects.teamId, auth.team.id),
          inArray(goalProjects.goalId, ids),
          eq(projects.teamId, auth.team.id),
        ),
      )
      .orderBy(asc(projects.name)),
    ownerIds.length === 0
      ? []
      : db
          .select({ id: members.id, name: members.name })
          .from(members)
          .where(and(eq(members.teamId, auth.team.id), inArray(members.id, ownerIds))),
    goalProgress(db, auth.team.id, rows, auth.team.timezone),
    auth.allowedProjectIds(),
  ]);
  const visible = new Set(visibleIds);
  const ownerNames = new Map(owners.map((owner) => [owner.id, owner.name]));
  return rows.map((row) => {
    const linked = links.filter((link) => link.goalId === row.id);
    const shown = linked.filter((link) => visible.has(link.id));
    const counts = progress.get(row.id) ?? { percent: null, approved: 0, total: 0 };
    return {
      id: row.id,
      title: row.title,
      whyMd: row.whyMd,
      quarter: row.quarter,
      owner: row.ownerMemberId
        ? {
            id: row.ownerMemberId,
            name: ownerNames.get(row.ownerMemberId) ?? "Someone who has left",
          }
        : null,
      progressMode: row.progressMode,
      manualPercent: row.manualPercent,
      status: row.status,
      percent: counts.percent,
      approved: counts.approved,
      total: counts.total,
      projects: shown.map((link) => ({ id: link.id, name: link.name })),
      hiddenProjects: linked.length - shown.length,
      updatedAt: row.updatedAt,
    };
  });
}

async function oneGoal(db: Db, auth: AuthContext, id: string) {
  const row = await findGoal(db, auth.team.id, id);
  const [goal] = await viewOf(db, auth, [row]);
  if (!goal) throw apiError(404, "not_found");
  return goal;
}

/** The owner is a current member of this team, and every branch is a live one here. */
async function checkReferences(db: Db, auth: AuthContext, body: Body) {
  const teamId = auth.team.id;
  const [owner, found] = await Promise.all([
    body.ownerMemberId
      ? db
          .select({ id: members.id, role: members.role, status: members.status })
          .from(members)
          .where(and(eq(members.teamId, teamId), eq(members.id, body.ownerMemberId)))
      : Promise.resolve([]),
    body.projectIds.length === 0
      ? Promise.resolve([])
      : db
          .select({ id: projects.id })
          .from(projects)
          .where(
            and(
              eq(projects.teamId, teamId),
              inArray(projects.id, body.projectIds),
              isNull(projects.archivedAt),
            ),
          ),
  ]);
  if (body.ownerMemberId) {
    const person = owner[0];
    if (
      !person ||
      person.role === "guest" ||
      (person.status !== "active" && person.status !== "invited")
    ) {
      throw apiError(400, "bad_request");
    }
  }
  if (found.length !== body.projectIds.length) throw apiError(400, "bad_request");
}

const fieldsOf = (body: Body) => ({
  title: body.title,
  whyMd: body.whyMd,
  quarter: body.quarter,
  ownerMemberId: body.ownerMemberId,
  progressMode: body.progressMode,
  // Kept in tasks mode too, so switching back to manual shows the last figure.
  manualPercent: body.manualPercent,
  status: body.status,
});

const linksOf = (db: Db, teamId: string, goalId: string, projectIds: string[]) =>
  projectIds.map((projectId) => db.insert(goalProjects).values({ goalId, projectId, teamId }));

async function audit(db: Db, auth: AuthContext, action: string, goalId: string, now: number) {
  await db.insert(auditLog).values({
    id: ulid(now),
    teamId: auth.team.id,
    actorId: auth.member.id,
    source: auditSource(auth),
    action,
    targetKind: "goal",
    targetId: goalId,
    at: now,
  });
}

goalRoutes.get("/", async (c) => {
  const auth = c.get("auth");
  const query = parseQuery(c, goalsQuerySchema);
  const db = getDb(c.env);
  const currentQuarter = quarterOf(Date.now(), auth.team.timezone);
  const quarter = query.quarter ?? currentQuarter;
  const [rows, activeCount] = await Promise.all([
    db
      .select()
      .from(goals)
      .where(
        and(eq(goals.teamId, auth.team.id), eq(goals.quarter, quarter), isNull(goals.archivedAt)),
      )
      .orderBy(
        sql`CASE ${goals.status} WHEN 'at_risk' THEN 0 WHEN 'on_track' THEN 1 WHEN 'done' THEN 2 ELSE 3 END`,
        asc(goals.createdAt),
      )
      .limit(50),
    activeGoalCount(db, auth.team.id, quarter),
  ]);
  const body: GoalsResponse = {
    quarter,
    currentQuarter,
    goals: await viewOf(db, auth, rows),
    activeCount,
    limit: MAX_ACTIVE_GOALS,
    canManage: can(await actorFor(auth), "manage_goals"),
  };
  return c.json(body);
});

goalRoutes.get("/:id", async (c) => {
  const auth = c.get("auth");
  const db = getDb(c.env);
  const goal = await oneGoal(db, auth, c.req.param("id"));
  const body: GoalResponse = { goal, canManage: can(await actorFor(auth), "manage_goals") };
  return c.json(body);
});

goalRoutes.post("/", requireCan("manage_goals"), async (c) => {
  const auth = c.get("auth");
  const body = await parseJson(c, saveGoalRequestSchema);
  const db = getDb(c.env);
  await checkReferences(db, auth, body);
  const now = Date.now();
  const id = ulid(now);
  const fields = fieldsOf(body);
  // The count and the insert are one statement, so two people adding a sixth goal at once can't both succeed.
  const inserted = await db.all<{ id: string }>(sql`
    INSERT INTO goals (id, team_id, title, why_md, quarter, owner_member_id, progress_mode, manual_percent, status,
      created_by, created_at, updated_at)
    SELECT ${id}, ${auth.team.id}, ${fields.title}, ${fields.whyMd}, ${fields.quarter}, ${fields.ownerMemberId},
      ${fields.progressMode}, ${fields.manualPercent}, ${fields.status}, ${auth.member.id}, ${now}, ${now}
    WHERE ${isActiveGoalStatus(fields.status) ? roomFor(auth.team.id, fields.quarter, null) : sql`1`}
    RETURNING id`);
  if (inserted.length === 0) throw apiError(409, "goal_limit");
  const links = linksOf(db, auth.team.id, id, body.projectIds);
  const [first, ...rest] = links;
  if (first) await db.batch([first, ...rest]);
  await audit(db, auth, "goal.created", id, now);
  const goal = await oneGoal(db, auth, id);
  return c.json({ goal, canManage: true } satisfies GoalResponse, 201);
});

goalRoutes.put("/:id", requireCan("manage_goals"), async (c) => {
  const auth = c.get("auth");
  const db = getDb(c.env);
  const existing = await findGoal(db, auth.team.id, c.req.param("id"));
  const body = await parseJson(c, saveGoalRequestSchema);
  await checkReferences(db, auth, body);
  const now = Date.now();
  const fields = fieldsOf(body);
  const updated = await db.all<{ id: string }>(sql`
    UPDATE goals SET title = ${fields.title}, why_md = ${fields.whyMd}, quarter = ${fields.quarter},
      owner_member_id = ${fields.ownerMemberId}, progress_mode = ${fields.progressMode},
      manual_percent = ${fields.manualPercent}, status = ${fields.status}, updated_at = ${now}
    WHERE id = ${existing.id} AND team_id = ${auth.team.id} AND archived_at IS NULL
      AND ${isActiveGoalStatus(fields.status) ? roomFor(auth.team.id, fields.quarter, existing.id) : sql`1`}
    RETURNING id`);
  if (updated.length === 0) throw apiError(409, "goal_limit");
  await db.batch([
    db
      .delete(goalProjects)
      .where(and(eq(goalProjects.goalId, existing.id), eq(goalProjects.teamId, auth.team.id))),
    ...linksOf(db, auth.team.id, existing.id, body.projectIds),
  ]);
  await audit(db, auth, "goal.updated", existing.id, now);
  const goal = await oneGoal(db, auth, existing.id);
  return c.json({ goal, canManage: true } satisfies GoalResponse);
});

goalRoutes.post("/:id/archive", requireCan("manage_goals"), async (c) => {
  const auth = c.get("auth");
  const db = getDb(c.env);
  const existing = await findGoal(db, auth.team.id, c.req.param("id"));
  const now = Date.now();
  await db
    .update(goals)
    .set({ archivedAt: now, updatedAt: now })
    .where(
      and(eq(goals.id, existing.id), eq(goals.teamId, auth.team.id), isNull(goals.archivedAt)),
    );
  await audit(db, auth, "goal.archived", existing.id, now);
  return c.json({ ok: true });
});
