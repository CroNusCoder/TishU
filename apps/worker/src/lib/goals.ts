import { goalPercent, MAX_ACTIVE_GOALS, quarterSpan } from "@tishu/shared";
import { sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { goals } from "../db/schema";
import { inIds } from "../auth/access";

// Step 3.03: goal progress and the five-goal limit. Queries only, so a page or a cron run stays inside its CPU budget.

type GoalRow = typeof goals.$inferSelect;

/**
 * Approved and all tasks per goal: tasks made in the quarter, not archived, in the goal's linked branches and every
 * branch under them. One query for all the goals of one quarter.
 */
export async function goalCounts(
  db: Db,
  teamId: string,
  goalIds: string[],
  quarter: string,
  timeZone: string,
) {
  const counts = new Map<string, { approved: number; total: number }>();
  if (goalIds.length === 0) return counts;
  const span = quarterSpan(quarter, timeZone);
  const rows = await db.all<{ goal_id: string; total: number; approved: number | null }>(sql`
    WITH RECURSIVE branch(goal_id, id) AS (
      SELECT gp.goal_id, gp.project_id FROM goal_projects gp
      WHERE gp.team_id = ${teamId} AND ${inIds(sql`gp.goal_id`, goalIds)}
      UNION
      SELECT b.goal_id, p.id FROM branch b CROSS JOIN projects p ON p.parent_id = b.id
      WHERE p.team_id = ${teamId}
    )
    SELECT b.goal_id AS goal_id,
      count(t.id) AS total,
      sum(CASE WHEN t.status = 'done' THEN 1 ELSE 0 END) AS approved
    FROM branch b
    CROSS JOIN tasks t ON t.project_id = b.id
    WHERE t.team_id = ${teamId} AND t.archived_at IS NULL
      AND t.created_at >= ${span.start} AND t.created_at <= ${span.end}
    GROUP BY b.goal_id`);
  for (const row of rows) {
    counts.set(row.goal_id, { approved: row.approved ?? 0, total: row.total });
  }
  return counts;
}

/** Each goal's percent, with the counts behind it. */
export async function goalProgress(
  db: Db,
  teamId: string,
  rows: readonly Pick<GoalRow, "id" | "quarter" | "progressMode" | "manualPercent">[],
  timeZone: string,
) {
  const byQuarter = new Map<string, string[]>();
  for (const row of rows) {
    if (row.progressMode !== "tasks") continue;
    byQuarter.set(row.quarter, [...(byQuarter.get(row.quarter) ?? []), row.id]);
  }
  const counted = await Promise.all(
    [...byQuarter].map(([quarter, ids]) => goalCounts(db, teamId, ids, quarter, timeZone)),
  );
  const counts = new Map(counted.flatMap((map) => [...map]));
  return new Map(
    rows.map((row) => {
      const { approved, total } = counts.get(row.id) ?? { approved: 0, total: 0 };
      const tasksMode = row.progressMode === "tasks";
      return [
        row.id,
        {
          percent: goalPercent(row.progressMode, row.manualPercent, approved, total),
          approved: tasksMode ? approved : 0,
          total: tasksMode ? total : 0,
        },
      ];
    }),
  );
}

/** SQL true while fewer than five other active goals share `quarter`: the limit, checked inside the write itself. */
export const roomFor = (teamId: string, quarter: string, exceptId: string | null) => sql`(
  SELECT count(*) FROM goals g
  WHERE g.team_id = ${teamId} AND g.quarter = ${quarter} AND g.archived_at IS NULL
    AND g.status IN ('on_track', 'at_risk')
    ${exceptId === null ? sql`` : sql`AND g.id <> ${exceptId}`}
) < ${MAX_ACTIVE_GOALS}`;

/** How many of a quarter's places are taken. */
export async function activeGoalCount(db: Db, teamId: string, quarter: string) {
  const [row] = await db.all<{ n: number }>(sql`
    SELECT count(*) AS n FROM goals
    WHERE team_id = ${teamId} AND quarter = ${quarter} AND archived_at IS NULL
      AND status IN ('on_track', 'at_risk')`);
  return row?.n ?? 0;
}
