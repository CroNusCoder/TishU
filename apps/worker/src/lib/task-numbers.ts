import { eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { teams } from "../db/schema";

/**
 * The two parts of giving a new task its number (step 1.10): a statement that moves the team's counter on, and the
 * value to store as the task's `number`, which reads the counter back. Put both in one `db.batch`, the counter first:
 * D1 runs a batch as one transaction, so two tasks made at the same moment can't get the same number. For several
 * tasks, repeat the pair for each one, in order.
 */
export function nextTaskNumber(db: Db, teamId: string) {
  return {
    bump: db
      .update(teams)
      .set({ taskSeq: sql`${teams.taskSeq} + 1` })
      .where(eq(teams.id, teamId)),
    number: sql<number>`(SELECT ${teams.taskSeq} FROM ${teams} WHERE ${teams.id} = ${teamId})`,
  };
}
