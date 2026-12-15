import type { AlertName } from "@tishu/shared";
import { and, count, gte, inArray, sum } from "drizzle-orm";
import type { Db } from "../db/client";
import { aiUsage, attachments, emailLog } from "../db/schema";
import { describeError } from "../lib/http";
import { log } from "../lib/log";
import {
  AI_SHARE,
  aiGlobalBudgetMicros,
  BACKUP_LATE_MS,
  BOUNCES_MIN,
  BOUNCES_SHARE,
  CRON_LATE_MS,
  DAY_MS,
  ERRORS_WINDOW_MS,
  errorsThreshold,
  type MonitorEnv,
  type PlanLimits,
  USAGE_SHARE,
} from "./config";
import { serverErrorsSince } from "./counts";
import type { AccountUsage } from "./usage";

/**
 * Step 5.08: one check's answer. `detail` is numbers only ("41 server errors in 15 minutes"): it goes into emails,
 * chat and the database, so it never holds a team's content, an address or a name.
 */
export interface CheckResult {
  name: AlertName;
  firing: boolean;
  detail: string;
}

const fmt = (value: number) => Math.round(value).toLocaleString("en-US");
const pct = (part: number, whole: number) => `${Math.round((part / whole) * 100)}%`;
const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(2)} GB`;
const mb = (bytes: number) => `${(bytes / 1024 ** 2).toFixed(1)} MB`;
const usd = (micros: number) => `$${(micros / 1_000_000).toFixed(2)}`;

export async function checkErrors(db: Db, env: MonitorEnv, now: number): Promise<CheckResult> {
  const errors = await serverErrorsSince(db, now - ERRORS_WINDOW_MS);
  const threshold = errorsThreshold(env);
  return {
    name: "errors",
    firing: errors >= threshold,
    detail: `${fmt(errors)} server errors in the last 15 minutes (alert at ${fmt(threshold)}).`,
  };
}

/** The gap since the run before this one. Null on the very first run, when there's nothing to compare. */
export function checkCronGap(previousRun: number | null, now: number): CheckResult | null {
  if (previousRun === null) return null;
  const gap = now - previousRun;
  const late = gap > CRON_LATE_MS;
  return {
    name: "cron_stopped",
    firing: late,
    detail: late
      ? `The scheduled jobs didn't run for ${fmt(gap / 60_000)} minutes, until ${new Date(now).toISOString()}.`
      : "The scheduled jobs are running every 5 minutes again.",
  };
}

/** The three daily limits Cloudflare's analytics tell us about. Nothing when they couldn't be read. */
export function checkUsage(usage: AccountUsage | null, limits: PlanLimits): CheckResult[] {
  if (!usage) return [];
  const one = (name: AlertName, used: number, limit: number, what: string): CheckResult => ({
    name,
    firing: used >= limit * USAGE_SHARE,
    detail: `${fmt(used)} ${what} today (UTC), ${pct(used, limit)} of ${fmt(limit)}.`,
  });
  return [
    one("requests", usage.requests, limits.requestsPerDay, "requests"),
    one("d1_reads", usage.d1RowsRead, limits.d1RowsReadPerDay, "database rows read"),
    one("d1_writes", usage.d1RowsWritten, limits.d1RowsWrittenPerDay, "database rows written"),
  ];
}

/** The database's size, which D1 reports with every query. Null where it doesn't. */
export async function databaseBytes(d1: D1Database) {
  try {
    const result = await d1.prepare("SELECT 1").run();
    const size = (result.meta as { size_after?: unknown }).size_after;
    return typeof size === "number" && size > 0 ? size : null;
  } catch (error) {
    log.warn("Database size not read", { cause: describeError(error as Error) });
    return null;
  }
}

export function checkDatabaseSize(bytes: number | null, limits: PlanLimits): CheckResult | null {
  if (bytes === null) return null;
  return {
    name: "d1_storage",
    firing: bytes >= limits.d1DatabaseBytes * USAGE_SHARE,
    detail: `The database is ${mb(bytes)}, ${pct(bytes, limits.d1DatabaseBytes)} of ${mb(limits.d1DatabaseBytes)}.`,
  };
}

