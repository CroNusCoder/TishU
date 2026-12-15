import {
  addDays,
  can,
  createProjectRequestSchema,
  idSchema,
  type MapHistoryResponse,
  mapHistoryQuerySchema,
  type MapOverlaysResponse,
  type ProjectOwnerOptionsResponse,
  type ProjectTreeResponse,
  updateProjectRequestSchema,
  zonedDay,
} from "@tishu/shared";
import { and, asc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { loadPeopleWhoCanSee } from "../auth/access";
import { actorFor, ensure, requireCan } from "../auth/permissions";
import { type Db, getDb } from "../db/client";
import { auditLog, members, projects as projectsTable, teams, unavailableDays } from "../db/schema";
import { apiError, parseJson, parseQuery } from "../lib/http";
import { loadMapHistory } from "../lib/map-history";
import { loadMapOverlays } from "../lib/map-overlays";
import { limitsLifted, teamLimits } from "../lib/plans";
import { buildTree, loadTreeData } from "../lib/tree";
import type { AppEnv } from "../types";

async function findTeamProject(db: Db, teamId: string, rawId: string) {
  const id = idSchema.safeParse(rawId);
  if (!id.success) throw apiError(404, "not_found");
  const [project] = await db
    .select()
    .from(projectsTable)
    .where(
      and(
        eq(projectsTable.id, id.data),
        eq(projectsTable.teamId, teamId),
        isNull(projectsTable.archivedAt),
      ),
    );
  if (!project) throw apiError(404, "not_found");
  return project;
}

/** The project and everything under it. */
export async function loadSubtreeIds(db: Db, teamId: string, id: string) {
  const rows = await db.all<{ id: string }>(sql`
    WITH RECURSIVE subtree(id) AS (
      SELECT ${id}
      UNION
      SELECT p.id FROM subtree s CROSS JOIN projects p ON p.parent_id = s.id
      WHERE p.team_id = ${teamId} AND p.archived_at IS NULL
    )
    SELECT id FROM subtree`);
  return rows.map((r) => r.id);
}

/** The person put in charge must be someone invited to or active in this team. */
async function checkOwner(db: Db, teamId: string, memberId: string | null | undefined) {
  if (!memberId) return;
  const [row] = await db
    .select({ id: members.id })
    .from(members)
    .where(
      and(
        eq(members.id, memberId),
        eq(members.teamId, teamId),
        inArray(members.status, ["invited", "active"]),
      ),
    );
  if (!row) throw apiError(400, "bad_request");
}

const audit = (
  db: Db,
  ids: { teamId: string; actorId: string; targetId: string },
  action: "project.created" | "project.updated" | "project.archived",
  at: number,
  detail?: Record<string, unknown>,
) =>
  db.insert(auditLog).values({
    id: ulid(at),
    teamId: ids.teamId,
    actorId: ids.actorId,
    action,
    targetKind: "project",
    targetId: ids.targetId,
    detail,
    at,
  });

export const projects = new Hono<AppEnv>();

projects.get("/tree", async (c) => {
  const db = getDb(c.env);
  const { team, allowedProjectIds } = c.var.auth;
  const [data, allowedIds, actor] = await Promise.all([
    loadTreeData(db, team.id, team.timezone, Date.now()),
    allowedProjectIds(),
    actorFor(c.var.auth),
  ]);
  return c.json<ProjectTreeResponse>({ roots: buildTree(data, new Set(allowedIds), actor) });
});

/** Step 3.06: the map's overlays (guides, ending soon, workload, goals), limited to the projects this member sees. */
projects.get("/overlays", requireCan("see_map_overlays"), async (c) => {
  const { team, allowedProjectIds } = c.var.auth;
  const overlays = await loadMapOverlays(getDb(c.env), team, await allowedProjectIds(), Date.now());
  return c.json<MapOverlaysResponse>(overlays);
});

/** Step 3.07: one past day of the map, on today's tree and limited to what this member sees today. */
projects.get("/history", requireCan("see_map_history"), async (c) => {
  const { team, allowedProjectIds } = c.var.auth;
  const { day } = parseQuery(c, mapHistoryQuerySchema);
  const [allowedIds, actor] = await Promise.all([allowedProjectIds(), actorFor(c.var.auth)]);
  // Step 5.04: how far back the plan lets the map go. Older days are still stored; they come back with a bigger plan.
  const earliest = addDays(
    zonedDay(Date.now(), team.timezone),
    -teamLimits(team, Date.now()).mapHistoryDays,
  );
  const lifted = limitsLifted(c.env);
  if (day < earliest && !lifted) throw apiError(409, "plan_limit_history");
  const history = await loadMapHistory(getDb(c.env), team.id, day, new Set(allowedIds), actor);
  const oldestDay =
    !lifted && history.oldestDay !== null && history.oldestDay < earliest
      ? earliest
      : history.oldestDay;
  return c.json<MapHistoryResponse>({ ...history, oldestDay });
});

/** Who can be put in charge, for anyone who can manage at least one project. Everyone else gets a 404. */
projects.get("/owners", async (c) => {
  const { team } = c.var.auth;
  const actor = await actorFor(c.var.auth);
  const managesSome =
    can(actor, "manage_projects", { projectId: null }) || actor.ownBranchIds.length > 0;
  if (!managesSome) throw apiError(404, "not_found");
  const people = await getDb(c.env)
    .select({ id: members.id, name: members.name, role: members.role })
    .from(members)
    .where(and(eq(members.teamId, team.id), inArray(members.status, ["invited", "active"])))
    .orderBy(asc(members.name));
  return c.json<ProjectOwnerOptionsResponse>({ people });
});

projects.get("/:id", async (c) => {
  const { team, allowedProjectIds } = c.var.auth;
  const id = idSchema.safeParse(c.req.param("id"));
  if (!id.success || !(await allowedProjectIds()).includes(id.data)) {
    throw apiError(404, "not_found");
  }
  const project = await findTeamProject(getDb(c.env), team.id, id.data);
  return c.json({
    id: project.id,
    parentId: project.parentId,
    name: project.name,
    status: project.status,
  });
});

projects.get("/:id/people", async (c) => {
  const { team, allowedProjectIds } = c.var.auth;
  const id = idSchema.safeParse(c.req.param("id"));
  if (!id.success || !(await allowedProjectIds()).includes(id.data)) {
    throw apiError(404, "not_found");
  }
  const db = getDb(c.env);
  const people = await loadPeopleWhoCanSee(db, team.id, id.data);
  // Their away days from today on (step 2.08), for "away until" in the picker and the warning on a deadline.
  const actor = await actorFor(c.var.auth);
  const today = zonedDay(Date.now(), team.timezone);
  // The whole team's upcoming away days: a handful of rows, and no limit on how many ids a query may bind.
  const spans =
    people.length > 0 && can(actor, "see_availability")
      ? await db
          .select({
            memberId: unavailableDays.memberId,
            fromDay: unavailableDays.fromDay,
            toDay: unavailableDays.toDay,
          })
          .from(unavailableDays)
          .where(and(eq(unavailableDays.teamId, team.id), gte(unavailableDays.toDay, today)))
          .orderBy(asc(unavailableDays.fromDay))
      : [];
  return c.json({
    people: people.map((person) => ({
      ...person,
      away: spans
        .filter((span) => span.memberId === person.id)
        .map(({ fromDay, toDay }) => ({ fromDay, toDay })),
    })),
  });
});

// Creating, editing and archiving follow `can("manage_projects")`: owners and admins anywhere, a lead inside their own
// branches. Anyone else gets a 404, as if the route weren't there.

projects.post("/", async (c) => {
  const { team } = c.var.auth;
  const body = await parseJson(c, createProjectRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  await ensure(c.var.auth, "manage_projects", { projectId: body.parentId ?? null }, 404);
  await checkOwner(db, team.id, body.ownerMemberId);

  if (body.parentId) {
    await findTeamProject(db, team.id, body.parentId).catch(() => {
      throw apiError(400, "bad_request");
    });
  }

  const [last] = await db
    .select({ sort: sql<number>`COALESCE(MAX(${projectsTable.sort}), -1)` })
    .from(projectsTable)
    .where(eq(projectsTable.teamId, team.id));

  const id = ulid(now);
  await db.batch([
    db.insert(projectsTable).values({
      id,
      teamId: team.id,
      parentId: body.parentId ?? null,
      ownerMemberId: body.ownerMemberId ?? null,
      name: body.name,
      status: body.status,
      sort: body.sort ?? (last?.sort ?? -1) + 1,
      createdAt: now,
    }),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
    audit(
      db,
      { teamId: team.id, actorId: c.var.auth.member.id, targetId: id },
      "project.created",
      now,
    ),
  ]);
  return c.json({ id }, 201);
});

projects.patch("/:id", async (c) => {
  const { team } = c.var.auth;
  const body = await parseJson(c, updateProjectRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  await ensure(c.var.auth, "manage_projects", { projectId: c.req.param("id") }, 404);
  const project = await findTeamProject(db, team.id, c.req.param("id"));
  // Moving it needs the same right where it lands.
  if (body.parentId !== undefined) {
    await ensure(c.var.auth, "manage_projects", { projectId: body.parentId }, 404);
  }
  await checkOwner(db, team.id, body.ownerMemberId);

  if (body.parentId) {
    await findTeamProject(db, team.id, body.parentId).catch(() => {
      throw apiError(400, "bad_request");
    });
    // Moving a project under itself would cut the branch off from the tree.
    if ((await loadSubtreeIds(db, team.id, project.id)).includes(body.parentId)) {
      throw apiError(400, "bad_move");
    }
  }

  await db.batch([
    db
      .update(projectsTable)
      .set(body)
      .where(and(eq(projectsTable.id, project.id), eq(projectsTable.teamId, team.id))),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
    audit(
      db,
      { teamId: team.id, actorId: c.var.auth.member.id, targetId: project.id },
      "project.updated",
      now,
      { fields: Object.keys(body).sort() },
    ),
  ]);
  return c.json({ id: project.id });
});

projects.post("/:id/archive", async (c) => {
  const { team } = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();
  await ensure(c.var.auth, "manage_projects", { projectId: c.req.param("id") }, 404);
  const project = await findTeamProject(db, team.id, c.req.param("id"));
  const ids = await loadSubtreeIds(db, team.id, project.id);

  await db.batch([
    db
      .update(projectsTable)
      .set({ archivedAt: now })
      .where(and(inArray(projectsTable.id, ids), eq(projectsTable.teamId, team.id))),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
    audit(
      db,
      { teamId: team.id, actorId: c.var.auth.member.id, targetId: project.id },
      "project.archived",
      now,
      { projects: ids.length },
    ),
  ]);
  return c.json({ id: project.id });
});
