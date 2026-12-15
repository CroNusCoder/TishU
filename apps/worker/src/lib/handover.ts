import {
  type HandoverBranch,
  type HandoverNote,
  type HandoverPerson,
  type HandoverTask,
  type HandoverWork,
  MAX_HANDOVER_ITEMS,
  type TaskStatus,
} from "@tishu/shared";
import { and, asc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { ulid } from "ulid";
import { loadPeopleWhoCanSee } from "../auth/access";
import type { Db } from "../db/client";
import { OPEN_SQL, openIn } from "./open-tasks";
import { auditLog, members, projects, tasks, teams } from "../db/schema";
import { notify, type Runtime } from "../notify";
import { rewriteReminders } from "../reminders";

// Step 2.12: what someone leaving still holds, who may take it, and moving it on.

type Member = typeof members.$inferSelect;

/** Statuses of work still in someone's hands: anything not done. */
const OPEN = openIn(tasks.status);

const taskColumns = {
  id: tasks.id,
  title: tasks.title,
  status: tasks.status,
  dueAt: tasks.dueAt,
  projectId: tasks.projectId,
  projectName: projects.name,
};

/** Their open tasks, the hand-ins waiting on their review, and the live branches they are in charge of. */
export async function loadHeldWork(db: Db, teamId: string, memberId: string) {
  const [openTasks, waitingReview, branches] = await Promise.all([
    db
      .select(taskColumns)
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .where(
        and(
          eq(tasks.teamId, teamId),
          eq(tasks.assigneeId, memberId),
          OPEN,
          isNull(tasks.archivedAt),
        ),
      )
      .orderBy(sql`${tasks.dueAt} IS NULL`, asc(tasks.dueAt), asc(tasks.id))
      .limit(MAX_HANDOVER_ITEMS),
    db
      .select(taskColumns)
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .where(
        and(
          eq(tasks.teamId, teamId),
          eq(tasks.reviewerId, memberId),
          eq(tasks.status, "submitted"),
          isNull(tasks.archivedAt),
        ),
      )
      .orderBy(asc(tasks.id))
      .limit(MAX_HANDOVER_ITEMS),
    db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(
        and(
          eq(projects.teamId, teamId),
          eq(projects.ownerMemberId, memberId),
          isNull(projects.archivedAt),
        ),
      )
      .orderBy(asc(projects.sort), asc(projects.id))
      .limit(MAX_HANDOVER_ITEMS),
  ]);
  return {
    openTasks: openTasks as HandoverTask[],
    waitingReview: waitingReview as HandoverTask[],
    branches: branches as HandoverBranch[],
  };
}

export const noteOf = (
  member: Pick<Member, "handoverMd" | "handoverUpdatedAt">,
): HandoverNote | null =>
  member.handoverMd === null || member.handoverUpdatedAt === null
    ? null
    : { md: member.handoverMd, updatedAt: member.handoverUpdatedAt };

export async function heldWorkOf(
  db: Db,
  teamId: string,
  member: Member,
  canEditNote: boolean,
): Promise<HandoverWork> {
  const work = await loadHeldWork(db, teamId, member.id);
  return {
    member: { id: member.id, name: member.name, endsOn: member.endsOn, status: member.status },
    ...work,
    note: noteOf(member),
    canEditNote,
  };
}

/**
 * The projects a person works in or looks after: those they were given, those their open tasks are in, and those they
 * own. A lead in charge of any of them (or anything above) is "their lead" for the Wrap up card and the note.
 */
export async function memberProjectIds(db: Db, teamId: string, memberId: string) {
  const rows = await db.all<{ id: string }>(sql`
    SELECT project_id AS id FROM project_access WHERE team_id = ${teamId} AND member_id = ${memberId}
    UNION
    SELECT project_id FROM tasks INDEXED BY tasks_team_assignee_status_idx
    WHERE team_id = ${teamId} AND assignee_id = ${memberId} AND ${OPEN_SQL} AND archived_at IS NULL
    UNION
    SELECT id FROM projects WHERE team_id = ${teamId} AND owner_member_id = ${memberId}`);
  return rows.map((row) => row.id);
}

/** Who may take a task in `projectId` from `leavingId`: anyone still on the team who can see it, but guests. */
export async function taskCandidates(db: Db, teamId: string, projectId: string, leavingId: string) {
  const people = await loadPeopleWhoCanSee(db, teamId, projectId);
  if (people.length === 0) return [];
  const guests = await db
    .select({ id: members.id })
    .from(members)
    .where(
      and(
        eq(members.teamId, teamId),
        eq(members.role, "guest"),
        inArray(
          members.id,
          people.map((p) => p.id),
        ),
      ),
    );
  const guestIds = new Set(guests.map((g) => g.id));
  return people.filter((p) => p.id !== leavingId && !guestIds.has(p.id)) as HandoverPerson[];
}

/** Who may be put in charge of a branch: owners, admins and leads still on the team. */
export async function branchCandidates(db: Db, teamId: string, leavingId: string) {
  return db
    .select({ id: members.id, name: members.name })
    .from(members)
    .where(
      and(
        eq(members.teamId, teamId),
        inArray(members.role, ["owner", "admin", "lead"]),
        inArray(members.status, ["invited", "active"]),
        ne(members.id, leavingId),
      ),
    )
    .orderBy(asc(members.name), asc(members.id));
}

type MovedTask = {
  id: string;
  title: string;
  projectId: string;
  status: TaskStatus;
  dueAt: number | null;
  remindBefore: boolean;
  remindAtDeadline: boolean;
};

export type Moves = {
  tasks: { task: MovedTask; toId: string }[];
  reviews: { task: { id: string; title: string }; toId: string }[];
  branches: { branch: { id: string; name: string }; toId: string }[];
};

/** Statements that move work from `fromId` to the people chosen, with an audit row each. Run them in one batch. */
export function moveStatements(
  db: Db,
  {
    teamId,
    fromId,
    actorId,
    reason,
  }: { teamId: string; fromId: string; actorId: string | null; reason: string },
  moves: Moves,
  now: number,
) {
  const auditRow = (action: string, target: string, toId: string) =>
    db.insert(auditLog).values({
      id: ulid(now),
      teamId,
      actorId,
      action,
      target,
      at: now,
      source: actorId === null ? ("cron" as const) : ("web" as const),
      detail: { from: fromId, to: toId, reason },
    });
  return [
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, teamId)),
    ...moves.tasks.flatMap(({ task, toId }) => [
      db
        .update(tasks)
        .set({ assigneeId: toId, updatedAt: now })
        .where(and(eq(tasks.id, task.id), eq(tasks.teamId, teamId), eq(tasks.assigneeId, fromId))),
      ...rewriteReminders(db, { ...task, teamId, assigneeId: toId }, now),
      auditRow("task.handed_over", task.id, toId),
    ]),
    ...moves.reviews.flatMap(({ task, toId }) => [
      db
        .update(tasks)
        .set({ reviewerId: toId, updatedAt: now })
        .where(and(eq(tasks.id, task.id), eq(tasks.teamId, teamId), eq(tasks.reviewerId, fromId))),
      auditRow("task.review_handed_over", task.id, toId),
    ]),
    ...moves.branches.flatMap(({ branch, toId }) => [
      db
        .update(projects)
        .set({ ownerMemberId: toId })
        .where(
          and(
            eq(projects.id, branch.id),
            eq(projects.teamId, teamId),
            eq(projects.ownerMemberId, fromId),
          ),
        ),
      auditRow("project.handed_over", branch.id, toId),
    ]),
  ] as const;
}