/**
 * File storage: every bucket in the account when the analytics are set up, otherwise the attachments TishU knows
 * about (which leaves out exports and backups, so it reads low and says so).
 */
export async function checkFileStorage(
  db: Db,
  usage: AccountUsage | null,
  limits: PlanLimits,
): Promise<CheckResult> {
  let bytes = usage?.r2Bytes;
  let what = "every bucket";
  if (bytes === undefined) {
    const [row] = await db.select({ n: sum(attachments.size) }).from(attachments);
    bytes = Number(row?.n ?? 0);
    what = "attachments only";
  }
  return {
    name: "r2_storage",
    firing: bytes >= limits.r2Bytes * USAGE_SHARE,
    detail: `Files use ${gb(bytes)} (${what}), ${pct(bytes, limits.r2Bytes)} of ${gb(limits.r2Bytes)}.`,
  };
}

/** The newest backup for this environment in the backups bucket. Only production binds the bucket. */
export async function checkBackups(
  env: MonitorEnv & { ENVIRONMENT: string },
  now: number,
): Promise<CheckResult | null> {
  if (!env.BACKUPS) return null;
  let newest: number | null = null;
  let cursor: string | undefined;
  // The bucket keeps 30 days of exports, so this is one page in practice.
  for (let page = 0; page < 5; page++) {
    const list = await env.BACKUPS.list({ prefix: `${env.ENVIRONMENT}/`, cursor, limit: 1000 });
    for (const object of list.objects) {
      const at = object.uploaded.getTime();
      if (newest === null || at > newest) newest = at;
    }
    if (!list.truncated) break;
    cursor = list.cursor;
  }
  if (newest === null) {
    return { name: "backups", firing: true, detail: "The backups bucket holds no backup yet." };
  }
  return {
    name: "backups",
    firing: now - newest > BACKUP_LATE_MS,
    detail: `The newest backup is ${fmt(Math.floor((now - newest) / 3_600_000))} hours old.`,
  };
}

/** AI spend this calendar month (UTC), every team together, against the global budget. Null when none is set. */
export async function checkAiSpend(
  db: Db,
  env: MonitorEnv,
  now: number,
): Promise<CheckResult | null> {
  const budget = aiGlobalBudgetMicros(env);
  if (budget === null) return null;
  const date = new Date(now);
  const monthStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  const [row] = await db
    .select({ n: sum(aiUsage.estimatedCost) })
    .from(aiUsage)
    .where(gte(aiUsage.at, monthStart));
  const spent = Number(row?.n ?? 0);
  return {
    name: "ai_spend",
    firing: spent >= budget * AI_SHARE,
    detail: `AI spend this month (UTC) is ${usd(spent)}, ${pct(spent, budget)} of ${usd(budget)}.`,
  };
}

/** Bounces and complaints over the last day. A spike can get the sending domain blocked. */
export async function checkBounces(db: Db, now: number): Promise<CheckResult> {
  const rows = await db
    .select({ status: emailLog.status, n: count() })
    .from(emailLog)
    .where(
      and(
        gte(emailLog.createdAt, now - DAY_MS),
        inArray(emailLog.status, ["sent", "bounced", "complained"]),
      ),
    )
    .groupBy(emailLog.status);
  const of = (status: string) => rows.find((row) => row.status === status)?.n ?? 0;
  const bad = of("bounced") + of("complained");
  // A bounced or complained email was sent first, and its row changed from "sent": count it as sent too.
  const sent = of("sent") + bad;
  return {
    name: "email_bounces",
    firing: bad >= BOUNCES_MIN && bad / sent >= BOUNCES_SHARE,
    detail: `${fmt(bad)} of ${fmt(sent)} emails in the last day bounced or were marked as spam.`,
  };
}
