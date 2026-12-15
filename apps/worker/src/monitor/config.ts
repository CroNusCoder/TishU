/**
 * Step 5.08: the monitor's settings. All optional: with none set, alerts still go to Workers Logs, and the checks that
 * need Cloudflare's analytics say they're not set up rather than guessing.
 */
export interface MonitorEnv {
  /** Where alerts are emailed: one or more addresses, separated by commas. Needs email set up (step 5.02). */
  ALERT_EMAIL?: string;
  /** A chat webhook (Slack, Discord, Google Chat) that takes a JSON post. Must be https. */
  ALERT_WEBHOOK_URL?: string;
  /** "free" (the default) or "paid": which Cloudflare plan's limits the usage alerts compare against. */
  CLOUDFLARE_PLAN?: string;
  /** Server errors in 15 minutes that raise an alert. Defaults to 25. */
  ALERT_ERRORS_15M?: string;
  /** The most TishU should spend on AI in a calendar month, all teams together, in US dollars. */
  AI_GLOBAL_MONTHLY_BUDGET_USD?: string;
  /** Shared with step 5.07: an account id and a token with Account Analytics: Read. */
  ANALYTICS_ACCOUNT_ID?: string;
  ANALYTICS_API_TOKEN?: string;
  /** Production only: the bucket the daily backup lands in (.github/workflows/backup.yml). */
  BACKUPS?: R2Bucket;
}

export const MINUTE_MS = 60 * 1000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/** Server errors are counted in buckets of this size. */
export const BUCKET_MS = 5 * MINUTE_MS;
export const ERRORS_WINDOW_MS = 15 * MINUTE_MS;
export const DEFAULT_ERRORS_15M = 25;
/** The cron runs every 5 minutes; three missed runs is "stopped". */
export const CRON_LATE_MS = 15 * MINUTE_MS;
/** Usage alerts fire at this share of a limit, AI spend at its own. */
export const USAGE_SHARE = 0.7;
export const AI_SHARE = 0.8;
/** The backup runs at 02:00 IST every day; this allows for a slow GitHub runner. */
export const BACKUP_LATE_MS = 26 * HOUR_MS;
/** Bounces and complaints over a day: at least this many, and at least this share of what was sent. */
export const BOUNCES_MIN = 5;
export const BOUNCES_SHARE = 0.05;
/** A firing alert is sent again this often until it stops. */
export const REPEAT_MS = 12 * HOUR_MS;
/** The checks that cost a fetch or a bigger query run this often; errors and the cron's gap run every time. */
export const SLOW_CHECKS_EVERY_MS = HOUR_MS;

const GB = 1024 ** 3;
const MB = 1024 ** 2;

/**
 * The limits the usage alerts compare against. Free: the Workers free plan's daily limits, which stop the app when
 * reached. Paid: the amounts included each month, as a daily share; past them Cloudflare bills, it doesn't stop.
 * Check the numbers against Cloudflare's pricing pages when the plan changes (docs/runbook.md).
 */
export const PLAN_LIMITS = {
  free: {
    requestsPerDay: 100_000,
    d1RowsReadPerDay: 5_000_000,
    d1RowsWrittenPerDay: 100_000,
    d1DatabaseBytes: 500 * MB,
    r2Bytes: 10 * GB,
  },
  paid: {
    requestsPerDay: Math.round(10_000_000 / 30),
    d1RowsReadPerDay: Math.round(25_000_000_000 / 30),
    d1RowsWrittenPerDay: Math.round(50_000_000 / 30),
    d1DatabaseBytes: 10 * GB,
    r2Bytes: 10 * GB,
  },
} as const;
export type PlanLimits = (typeof PLAN_LIMITS)[keyof typeof PLAN_LIMITS];

export function planLimits(env: MonitorEnv): PlanLimits {
  return env.CLOUDFLARE_PLAN?.trim().toLowerCase() === "paid" ? PLAN_LIMITS.paid : PLAN_LIMITS.free;
}

export function errorsThreshold(env: MonitorEnv) {
  const value = Number(env.ALERT_ERRORS_15M);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_ERRORS_15M;
}

/** The global AI budget in millionths of a dollar, or null when none is set. */
export function aiGlobalBudgetMicros(env: MonitorEnv) {
  const raw = env.AI_GLOBAL_MONTHLY_BUDGET_USD?.trim();
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.round(value * 1_000_000) : null;
}

export function alertEmails(env: MonitorEnv) {
  return (env.ALERT_EMAIL ?? "")
    .split(/[\s,]+/)
    .map((value) => value.trim())
    .filter((value) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value));
}

export function alertWebhook(env: MonitorEnv) {
  const raw = env.ALERT_WEBHOOK_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export const analyticsOn = (env: MonitorEnv) =>
  Boolean(env.ANALYTICS_ACCOUNT_ID?.trim() && env.ANALYTICS_API_TOKEN?.trim());
