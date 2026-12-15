import { HANDED_IN_STATUSES, OPEN_TASK_STATUSES, type TaskStatus } from "@tishu/shared";
import { type AnyColumn, inArray, type SQL, sql } from "drizzle-orm";
import { tasks } from "../db/schema";

// Step 5.09: how the worker asks for open tasks. `status IN (...)` lets SQLite seek on the status column of the
// tasks indexes, while `status <> 'done'` makes it walk every done task in the team, which after a year is nearly all
// of them. docs/scale.md.

const quoted = (statuses: readonly TaskStatus[]) =>
  statuses.map((status) => `'${status}'`).join(", ");

/** `status IN ('todo', 'doing', 'submitted', 'changes_requested')` for raw SQL on `tasks` with no alias. */
export const OPEN_SQL = sql.raw(`status IN (${quoted(OPEN_TASK_STATUSES)})`);

/** The same, for a column written with an alias, such as `t.status`. */
export const openIn = (column: SQL | AnyColumn) =>
  sql`${column} IN (${sql.raw(quoted(OPEN_TASK_STATUSES))})`;

/** Open, for the query builder. */
export const isOpen = () => inArray(tasks.status, [...OPEN_TASK_STATUSES]);

/** Still with the assignee: open and not handed in. */
export const WITH_ASSIGNEE: TaskStatus[] = OPEN_TASK_STATUSES.filter(
  (status) => !(HANDED_IN_STATUSES as readonly TaskStatus[]).includes(status),
);

/**
 * `FROM tasks` for a count of a team's open tasks. With no statistics, SQLite prefers an index on the team alone over
 * one with the status list, and walks every task the team ever had. Named here so a rename breaks loudly in tests.
 */
export const TASKS_BY_OPEN_STATUS = sql.raw("tasks INDEXED BY tasks_team_status_project_idx");
