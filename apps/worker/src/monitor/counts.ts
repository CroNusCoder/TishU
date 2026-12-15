import { and, eq, gte, lt, sql, sum } from "drizzle-orm";
import type { Db } from "../db/client";
import { monitorCounts } from "../db/schema";
import { describeError } from "../lib/http";
import { log } from "../lib/log";
import { BUCKET_MS, DAY_MS } from "./config";

const SERVER_ERRORS = "server_errors";

/**
 * Step 5.08: one more server error in this five-minute bucket. Never throws: when the database is what's failing,
 * the count is lost, and the outside uptime check (GET /api/health) is what notices.
 */
export async function recordServerError(db: Db, now: number) {
  const bucket = Math.floor(now / BUCKET_MS) * BUCKET_MS;
  try {
    await db
      .insert(monitorCounts)
      .values({ name: SERVER_ERRORS, bucket, count: 1 })
      .onConflictDoUpdate({
        target: [monitorCounts.name, monitorCounts.bucket],
        set: { count: sql`${monitorCounts.count} + 1` },
      });
  } catch (error) {
    log.warn("Server error not counted", { cause: describeError(error as Error) });
  }
}

/** Server errors in the buckets that start at or after `since`. */
export async function serverErrorsSince(db: Db, since: number) {
  const from = Math.floor(since / BUCKET_MS) * BUCKET_MS;
  const [row] = await db
    .select({ n: sum(monitorCounts.count) })
    .from(monitorCounts)
    .where(and(eq(monitorCounts.name, SERVER_ERRORS), gte(monitorCounts.bucket, from)));
  return Number(row?.n ?? 0);
}

export async function clearOldCounts(db: Db, now: number) {
  await db.delete(monitorCounts).where(lt(monitorCounts.bucket, now - DAY_MS));
}
