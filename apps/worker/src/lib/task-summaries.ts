import type { TaskSummary } from "@tishu/shared";
import { and, asc, desc, eq, isNull, type SQL, sql } from "drizzle-orm";
import { inIds } from "../auth/access";
import type { Db } from "../db/client";
import { members, projects, prompts, promptVersions, tasks, teams } from "../db/schema";
import { filterIn, sameTeam } from "./query-hints";

const MAX_TASKS = 200;

/**
 * What the lists show about a task. Always limited to this team and the projects given, and leaves out anything archived.
 * Pass `orderBy` for a list that can be long; a short one is cheaper sorted by its caller, because D1 counts the rows
 * SQLite sorts as rows read.
 *
 * Step 5.09: the tasks are read on their own, and the names (project, assignee, prompt, the team's prefix) come from
 * small lookups by id afterwards. Joined in the same query, D1 counts every joined row again for each task.
 */
type TaskRowsOptions = {
  teamId: string;
  projectIds: string[];
  where?: SQL | undefined;
  limit?: number;
  orderBy?: readonly SQL[];
  /** Only these tasks, looked up by id: the team and projects are then checked on each row, not used to search. */
  ids?: string[];
  /**
   * Check the project on each row rather than search by it (step 5.09): for a query that already narrows by
   * assignee, so SQLite seeks on the assignee instead of walking every visible project's tasks.
   */
  checkProject?: boolean;
  /** The team's task prefix when the caller has it (the session does), so it isn't read again. */
  prefix?: string | null;
};

/** Task summaries for a list: the task rows, then their projects, people and prompts looked up once. */
export async function selectTaskSummaries(
  db: Db,
  options: TaskRowsOptions,
): Promise<TaskSummary[]> {
  return summarizeTasks(db, options.teamId, await selectTaskRows(db, options), options.prefix);
}

type TaskRow = Awaited<ReturnType<typeof selectTaskRows>>[number];

/** The task columns of a list, with no lookups. Several reads can share one `summarizeTasks`. */
export async function selectTaskRows(
  db: Db,
  { teamId, projectIds, where, limit = MAX_TASKS, orderBy, ids, checkProject }: TaskRowsOptions,
) {
  const query = db
    .select({
      id: tasks.id,
      // Every task has a number from migration 0009 on; coalesce only keeps the type honest.
      number: sql<number>`coalesce(${tasks.number}, 0)`.mapWith(Number),
      title: tasks.title,
      status: tasks.status,
      priority: tasks.priority,
      dueAt: tasks.dueAt,
      doneAt: tasks.doneAt,
      projectId: tasks.projectId,
      assigneeId: tasks.assigneeId,
      createdBy: tasks.createdBy,
      reviewerId: tasks.reviewerId,
      promptVersionId: tasks.promptVersionId,
    })
    .from(tasks)
    .where(
      ids
        ? and(
            inIds(tasks.id, ids),
            sameTeam(tasks.teamId, teamId),
            isNull(tasks.archivedAt),
            filterIn(tasks.projectId, projectIds),
            where,
          )
        : and(
            eq(tasks.teamId, teamId),
            isNull(tasks.archivedAt),
            checkProject
              ? filterIn(tasks.projectId, projectIds)
              : inIds(tasks.projectId, projectIds),
            where,
          ),
    )
    .$dynamic();
  return (orderBy ? query.orderBy(...orderBy) : query).limit(Math.min(limit, MAX_TASKS));
}

/** Rows from `selectTaskRows` with their key, project, assignee and prompt. */
export async function summarizeTasks(
  db: Db,
  teamId: string,
  rows: TaskRow[],
  knownPrefix?: string | null,
): Promise<TaskSummary[]> {
  if (rows.length === 0) return [];

  const unique = (values: (string | null)[]) => [
    ...new Set(values.filter((v): v is string => v !== null)),
  ];
  const assigneeIds = unique(rows.map((row) => row.assigneeId));
  const versionIds = unique(rows.map((row) => row.promptVersionId));
  const [team, projectRows, memberRows, promptRows] = await Promise.all([
    knownPrefix !== undefined
      ? [{ taskPrefix: knownPrefix }]
      : db
          .select({ taskPrefix: teams.taskPrefix })
          .from(teams)
          .where(eq(teams.id, teamId))
          .limit(1),
    db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(
        and(
          inIds(projects.id, unique(rows.map((row) => row.projectId))),
          // Unary plus (query-hints.ts): seek by id, then check the team, rather than walk the team's projects.
          sameTeam(projects.teamId, teamId),
        ),
      ),
    assigneeIds.length === 0
      ? []
      : db
          .select({ id: members.id, name: members.name })
          .from(members)
          .where(and(inIds(members.id, assigneeIds), sameTeam(members.teamId, teamId))),
    versionIds.length === 0
      ? []
      : db
          .select({ versionId: promptVersions.id, id: prompts.id, title: prompts.title })
          .from(promptVersions)
          .innerJoin(prompts, eq(prompts.id, promptVersions.promptId))
          .where(and(inIds(promptVersions.id, versionIds), eq(prompts.teamId, teamId))),
  ]);
  const prefix = team[0]?.taskPrefix ?? "TSK";
  const projectName = new Map(projectRows.map((row) => [row.id, row.name]));
  const memberName = new Map(memberRows.map((row) => [row.id, row.name]));
  const prompt = new Map(promptRows.map((row) => [row.versionId, row]));

  const out: TaskSummary[] = [];
  for (const { promptVersionId, ...row } of rows) {
    const name = projectName.get(row.projectId);
    // The join this replaces was an inner join: a task whose project is gone isn't listed.
    if (name === undefined) continue;
    const linked = promptVersionId ? prompt.get(promptVersionId) : undefined;
    out.push({
      ...row,
      key: `${prefix}-${row.number}`,
      projectName: name,
      assigneeName: row.assigneeId ? (memberName.get(row.assigneeId) ?? null) : null,
      promptId: linked?.id ?? null,
      promptTitle: linked?.title ?? null,
    });
  }
  return out;
}

/** Open tasks first, soonest deadline first, then the most recently finished. */
export const TASK_ORDER = [
  asc(sql`${tasks.status} = 'done'`),
  desc(tasks.doneAt),
  asc(sql`${tasks.dueAt} IS NULL`),
  asc(tasks.dueAt),
  asc(tasks.id),
] as const;