/** One notice per person who received work, saying how much and from whom. */
export async function tellReceivers(
  runtime: Runtime,
  {
    teamId,
    actorId,
    fromName,
    after,
  }: { teamId: string; actorId: string | null; fromName: string; after: boolean },
  moves: Moves,
  now: number,
) {
  const counts = new Map<
    string,
    { tasks: number; reviews: number; branches: number; first: string }
  >();
  const bump = (toId: string, key: "tasks" | "reviews" | "branches", link: string) => {
    const entry = counts.get(toId) ?? { tasks: 0, reviews: 0, branches: 0, first: link };
    entry[key] += 1;
    counts.set(toId, entry);
  };
  for (const { task, toId } of moves.tasks) bump(toId, "tasks", `/tasks/${task.id}`);
  for (const { task, toId } of moves.reviews) bump(toId, "reviews", `/tasks/${task.id}`);
  for (const { toId } of moves.branches) bump(toId, "branches", "/map");
  for (const [toId, entry] of counts) {
    const parts = [
      entry.tasks > 0 ? `${entry.tasks} ${entry.tasks === 1 ? "task" : "tasks"}` : null,
      entry.reviews > 0 ? `${entry.reviews} ${entry.reviews === 1 ? "review" : "reviews"}` : null,
      entry.branches > 0
        ? `${entry.branches} ${entry.branches === 1 ? "branch" : "branches"}`
        : null,
    ].filter((part): part is string => part !== null);
    const only = entry.tasks + entry.reviews + entry.branches === 1;
    await notify(
      runtime,
      { teamId, actorId, memberIds: [toId] },
      {
        kind: "assigned",
        title: after ? "Handed to you after they left:" : "Handed to you:",
        body: `${parts.join(", ")} from ${fromName}`,
        link: only ? entry.first : "/",
      },
      now,
    );
  }
}

/**
 * The person in charge above a project: the nearest owner of it or a project above it who is still on the team, and
 * not one of `leaving`. With none, the team's longest-serving active owner.
 */
