import { eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { cronRuns } from "../db/schema";
import type { Mailer } from "../email/send";
import { describeError } from "../lib/http";
import { log } from "../lib/log";
import { applyResults } from "./alerts";
import {
  checkAiSpend,
  checkBackups,
  checkBounces,
  checkCronGap,
  checkDatabaseSize,
  checkErrors,
  checkFileStorage,
  checkUsage,
  type CheckResult,
  databaseBytes,
} from "./checks";
import { type MonitorEnv, planLimits, SLOW_CHECKS_EVERY_MS } from "./config";
import { clearOldCounts } from "./counts";
import { accountUsage } from "./usage";

/** `cron_runs` name for the last time the slower checks ran. */
const SLOW_CHECKS = "monitor:slow";

export interface MonitorInput {
  db: Db;
  env: MonitorEnv & { ENVIRONMENT: string; DB: D1Database };
  mailer: Mailer | null;
  /** When the cron last finished before this run. */
  previousRun: number | null;
  fetchFn?: typeof fetch;
}

async function lastRun(db: Db, name: string) {
  const [row] = await db
    .select({ at: cronRuns.lastRunAt })
    .from(cronRuns)
    .where(eq(cronRuns.name, name));
  return row?.at ?? null;
}

/** One check that fails is logged and skipped; the others still run. */
async function attempt<T>(name: string, run: () => Promise<T>): Promise<T | null> {
  try {
    return await run();
  } catch (error) {
    log.warn("Monitor check failed", { check: name, cause: describeError(error as Error) });
    return null;
  }
}

/**
 * Step 5.08: runs at the end of every cron run. Errors and the cron's own gap are checked every time; storage,
 * usage, backups, AI spend and bounces once an hour, since they cost a fetch or a bigger query and change slowly.
 */
export async function runMonitor(input: MonitorInput, now: number) {
  const { db, env } = input;
  const results: CheckResult[] = [];
  const add = (result: CheckResult | null) => {
    if (result) results.push(result);
  };

  add(await attempt("errors", () => checkErrors(db, env, now)));
  add(checkCronGap(input.previousRun, now));

  const slowDue = now - ((await lastRun(db, SLOW_CHECKS)) ?? 0) >= SLOW_CHECKS_EVERY_MS;
  if (slowDue) {
    const limits = planLimits(env);
    const usage = await accountUsage(env, now, input.fetchFn);
    results.push(...checkUsage(usage, limits));
    add(checkDatabaseSize(await databaseBytes(env.DB), limits));
    add(await attempt("r2_storage", () => checkFileStorage(db, usage, limits)));
    add(await attempt("backups", () => checkBackups(env, now)));
    add(await attempt("ai_spend", () => checkAiSpend(db, env, now)));
    add(await attempt("email_bounces", () => checkBounces(db, now)));
    await db
      .insert(cronRuns)
      .values({ name: SLOW_CHECKS, lastRunAt: now })
      .onConflictDoUpdate({ target: cronRuns.name, set: { lastRunAt: now } });
    await clearOldCounts(db, now);
  }

  const sent = await applyResults(
    { db, env, mailer: input.mailer, fetchFn: input.fetchFn },
    results,
    now,
  );
  return { checked: results.map((result) => result.name), sent };
}
