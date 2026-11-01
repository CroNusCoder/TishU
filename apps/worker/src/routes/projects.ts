import {
  createProjectRequestSchema,
  idSchema,
  type ProjectNode,
  type ProjectStatus,
  type ProjectTreeResponse,
  updateProjectRequestSchema,
} from "@tishu/shared";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { loadPeopleWhoCanSee } from "../auth/access";
import { requireAdmin } from "../auth/require";
import { type Db, getDb } from "../db/client";
import { projects as projectsTable, teams } from "../db/schema";
import { apiError, parseJson } from "../lib/http";
import type { AppEnv, AuthContext } from "../types";

type TreeRow = {
  id: string;
  parent_id: string | null;
  name: string;
  status: ProjectStatus;
  sort: number;
  open: number;
  overdue: number;
  done: number;
};

/** One recursive query: which projects this member may see, and each one's task counts including everything under it. */
function loadTreeRows(db: Db, auth: AuthContext, now: number) {
  const teamId = auth.team.id;
  const allowed =
    auth.member.role === "admin"
      ? sql`SELECT id FROM projects WHERE team_id = ${teamId} AND archived_at IS NULL`
      : sql`SELECT project_id AS id FROM project_access
            WHERE member_id = ${auth.member.id} AND team_id = ${teamId}
            UNION
            SELECT p.id FROM allowed a CROSS JOIN projects p ON p.parent_id = a.id
            WHERE p.team_id = ${teamId}`;

  return db.all<TreeRow>(sql`
    WITH RECURSIVE
      allowed(id) AS (${allowed}),
      branch(top, id) AS (
        SELECT p.id, p.id FROM projects p JOIN allowed a ON a.id = p.id
        WHERE p.team_id = ${teamId} AND p.archived_at IS NULL
        UNION
        SELECT b.top, p.id FROM branch b CROSS JOIN projects p ON p.parent_id = b.id
        WHERE p.team_id = ${teamId} AND p.archived_at IS NULL
      ),
      counts(project_id, open, overdue, done) AS (
        SELECT
          project_id,
          COUNT(*) FILTER (WHERE status <> 'done'),
          COUNT(*) FILTER (WHERE status <> 'done' AND due_at < ${now}),
          COUNT(*) FILTER (WHERE status = 'done')
        FROM tasks
        WHERE team_id = ${teamId} AND archived_at IS NULL
        GROUP BY project_id
      )
    SELECT
      p.id, p.parent_id, p.name, p.status, p.sort,
      COALESCE(SUM(c.open), 0) AS open,
      COALESCE(SUM(c.overdue), 0) AS overdue,
      COALESCE(SUM(c.done), 0) AS done
    FROM branch b
    JOIN projects p ON p.id = b.top
    LEFT JOIN counts c ON c.project_id = b.id
    GROUP BY p.id
    ORDER BY p.sort, p.name`);
}

function buildTree(rows: TreeRow[]): ProjectNode[] {
  const nodes = new Map<string, ProjectNode>(
    rows.map((r) => [
      r.id,
      {
        id: r.id,
        parentId: r.parent_id,
        name: r.name,
        status: r.status,
        sort: r.sort,
        open: r.open,
        overdue: r.overdue,
        done: r.done,
        children: [],
      },
    ]),
  );
  const roots: ProjectNode[] = [];
  for (const node of nodes.values()) {
    // A project whose parent this member can't see is a root for them, and the hidden parent's id stays hidden.
    const parent = node.parentId === null ? undefined : nodes.get(node.parentId);
    if (parent) {
      parent.children.push(node);
    } else {
      node.parentId = null;
      roots.push(node);
    }
  }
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

export const projects = new Hono<AppEnv>();

projects.get("/tree", async (c) => {
  const rows = await loadTreeRows(getDb(c.env), c.var.auth, Date.now());
  return c.json<ProjectTreeResponse>({ roots: buildTree(rows) });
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

projects.post("/", requireAdmin, async (c) => {
  const { team } = c.var.auth;
  const body = await parseJson(c, createProjectRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();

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
      name: body.name,
      status: body.status,
      sort: body.sort ?? (last?.sort ?? -1) + 1,
      createdAt: now,
    }),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
  ]);
  return c.json({ id }, 201);
});

projects.patch("/:id", requireAdmin, async (c) => {
  const { team } = c.var.auth;
  const body = await parseJson(c, updateProjectRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const project = await findTeamProject(db, team.id, c.req.param("id"));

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
  ]);
  return c.json({ id: project.id });
});

projects.post("/:id/archive", requireAdmin, async (c) => {
  const { team } = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();
  const project = await findTeamProject(db, team.id, c.req.param("id"));
  const ids = await loadSubtreeIds(db, team.id, project.id);

  await db.batch([
    db
      .update(projectsTable)
      .set({ archivedAt: now })
      .where(and(inArray(projectsTable.id, ids), eq(projectsTable.teamId, team.id))),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
  ]);
  return c.json({ id: project.id });
});
