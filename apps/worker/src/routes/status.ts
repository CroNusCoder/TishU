import type { HealthResponse, StatusResponse } from "@tishu/shared";
import { eq } from "drizzle-orm";
import type { Context } from "hono";
import { lastCronRun } from "../cron";
import { getDb } from "../db/client";
import { statusNote } from "../db/schema";
import { describeError } from "../lib/http";
import { log } from "../lib/log";
import { isReadOnly } from "../lib/read-only";
import { CRON_LATE_MS } from "../monitor/config";
import type { AppEnv } from "../types";

/** The one status note's id: there is only ever one. */
export const STATUS_NOTE_ID = "current";

/**
 * Step 5.08: `GET /api/health`, for an outside uptime checker. 200 when the database and file storage answer and the
 * cron isn't late, 503 otherwise, so the checker needs only the status code. It reads one row and asks the files
 * bucket about one key that doesn't exist: no content, nothing written.
 */
export async function health(c: Context<AppEnv>) {
  const now = Date.now();
  let database: HealthResponse["database"] = "ok";
  let lastCronAt: number | null = null;
  try {
    lastCronAt = await lastCronRun(getDb(c.env));
  } catch (error) {
    database = "down";
    log.error("Health: database down", { cause: describeError(error as Error) });
  }
  let storage: HealthResponse["storage"] = "ok";
  try {
    await c.env.FILES.head("health-check");
  } catch (error) {
    storage = "down";
    log.error("Health: storage down", { cause: describeError(error as Error) });
  }
  const cron: HealthResponse["cron"] = isReadOnly(c.env)
    ? "paused"
    : lastCronAt === null
      ? "unknown"
      : now - lastCronAt > CRON_LATE_MS
        ? "late"
        : "ok";
  const ok = database === "ok" && storage === "ok" && cron !== "late";
  return c.json<HealthResponse>({ ok, database, storage, cron, lastCronAt }, ok ? 200 : 503);
}

/** Step 5.08: `GET /api/status`, the note everyone sees, for the app's banner. Public: it's meant for everyone. */
export async function status(c: Context<AppEnv>) {
  const [row] = await getDb(c.env)
    .select({
      message: statusNote.message,
      level: statusNote.level,
      updatedAt: statusNote.updatedAt,
    })
    .from(statusNote)
    .where(eq(statusNote.id, STATUS_NOTE_ID));
  return c.json<StatusResponse>({ note: row ?? null });
}
