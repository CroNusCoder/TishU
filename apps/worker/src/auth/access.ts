import { and, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { projects } from "../db/schema";

/** Admins see every project. Others see what they were given, and anything underneath it. */
export async function loadAllowedProjectIds(
  db: Db,
  member: { id: string; role: string },
  teamId: string,
) {
  if (member.role === "admin") {
    const rows = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.teamId, teamId), isNull(projects.archivedAt)));
    return rows.map((r) => r.id);
  }

  const rows = await db.all<{ id: string }>(sql`
    WITH RECURSIVE allowed(id) AS (
      SELECT pa.project_id FROM project_access pa
      WHERE pa.member_id = ${member.id} AND pa.team_id = ${teamId}
      UNION
      SELECT p.id FROM projects p JOIN allowed a ON p.parent_id = a.id
      WHERE p.team_id = ${teamId}
    )
    SELECT a.id FROM allowed a
    JOIN projects p ON p.id = a.id
    WHERE p.team_id = ${teamId} AND p.archived_at IS NULL`);
  return rows.map((r) => r.id);
}
