import { ALERT_TITLES, type AlertName } from "@tishu/shared";
import { eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { monitorAlerts } from "../db/schema";
import type { Message } from "../email/messages";
import { type Mailer, sendEmail } from "../email/send";
import { describeError } from "../lib/http";
import { log } from "../lib/log";
import type { CheckResult } from "./checks";
import { alertEmails, alertWebhook, type MonitorEnv, REPEAT_MS } from "./config";

/** Each alert's section in docs/runbook.md, so a message says where to look. */
export const RUNBOOK_ANCHORS: Record<AlertName, string> = {
  errors: "alert-server-errors",
  cron_stopped: "alert-scheduled-jobs-stopped",
  requests: "alert-near-a-daily-limit",
  d1_reads: "alert-near-a-daily-limit",
  d1_writes: "alert-near-a-daily-limit",
  d1_storage: "alert-database-size",
  r2_storage: "alert-file-storage",
  backups: "alert-backup-didnt-run",
  ai_spend: "alert-ai-spend",
  email_bounces: "alert-email-bounces",
};

export type AlertEvent = "started" | "still" | "stopped";

export interface AlertDelivery {
  db: Db;
  env: MonitorEnv & { ENVIRONMENT: string };
  mailer: Mailer | null;
  fetchFn?: typeof fetch;
}

const WEBHOOK_TIMEOUT_MS = 5000;

export function alertText(environment: string, event: AlertEvent, result: CheckResult) {
  const title = ALERT_TITLES[result.name];
  const subject =
    event === "stopped"
      ? `[TishU ${environment}] Resolved: ${title}`
      : event === "still"
        ? `[TishU ${environment}] Still happening: ${title}`
        : `[TishU ${environment}] ${title}`;
  const where = `What to do: docs/runbook.md#${RUNBOOK_ANCHORS[result.name]}`;
  return { subject, lines: [result.detail, where] };
}

/** Sends one alert everywhere it's set to go. Never throws: an alert that can't be sent is still in the logs. */
export async function deliver(
  delivery: AlertDelivery,
  event: AlertEvent,
  result: CheckResult,
  now: number,
) {
  const { env } = delivery;
  const { subject, lines } = alertText(env.ENVIRONMENT, event, result);
  // Workers Logs always gets it, so an alert is never lost when no channel is set up.
  (event === "stopped" ? log.info : log.error)("Alert", { alert: result.name, event });

  const webhook = alertWebhook(env);
  if (webhook) {
    const text = [subject, ...lines].join("\n");
    try {
      const res = await (delivery.fetchFn ?? fetch)(webhook, {
        method: "POST",
        headers: { "content-type": "application/json" },
        // `text` for Slack and Google Chat, `content` for Discord.
        body: JSON.stringify({ text, content: text }),
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      });
      if (!res.ok) log.warn("Alert webhook refused", { alert: result.name, status: res.status });
    } catch (error) {
      log.warn("Alert webhook failed", {
        alert: result.name,
        cause: describeError(error as Error),
      });
    }
  }

  const to = alertEmails(env);
  if (to.length > 0) {
    if (!delivery.mailer) {
      log.warn("Alert not emailed", { alert: result.name, reason: "email_not_set_up" });
    } else {
      const message: Message = { subject, blocks: lines };
      for (const address of to) {
        await sendEmail(
          delivery.db,
          delivery.mailer.config,
          delivery.mailer.sender,
          { teamId: null, memberId: null, to: address, kind: "alert", message },
          now,
        );
      }
    }
  }
}

/**
 * Compares each check with the alert's last state: an alert is sent when it starts, again every 12 hours while it
 * lasts, and once more when it stops. A check that couldn't run this time (null) leaves its alert as it was.
 */
export async function applyResults(delivery: AlertDelivery, results: CheckResult[], now: number) {
  const { db } = delivery;
  const sent: { name: AlertName; event: AlertEvent }[] = [];
  for (const result of results) {
    const [row] = await db.select().from(monitorAlerts).where(eq(monitorAlerts.name, result.name));
    const wasFiring = row?.firing ?? false;
    let event: AlertEvent | null = null;
    if (result.firing && !wasFiring) event = "started";
    else if (result.firing && now - (row?.lastSentAt ?? 0) >= REPEAT_MS) event = "still";
    else if (!result.firing && wasFiring) event = "stopped";

    const values = {
      name: result.name,
      firing: result.firing,
      since: result.firing === wasFiring && row ? row.since : now,
      lastSentAt: event ? now : (row?.lastSentAt ?? null),
      detail: result.detail,
    };
    await db
      .insert(monitorAlerts)
      .values(values)
      .onConflictDoUpdate({ target: monitorAlerts.name, set: values });
    if (event) {
      await deliver(delivery, event, result, now);
      sent.push({ name: result.name, event });
    }
  }
  return sent;
}