async function branchOwnerFor(
  db: Db,
  teamId: string,
  projectId: string | null,
  leaving: Set<string>,
) {
  if (projectId !== null) {
    const chain = await db.all<{ ownerId: string | null; depth: number }>(sql`
      WITH RECURSIVE above(id, depth) AS (
        SELECT ${projectId}, 0
        UNION ALL
        SELECT p.parent_id, a.depth + 1 FROM above a CROSS JOIN projects p ON p.id = a.id
        WHERE p.team_id = ${teamId} AND p.parent_id IS NOT NULL AND a.depth < 50
      )
      SELECT p.owner_member_id AS ownerId, a.depth AS depth FROM above a
      CROSS JOIN projects p ON p.id = a.id
      JOIN members m ON m.id = p.owner_member_id
      WHERE p.team_id = ${teamId} AND m.team_id = ${teamId} AND m.status IN ('invited', 'active')
        AND m.role <> 'guest'
      ORDER BY a.depth`);
    const found = chain.find((row) => row.ownerId !== null && !leaving.has(row.ownerId));
    if (found?.ownerId) return found.ownerId;
  }
  const owners = await db
    .select({ id: members.id })
    .from(members)
    .where(and(eq(members.teamId, teamId), eq(members.role, "owner"), eq(members.status, "active")))
    .orderBy(asc(members.createdAt), asc(members.id));
  return owners.find((owner) => !leaving.has(owner.id))?.id ?? null;
}

export const FALLBACK_BATCH = 40;

/**
 * After the end date (step 2.12): whatever the people who have left still hold goes to the branch owner above it, who
 * is told. Runs once a team day, after `endInternships`. Returns how many items moved, so a big batch carries on in the
 * next run. People revoked before their end date keep their work until that date passes: revoking can be undone.
 */
export async function handOverLeftovers(runtime: Runtime, teamId: string, now: number) {
  const { db } = runtime;
  const gone = await db
    .select({ id: members.id, name: members.name })
    .from(members)
    .where(
      and(
        eq(members.teamId, teamId),
        or(
          eq(members.status, "ended"),
          and(
            eq(members.status, "revoked"),
            sql`${members.endsOn} IS NOT NULL AND ${members.endsOn} <= ${now}`,
          ),
        ),
      ),
    );
  if (gone.length === 0) return 0;
  const leaving = new Set(gone.map((m) => m.id));
  let moved = 0;
  for (const person of gone) {
    if (moved >= FALLBACK_BATCH) break;
    const [heldTasks, heldReviews, heldBranches] = await Promise.all([
      db
        .select({
          id: tasks.id,
          title: tasks.title,
          projectId: tasks.projectId,
          status: tasks.status,
          dueAt: tasks.dueAt,
          remindBefore: tasks.remindBefore,
          remindAtDeadline: tasks.remindAtDeadline,
        })
        .from(tasks)
        .where(
          and(
            eq(tasks.teamId, teamId),
            eq(tasks.assigneeId, person.id),
            OPEN,
            isNull(tasks.archivedAt),
          ),
        )
        .limit(FALLBACK_BATCH - moved),
      db
        .select({ id: tasks.id, title: tasks.title, projectId: tasks.projectId })
        .from(tasks)
        .where(
          and(
            eq(tasks.teamId, teamId),
            eq(tasks.reviewerId, person.id),
            eq(tasks.status, "submitted"),
            isNull(tasks.archivedAt),
          ),
        )
        .limit(FALLBACK_BATCH),
      db
        .select({ id: projects.id, name: projects.name, parentId: projects.parentId })
        .from(projects)
        .where(
          and(
            eq(projects.teamId, teamId),
            eq(projects.ownerMemberId, person.id),
            isNull(projects.archivedAt),
          ),
        )
        .limit(FALLBACK_BATCH),
    ]);
    if (heldTasks.length + heldReviews.length + heldBranches.length === 0) continue;

    const ownerCache = new Map<string, string | null>();
    const ownerOf = async (projectId: string | null) => {
      const key = projectId ?? "";
      if (!ownerCache.has(key))
        ownerCache.set(key, await branchOwnerFor(db, teamId, projectId, leaving));
      return ownerCache.get(key) ?? null;
    };
    const moves: Moves = { tasks: [], reviews: [], branches: [] };
    for (const task of heldTasks) {
      const toId = await ownerOf(task.projectId);
      if (toId) moves.tasks.push({ task, toId });
    }
    for (const task of heldReviews) {
      const toId = await ownerOf(task.projectId);
      if (toId) moves.reviews.push({ task, toId });
    }
    // A branch they owned goes to whoever is in charge above it.
    for (const branch of heldBranches) {
      const toId = await ownerOf(branch.parentId);
      if (toId) moves.branches.push({ branch, toId });
    }
    const count = moves.tasks.length + moves.reviews.length + moves.branches.length;
    if (count === 0) continue;
    await db.batch(
      moveStatements(
        db,
        { teamId, fromId: person.id, actorId: null, reason: "after_end_date" },
        moves,
        now,
      ),
    );
    await tellReceivers(
      runtime,
      { teamId, actorId: null, fromName: person.name, after: true },
      moves,
      now,
    );
    moved += count;
  }
  return moved;
}
