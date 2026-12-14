import { and, asc, desc, eq, isNull, type SQL, sql } from "drizzle-orm";
import { inIds } from "../auth/access";
import type { Db } from "../db/client";
import { members, projects, prompts, promptVersions, tasks, teams } from "../db/schema";

const MAX_TASKS = 200;

/**
 * What the lists show about a task. Always limited to this team and the projects given, and leaves out anything archived. Add
 * `.orderBy(...TASK_ORDER)` for a list that can be long; a short one is cheaper sorted by its caller, because D1 counts the rows SQLite
 * sorts as rows read.
 */
export function selectTaskSummaries(
  db: Db,
  { teamId, projectIds, where }: { teamId: string; projectIds: string[]; where?: SQL | undefined },
) {
  return db
    .select({
      id: tasks.id,
      // Every task has a number from migration 0009 on; coalesce only keeps the type honest.
      number: sql<number>`coalesce(${tasks.number}, 0)`.mapWith(Number),
      key: sql<string>`coalesce(${teams.taskPrefix}, 'TSK') || '-' || coalesce(${tasks.number}, 0)`,
      title: tasks.title,
      status: tasks.status,
      priority: tasks.priority,
      dueAt: tasks.dueAt,
      doneAt: tasks.doneAt,
      projectId: tasks.projectId,
      projectName: projects.name,
      assigneeId: tasks.assigneeId,
      assigneeName: members.name,
      createdBy: tasks.createdBy,
      reviewerId: tasks.reviewerId,
      promptId: prompts.id,
      promptTitle: prompts.title,
    })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .innerJoin(teams, eq(teams.id, tasks.teamId))
    .leftJoin(members, eq(members.id, tasks.assigneeId))
    .leftJoin(promptVersions, eq(promptVersions.id, tasks.promptVersionId))
    .leftJoin(prompts, eq(prompts.id, promptVersions.promptId))
    .where(
      and(
        eq(tasks.teamId, teamId),
        isNull(tasks.archivedAt),
        inIds(tasks.projectId, projectIds),
        where,
      ),
    )
    .limit(MAX_TASKS);
}

/** Open tasks first, soonest deadline first, then the most recently finished. */
export const TASK_ORDER = [
  asc(sql`${tasks.status} = 'done'`),
  desc(tasks.doneAt),
  asc(sql`${tasks.dueAt} IS NULL`),
  asc(tasks.dueAt),
  asc(tasks.id),
] as const;
