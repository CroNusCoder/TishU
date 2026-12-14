import type { ResolvedGuide } from "@tishu/shared";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { allowed } from "../auth/permissions";
import { apiError } from "./http";
import type { Db } from "../db/client";
import { guides, taskGuides } from "../db/schema";
import type { AuthContext } from "../types";

// Who may read and write guides (step 1.12, fixed decision 7).
//
// - A project's guide can be read by anyone who can see that project; a team guide (no project) by everyone on the
//   team except guests, who only see what they're given.
// - Writing needs `can(write_guides)` for the guide's project, and being able to read it. For a team guide that means
//   owners, admins, and members when the team allows it; a lead's rights are their own branches.
// - Picking a guide for a task shares it there: everyone who can see the task sees it in the task's guide block,
//   even if they can't open the guide's project. Picking needs the right to edit the task's details and to read
//   each guide picked: it shares what they can already read, and changes no guide.

export type GuideScope = { projectId: string | null };

export async function canReadGuide(auth: AuthContext, guide: GuideScope) {
  if (guide.projectId === null) return allowed(auth, "see_team_library");
  return (await auth.allowedProjectIds()).includes(guide.projectId);
}

export async function canWriteGuide(auth: AuthContext, guide: GuideScope) {
  if (!(await canReadGuide(auth, guide))) return false;
  return allowed(
    auth,
    "write_guides",
    guide.projectId === null ? {} : { projectId: guide.projectId },
  );
}

/** Filters guides down to the ones this member can read, keeping their order. */
export async function readableOnly<T extends GuideScope>(auth: AuthContext, rows: T[]) {
  const projectIds = new Set(await auth.allowedProjectIds());
  const seesLibrary = await allowed(auth, "see_team_library");
  return rows.filter((row) =>
    row.projectId === null ? seesLibrary : projectIds.has(row.projectId),
  );
}

const guideColumns = {
  id: guides.id,
  title: guides.title,
  body: guides.bodyMd,
  version: guides.version,
  projectId: guides.projectId,
};

const toResolved = (
  guide: { id: string; title: string; body: string; version: number },
  source: ResolvedGuide["source"],
  fromProjectName: string | null,
): ResolvedGuide => ({
  id: guide.id,
  title: guide.title,
  body: guide.body,
  version: guide.version,
  source,
  fromProjectName,
});

/**
 * The guides to show on a task, in this order, stopping at the first that gives any:
 * 1. the guides picked for the task;
 * 2. the task's project's guides;
 * 3. the guides of the nearest project above it that has one.
 * Otherwise none. Steps 2 and 3 only count guides this member can read: projects above one they were given are
 * not theirs to see, so a guide there isn't shown unless someone picked it for the task.
 */
export async function resolveTaskGuides(
  db: Db,
  auth: AuthContext,
  task: { id: string; projectId: string },
): Promise<ResolvedGuide[]> {
  const teamId = auth.team.id;
  const linked = await db
    .select(guideColumns)
    .from(taskGuides)
    .innerJoin(guides, eq(guides.id, taskGuides.guideId))
    .where(
      and(
        eq(taskGuides.taskId, task.id),
        eq(taskGuides.teamId, teamId),
        eq(guides.teamId, teamId),
        isNull(guides.archivedAt),
      ),
    )
    .orderBy(asc(guides.title), asc(guides.id));
  if (linked.length > 0) {
    return linked.map((guide) => toResolved(guide, "linked", null));
  }

  // The task's project and every project above it, nearest first, with the nearest one's guides.
  const levels = await db.all<{ id: string; name: string; depth: number }>(sql`
    WITH RECURSIVE above(id, depth) AS (
      SELECT ${task.projectId}, 0
      UNION ALL
      SELECT p.parent_id, a.depth + 1 FROM above a CROSS JOIN projects p ON p.id = a.id
      WHERE p.team_id = ${teamId} AND p.parent_id IS NOT NULL AND a.depth < 32
    )
    SELECT p.id, p.name, a.depth FROM above a CROSS JOIN projects p ON p.id = a.id
    WHERE p.team_id = ${teamId}
    ORDER BY a.depth`);
  const visible = new Set(await auth.allowedProjectIds());
  // Seeing a project means seeing everything under it, so once one level is out of sight, so is the rest.
  const readable: typeof levels = [];
  for (const level of levels) {
    if (!visible.has(level.id)) break;
    readable.push(level);
  }
  if (readable.length === 0) return [];

  const candidates = await db
    .select(guideColumns)
    .from(guides)
    .where(
      and(
        eq(guides.teamId, teamId),
        isNull(guides.archivedAt),
        inArray(
          guides.projectId,
          readable.map((level) => level.id),
        ),
      ),
    )
    .orderBy(asc(guides.title), asc(guides.id));
  for (const level of readable) {
    const here = candidates.filter((guide) => guide.projectId === level.id);
    if (here.length > 0) {
      return here.map((guide) =>
        level.depth === 0
          ? toResolved(guide, "project", null)
          : toResolved(guide, "inherited", level.name),
      );
    }
  }
  return [];
}

/**
 * Checks guides picked for a task: each must be on the team, not archived, and readable by this member. Anything else
 * is a 400, the same for a guide that doesn't exist and one they can't read. Guides in `alreadyPicked` may stay even
 * if this member can't read them, so editing someone else's picks doesn't drop the ones they shared. Returns the ids
 * without repeats.
 */
export async function checkPickedGuides(
  db: Db,
  auth: AuthContext,
  guideIds: readonly string[],
  alreadyPicked: readonly string[] = [],
) {
  const unique = [...new Set(guideIds)];
  if (unique.length === 0) return unique;
  const rows = await db
    .select({ id: guides.id, projectId: guides.projectId })
    .from(guides)
    .where(
      and(eq(guides.teamId, auth.team.id), isNull(guides.archivedAt), inArray(guides.id, unique)),
    );
  const kept = new Set(alreadyPicked);
  const toCheck = rows.filter((row) => !kept.has(row.id));
  if (
    rows.length !== unique.length ||
    (await readableOnly(auth, toCheck)).length !== toCheck.length
  ) {
    throw apiError(400, "bad_request");
  }
  return unique;
}

/** The statements that replace a task's picked guides. Go in one batch with the change they belong to. */
export function replacePickedGuides(db: Db, teamId: string, taskId: string, guideIds: string[]) {
  return [
    db.delete(taskGuides).where(and(eq(taskGuides.taskId, taskId), eq(taskGuides.teamId, teamId))),
    ...guideIds.map((guideId) => db.insert(taskGuides).values({ teamId, taskId, guideId })),
  ] as const;
}
