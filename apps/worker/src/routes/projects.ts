import {
  type Actor,
  can,
  createProjectRequestSchema,
  idSchema,
  type ProjectOwnerOptionsResponse,
  type ProjectNode,
  type ProjectPerson,
  type ProjectStatus,
  type ProjectTreeResponse,
  updateProjectRequestSchema,
} from "@tishu/shared";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { loadPeopleWhoCanSee } from "../auth/access";
import { actorFor, ensure } from "../auth/permissions";
import { type Db, getDb } from "../db/client";
import { auditLog, members, projects as projectsTable, teams } from "../db/schema";
import { apiError, parseJson } from "../lib/http";
import type { AppEnv } from "../types";

type ProjectRow = {
  id: string;
  parent_id: string | null;
  owner_member_id: string | null;
  name: string;
  status: ProjectStatus;
  sort: number;
};

type TaskCountRow = {
  project_id: string;
  assignee_id: string | null;
  open: number;
  overdue: number;
  done: number;
};

/**
 * Every project in the team, the task counts for each project and person, and everyone's names. The tree is the one thing not
 * limited to the member's allowed projects (tech-plan §10): everyone but guests sees names, status, counts and people, and
 * nothing from inside a task. Rolling up in the Worker reads far fewer rows than a recursive query that walks every branch
 * from every project (docs/plans/1.09.md).
 */
function loadTreeData(db: Db, teamId: string, now: number) {
  return Promise.all([
    db.all<ProjectRow>(sql`
      SELECT id, parent_id, owner_member_id, name, status, sort FROM projects
      WHERE team_id = ${teamId} AND archived_at IS NULL
      ORDER BY sort, name`),
    db.all<TaskCountRow>(sql`
      SELECT
        project_id,
        assignee_id,
        COUNT(*) FILTER (WHERE status <> 'done') AS open,
        COUNT(*) FILTER (WHERE status <> 'done' AND due_at < ${now}) AS overdue,
        COUNT(*) FILTER (WHERE status = 'done') AS done
      FROM tasks
      WHERE team_id = ${teamId} AND archived_at IS NULL
      GROUP BY project_id, assignee_id`),
    db.all<{ id: string; name: string }>(sql`
      SELECT id, name FROM members WHERE team_id = ${teamId}`),
  ]);
}

/** Fills in a project's counts and people, including everything under it. */
function rollUp(
  node: ProjectNode,
  counts: Map<string, TaskCountRow[]>,
  names: Map<string, string>,
) {
  const people = new Map<string, ProjectPerson>();
  const add = (person: ProjectPerson) => {
    const open = (people.get(person.id)?.open ?? 0) + person.open;
    people.set(person.id, { ...person, open });
  };
  for (const row of counts.get(node.id) ?? []) {
    node.open += row.open;
    node.overdue += row.overdue;
    node.done += row.done;
    const name = row.assignee_id && names.get(row.assignee_id);
    if (row.assignee_id && name) add({ id: row.assignee_id, name, open: row.open });
  }
  for (const child of node.children) {
    rollUp(child, counts, names);
    node.open += child.open;
    node.overdue += child.overdue;
    node.done += child.done;
    child.people.forEach(add);
  }
  node.people = [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function buildTree(
  allRows: ProjectRow[],
  countRows: TaskCountRow[],
  memberRows: { id: string; name: string }[],
  allowedIds: Set<string>,
  actor: Actor,
): ProjectNode[] {
  // A guest sees only the projects they were given and what's under them; those become their roots.
  const rows = actor.role === "guest" ? allRows.filter((r) => allowedIds.has(r.id)) : allRows;
  const nodes = new Map<string, ProjectNode>(
    rows.map((r) => [
      r.id,
      {
        id: r.id,
        parentId: r.parent_id,
        name: r.name,
        status: r.status,
        sort: r.sort,
        open: 0,
        overdue: 0,
        done: 0,
        people: [],
        ownerMemberId: r.owner_member_id,
        canContribute: allowedIds.has(r.id),
        canManage: can(actor, "manage_projects", { projectId: r.id }),
        children: [],
      },
    ]),
  );
  const roots: ProjectNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.parentId === null ? undefined : nodes.get(node.parentId);
    if (parent) {
      parent.children.push(node);
    } else {
      node.parentId = null;
      roots.push(node);
    }
  }

  const counts = new Map<string, TaskCountRow[]>();
  for (const row of countRows) {
    counts.set(row.project_id, [...(counts.get(row.project_id) ?? []), row]);
  }
  const names = new Map(memberRows.map((member) => [member.id, member.name]));
  for (const root of roots) rollUp(root, counts, names);
  return roots;
}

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
  const [[rows, countRows, memberRows], allowedIds, actor] = await Promise.all([
    loadTreeData(db, team.id, Date.now()),
    allowedProjectIds(),
    actorFor(c.var.auth),
  ]);
  return c.json<ProjectTreeResponse>({
    roots: buildTree(rows, countRows, memberRows, new Set(allowedIds), actor),
  });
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
  return c.json({ people: await loadPeopleWhoCanSee(getDb(c.env), team.id, id.data) });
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
