import { z } from "zod";

/**
 * Step 5.08: monitoring. The Worker checks itself on its cron and tells whoever runs TishU when something needs them,
 * answers an outside uptime checker on `GET /api/health`, and shows a status note the operator sets by hand.
 */

/** What `GET /api/health` reports. It answers 503 when `ok` is false, so an uptime checker needs only the status. */
export const HEALTH_PARTS = ["ok", "down"] as const;
export const CRON_HEALTH = ["ok", "late", "paused", "unknown"] as const;

export const healthResponseSchema = z.strictObject({
  ok: z.boolean(),
  database: z.enum(HEALTH_PARTS),
  storage: z.enum(HEALTH_PARTS),
  /**
   * `late`: the cron hasn't run for 15 minutes. `paused`: the app is read-only, which stops the cron on purpose.
   * `unknown`: it has never run here (a local run, or the first minutes after the first deploy).
   */
  cron: z.enum(CRON_HEALTH),
  /** When the cron last finished, UTC ms. */
  lastCronAt: z.number().int().nullable(),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

/** Every alert the monitor can raise. docs/runbook.md has a section for each. */
export const ALERT_NAMES = [
  "errors",
  "cron_stopped",
  "requests",
  "d1_reads",
  "d1_writes",
  "d1_storage",
  "r2_storage",
  "backups",
  "ai_spend",
  "email_bounces",
] as const;
export type AlertName = (typeof ALERT_NAMES)[number];

export const ALERT_TITLES: Record<AlertName, string> = {
  errors: "Server errors are high",
  cron_stopped: "The scheduled jobs stopped for a while",
  requests: "Requests are near the day's limit",
  d1_reads: "Database reads are near the day's limit",
  d1_writes: "Database writes are near the day's limit",
  d1_storage: "The database is near its size limit",
  r2_storage: "File storage is near its limit",
  backups: "The daily backup didn't run",
  ai_spend: "AI spend is near the monthly budget",
  email_bounces: "Email bounces are high",
};

/** The banner the operator can set for everyone: "we know about X". Plain text, never markdown. */
export const STATUS_NOTE_MAX = 280;
export const STATUS_LEVELS = ["info", "warning"] as const;
export type StatusLevel = (typeof STATUS_LEVELS)[number];

export const statusNoteSchema = z.strictObject({
  message: z.string(),
  level: z.enum(STATUS_LEVELS),
  updatedAt: z.number().int(),
});
export type StatusNote = z.infer<typeof statusNoteSchema>;

export const statusResponseSchema = z.strictObject({ note: statusNoteSchema.nullable() });
export type StatusResponse = z.infer<typeof statusResponseSchema>;

export const setStatusNoteBodySchema = z.strictObject({
  message: z.string().trim().min(1).max(STATUS_NOTE_MAX),
  level: z.enum(STATUS_LEVELS),
});
export type SetStatusNoteBody = z.infer<typeof setStatusNoteBodySchema>;
