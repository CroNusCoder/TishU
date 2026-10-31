import { and, eq, lt, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { joinAttempts } from "../db/schema";

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export type ThrottleRule = { key: string; limit: number; windowMs: number };

export const ipRule = (scope: string, ip: string): ThrottleRule => ({
  key: `${scope}:ip:${ip}`,
  limit: 5,
  windowMs: 15 * MINUTE_MS,
});

export const teamRule = (teamId: string): ThrottleRule => ({
  key: `join:team:${teamId}`,
  limit: 20,
  windowMs: 60 * MINUTE_MS,
});

const windowStart = (now: number, windowMs: number) => now - (now % windowMs);

export async function isThrottled(db: Db, rule: ThrottleRule, now: number) {
  const [row] = await db
    .select({ count: joinAttempts.count })
    .from(joinAttempts)
    .where(
      and(
        eq(joinAttempts.ipOrTeamKey, rule.key),
        eq(joinAttempts.windowStart, windowStart(now, rule.windowMs)),
      ),
    );
  return (row?.count ?? 0) >= rule.limit;
}

export async function recordFailure(db: Db, rules: ThrottleRule[], now: number) {
  await db.batch([
    db.delete(joinAttempts).where(lt(joinAttempts.windowStart, now - DAY_MS)),
    ...rules.map((rule) =>
      db
        .insert(joinAttempts)
        .values({
          ipOrTeamKey: rule.key,
          windowStart: windowStart(now, rule.windowMs),
          count: 1,
        })
        .onConflictDoUpdate({
          target: [joinAttempts.ipOrTeamKey, joinAttempts.windowStart],
          set: { count: sql`${joinAttempts.count} + 1` },
        }),
    ),
  ]);
}
