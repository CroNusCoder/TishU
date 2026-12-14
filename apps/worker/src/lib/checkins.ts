import { can, type Actor, type Checkin, isManager, type Role } from "@tishu/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { Db } from "../db/client";
import { checkins, members, projects } from "../db/schema";

/** Who is expected to post a check-in each day. Owners and admins may post too; guests are outsiders. */
export const EXPECTED_ROLES = ["lead", "member"] as const satisfies readonly Role[];

const resolver = alias(members, "resolver");

/** Check-ins with the names the screens show, for one team. Pass the rest of the filter in `where`. */
export function selectCheckins(db: Db, teamId: string, where: ReturnType<typeof and>) {
  return db
    .select({
      id: checkins.id,
      memberId: checkins.memberId,
      memberName: members.name,
      projectId: checkins.projectId,
      projectName: projects.name,
      day: checkins.day,
      done: checkins.done,
      blocked: checkins.blocked,
      next: checkins.next,
      isBlocked: checkins.isBlocked,
      resolvedByName: resolver.name,
      resolvedAt: checkins.resolvedAt,
      createdAt: checkins.createdAt,
      updatedAt: checkins.updatedAt,
    })
    .from(checkins)
    .innerJoin(members, eq(members.id, checkins.memberId))
    .innerJoin(projects, eq(projects.id, checkins.projectId))
    .leftJoin(resolver, eq(resolver.id, checkins.resolvedBy))
    .where(and(eq(checkins.teamId, teamId), where));
}

type CheckinRow = Awaited<ReturnType<typeof selectCheckins>>[number];

export const withCanResolve = (actor: Actor, row: CheckinRow): Checkin => ({
  ...row,
  canResolve: row.isBlocked && can(actor, "resolve_blocked", { projectId: row.projectId }),
});

/**
 * The people expected to post that `viewer` may see. Owners and admins see everyone; anyone else sees those who can see
 * one of the projects they can see: given that project or one above it, or a lead in charge of one above it. Same
 * rules as `loadPeopleWhoCanSee`, for a set of projects at once.
 */
export async function loadExpectedPeople(
  db: Db,
  teamId: string,
  viewer: { role: Role },
  visibleProjectIds: string[],
) {
  if (isManager(viewer.role)) {
    const rows = await db
      .select({ id: members.id, name: members.name })
      .from(members)
      .where(
        and(
          eq(members.teamId, teamId),
          eq(members.status, "active"),
          inArray(members.role, EXPECTED_ROLES),
        ),
      );
    return sortByName(rows);
  }
  if (visibleProjectIds.length === 0) return [];
  // CROSS JOIN fixes the order: walk the projects, then look up who was given each or is in charge of it, rather than
  // testing every member of the team against every project.
  const rows = await db.all<{ id: string; name: string }>(sql`
    WITH RECURSIVE above(id) AS (
      SELECT value FROM json_each(${JSON.stringify(visibleProjectIds)})
      UNION
      SELECT p.parent_id FROM above a CROSS JOIN projects p ON p.id = a.id
      WHERE p.team_id = ${teamId} AND p.parent_id IS NOT NULL
    )
    SELECT m.id, m.name FROM above a
    CROSS JOIN project_access pa ON pa.project_id = a.id
    CROSS JOIN members m ON m.id = pa.member_id
    WHERE pa.team_id = ${teamId} AND m.team_id = ${teamId} AND m.status = 'active'
      AND m.role IN ('lead', 'member')
    UNION
    SELECT m.id, m.name FROM above a
    CROSS JOIN projects p ON p.id = a.id
    CROSS JOIN members m ON m.id = p.owner_member_id
    WHERE p.team_id = ${teamId} AND m.team_id = ${teamId} AND m.status = 'active' AND m.role = 'lead'`);
  return sortByName(rows);
}

// Sorted here: D1 counts rows SQLite sorts as rows read, and Home asks for this on every change.
const sortByName = <T extends { id: string; name: string }>(rows: T[]) =>
  rows.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

/** The active leads in charge of a project or anything above it: the branch leads a blocked check-in goes to. */
export async function loadBranchLeads(db: Db, teamId: string, projectId: string) {
  const rows = await db.all<{ id: string }>(sql`
    WITH RECURSIVE above(id) AS (
      SELECT ${projectId}
      UNION
      SELECT p.parent_id FROM above a CROSS JOIN projects p ON p.id = a.id
      WHERE p.team_id = ${teamId} AND p.parent_id IS NOT NULL
    )
    SELECT DISTINCT m.id FROM above a
    CROSS JOIN projects p ON p.id = a.id
    CROSS JOIN members m ON m.id = p.owner_member_id
    WHERE p.team_id = ${teamId} AND m.team_id = ${teamId} AND m.role = 'lead' AND m.status = 'active'`);
  return rows.map((row) => row.id);
}
