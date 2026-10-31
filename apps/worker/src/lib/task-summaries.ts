import { and, asc, desc, eq, isNull, type SQL, sql } from "drizzle-orm";
import { inIds } from "../auth/access";
import type { Db } from "../db/client";
import { members, projects, prompts, promptVersions, tasks } from "../db/schema";

const MAX_TASKS = 200;

/**
 * What the lists show about a task. Always limited to this team and the projects given, and leaves out anything
 * archived. Open tasks come first, soonest deadline first, then the most recently finished.
 */
export function selectTaskSummaries(
  db: Db,
  { teamId, projectIds, where }: { teamId: string; projectIds: string[]; where?: SQL | undefined },
) {
  return db
    .select({
      id: tasks.id,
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
      promptId: prompts.id,
      promptTitle: prompts.title,
      checklistDone: sql<number>`(SELECT COUNT(*) FROM checklist_items c WHERE c.task_id = ${tasks.id} AND c.done = 1)`,
      checklistTotal: sql<number>`(SELECT COUNT(*) FROM checklist_items c WHERE c.task_id = ${tasks.id})`,
    })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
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
    .orderBy(
      asc(sql`${tasks.status} = 'done'`),
      desc(tasks.doneAt),
      asc(sql`${tasks.dueAt} IS NULL`),
      asc(tasks.dueAt),
      asc(tasks.id),
    )
    .limit(MAX_TASKS);
}
