import { isManager, type Role } from "@tishu/shared";
import { and, eq, isNull, sql, type SQLWrapper } from "drizzle-orm";
import type { Db } from "../db/client";
import { projects } from "../db/schema";

/** Owners and admins see every project. Others see what they were given, and anything underneath it. */
export async function loadAllowedProjectIds(
  db: Db,
  member: { id: string; role: Role },
  teamId: string,
) {
  if (isManager(member.role)) {
    const rows = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.teamId, teamId), isNull(projects.archivedAt)));
    return rows.map((r) => r.id);
  }

  // CROSS JOIN fixes the order: walk these rows and look each one up by parent. Otherwise SQLite scans the whole team's
  // projects for every row, which read 131 rows instead of 6 in test/rows-read.test.ts.
  // A lead also sees their own branches: the projects they're in charge of, and everything under them.
  const owned =
    member.role === "lead"
      ? sql`UNION SELECT p.id FROM projects p WHERE p.owner_member_id = ${member.id} AND p.team_id = ${teamId}`
      : sql``;
  const rows = await db.all<{ id: string }>(sql`
    WITH RECURSIVE allowed(id) AS (
      SELECT pa.project_id FROM project_access pa
      WHERE pa.member_id = ${member.id} AND pa.team_id = ${teamId}
      ${owned}
      UNION
      SELECT p.id FROM allowed a CROSS JOIN projects p ON p.parent_id = a.id
      WHERE p.team_id = ${teamId}
    )
    SELECT a.id FROM allowed a
    CROSS JOIN projects p ON p.id = a.id
    WHERE p.team_id = ${teamId} AND p.archived_at IS NULL`);
  return rows.map((r) => r.id);
}

/**
 * A lead's own branches (step 1.07): the live projects where they are `owner_member_id`, and everything under them.
 * Only leads have rules that depend on this; owners and admins can do everything and members nothing extra, so for
 * them it is empty and costs no query.
 */
export async function loadOwnBranchIds(db: Db, member: { id: string; role: Role }, teamId: string) {
  if (member.role !== "lead") return [];
  const rows = await db.all<{ id: string }>(sql`
    WITH RECURSIVE branch(id) AS (
      SELECT p.id FROM projects p
      WHERE p.owner_member_id = ${member.id} AND p.team_id = ${teamId}
      UNION
      SELECT p.id FROM branch b CROSS JOIN projects p ON p.parent_id = b.id
      WHERE p.team_id = ${teamId}
    )
    SELECT b.id FROM branch b
    CROSS JOIN projects p ON p.id = b.id
    WHERE p.team_id = ${teamId} AND p.archived_at IS NULL`);
  return rows.map((r) => r.id);
}

/**
 * `column IN (...)` with a single bound value. D1 allows 100 bound parameters per statement, and a team's project list
 * shouldn't be able to reach that.
 */
export const inIds = (column: SQLWrapper, ids: string[]) =>
  sql`${column} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`;

/**
 * Everyone invited or active who can see a project: owners and admins, anyone given it or anything above it, and a lead
 * in charge of it or anything above it. Keep in step with loadAllowedProjectIds.
 */
export function loadPeopleWhoCanSee(db: Db, teamId: string, projectId: string) {
  return db.all<{ id: string; name: string }>(sql`
    WITH RECURSIVE above(id) AS (
      SELECT ${projectId}
      UNION
      SELECT p.parent_id FROM above a CROSS JOIN projects p ON p.id = a.id
      WHERE p.team_id = ${teamId} AND p.parent_id IS NOT NULL
    )
    SELECT m.id, m.name FROM members m
    WHERE m.team_id = ${teamId} AND m.status IN ('invited', 'active') AND (
      m.role IN ('owner', 'admin') OR EXISTS (
        SELECT 1 FROM project_access pa JOIN above a ON pa.project_id = a.id
        WHERE pa.member_id = m.id AND pa.team_id = ${teamId}
      ) OR (m.role = 'lead' AND EXISTS (
        SELECT 1 FROM above a CROSS JOIN projects p ON p.id = a.id
        WHERE p.owner_member_id = m.id AND p.team_id = ${teamId}
      ))
    )
    ORDER BY m.name, m.id`);
}
