import {
  BILLING_GRACE_MS,
  BILLING_RENEWAL_SLACK_MS,
  type BillingResponse,
  type BillingWarning,
  planInForce,
} from "@tishu/shared";
import { and, eq, isNull, lte, or } from "drizzle-orm";
import { ulid } from "ulid";
import type { Db } from "../db/client";
import { billingEvents, teams } from "../db/schema";
import { log } from "../lib/log";
import type { BillingConfig } from "./config";
import { type PaddleEvent, type PaddleSubscription, paddleSubscriptionSchema } from "./paddle";

/**
 * Step 5.05: what a payment webhook does to a team. The team's plan follows the provider's word alone: paying sets
 * the Team plan until the paid period ends (plus a little slack for a late renewal), a failed renewal keeps it for the
 * grace period while the owner sees a banner, and a cancellation or pause drops the team to the free plan's limits.
 * Nothing a team has is ever deleted: the limits only stop new things being added (step 5.04).
 */

const RUNNING = ["trialing", "active", "past_due"] as const;
type Status = typeof teams.$inferSelect.billingStatus;
const isRunning = (status: Status) =>
  status !== null && (RUNNING as readonly string[]).includes(status);

/** Paddle can't renew without a period, but if one is ever missing the plan still ends rather than lasting forever. */
const FALLBACK_PERIOD_MS = 31 * 24 * 60 * 60 * 1000;

export type TeamBilling = Pick<
  typeof teams.$inferSelect,
  | "id"
  | "plan"
  | "planUntil"
  | "billingStatus"
  | "billingCustomerId"
  | "billingSubscriptionId"
  | "billingRenewsAt"
  | "billingCancelsAt"
  | "billingGraceUntil"
  | "billingEventAt"
>;

export type Outcome = typeof billingEvents.$inferInsert.outcome;
type Patch = Partial<Omit<TeamBilling, "id">>;

const when = (value: string | null | undefined) => {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
};

/** What one subscription event does to one team. Pure, so each case is tested on its own. */
export function decide(
  sub: PaddleSubscription,
  team: TeamBilling,
  occurredAt: number,
  teamPriceId: string,
): { outcome: Outcome; patch: Patch | null } {
  if (team.billingEventAt !== null && occurredAt < team.billingEventAt) {
    return { outcome: "stale", patch: null };
  }
  // The owner paid twice: the second subscription mustn't take over, or cancelling it would end the first. The
  // operator refunds it from the provider's dashboard.
  if (
    team.billingSubscriptionId !== null &&
    team.billingSubscriptionId !== sub.id &&
    isRunning(team.billingStatus)
  ) {
    return { outcome: "other_subscription", patch: null };
  }
  if (!sub.items.some((item) => item.price.id === teamPriceId)) {
    return { outcome: "unknown_price", patch: null };
  }

  const base = {
    billingStatus: sub.status,
    billingCustomerId: sub.customer_id,
    billingSubscriptionId: sub.id,
    billingEventAt: occurredAt,
  } satisfies Patch;
  const periodEnd = when(sub.current_billing_period?.ends_at);
  const cancelsAt =
    sub.scheduled_change?.action === "cancel" ? when(sub.scheduled_change.effective_at) : null;

  switch (sub.status) {
    case "trialing":
    case "active": {
      const end = periodEnd ?? occurredAt + FALLBACK_PERIOD_MS;
      return {
        outcome: "applied",
        patch: {
          ...base,
          plan: "team",
          planUntil: end + BILLING_RENEWAL_SLACK_MS,
          billingRenewsAt: periodEnd,
          billingCancelsAt: cancelsAt,
          billingGraceUntil: null,
        },
      };
    }
    case "past_due": {
      // The grace starts at the first failure and isn't pushed back by the retries that follow.
      const graceUntil =
        team.billingStatus === "past_due" && team.billingGraceUntil !== null
          ? team.billingGraceUntil
          : occurredAt + BILLING_GRACE_MS;
      return {
        outcome: "applied",
        patch: {
          ...base,
          plan: "team",
          planUntil: graceUntil,
          billingRenewsAt: periodEnd,
          billingCancelsAt: cancelsAt,
          billingGraceUntil: graceUntil,
        },
      };
    }
    case "paused":
    case "canceled":
      return {
        outcome: "applied",
        patch: {
          ...base,
          plan: "free",
          planUntil: null,
          billingRenewsAt: null,
          billingCancelsAt: null,
          billingGraceUntil: null,
        },
      };
  }
}

const teamBillingColumns = {
  id: teams.id,
  plan: teams.plan,
  planUntil: teams.planUntil,
  billingStatus: teams.billingStatus,
  billingCustomerId: teams.billingCustomerId,
  billingSubscriptionId: teams.billingSubscriptionId,
  billingRenewsAt: teams.billingRenewsAt,
  billingCancelsAt: teams.billingCancelsAt,
  billingGraceUntil: teams.billingGraceUntil,
  billingEventAt: teams.billingEventAt,
};

async function teamById(db: Db, id: string) {
  const [row] = await db.select(teamBillingColumns).from(teams).where(eq(teams.id, id));
  return row ?? null;
}

/** The team a subscription belongs to: the one already holding it, or the one named when the checkout was made. */
async function teamForSubscription(db: Db, sub: PaddleSubscription) {
  const [held] = await db
    .select(teamBillingColumns)
    .from(teams)
    .where(eq(teams.billingSubscriptionId, sub.id));
  if (held) return held;
  const named = sub.custom_data?.team_id;
  return typeof named === "string" && named.length <= 64 ? teamById(db, named) : null;
}

/** For any other event (a transaction, say), the team it is about, when it says, so the record can be found. */
async function teamMentioned(db: Db, data: unknown) {
  if (typeof data !== "object" || data === null) return null;
  const record = data as { subscription_id?: unknown; custom_data?: { team_id?: unknown } | null };
  if (typeof record.subscription_id === "string") {
    const [row] = await db
      .select({ id: teams.id })
      .from(teams)
      .where(eq(teams.billingSubscriptionId, record.subscription_id));
    if (row) return row.id;
  }
  const named = record.custom_data?.team_id;
  if (typeof named === "string" && named.length <= 64)
    return (await teamById(db, named))?.id ?? null;
  return null;
}

const isUniqueViolation = (error: unknown) =>
  error instanceof Error &&
  /UNIQUE constraint failed/i.test(`${error.message} ${String(error.cause ?? "")}`);

/**
 * Records a verified event and applies it, once. The record and the team's change are one batch, so either both
 * happen or neither does and the provider's retry tries again. A repeat is acknowledged and changes nothing.
 */
export async function receivePaddleEvent(
  db: Db,
  config: BillingConfig,
  event: PaddleEvent,
  payload: string,
  now: number,
): Promise<{ duplicate: boolean; outcome: Outcome | null }> {
  const [seen] = await db
    .select({ id: billingEvents.id })
    .from(billingEvents)
    .where(and(eq(billingEvents.provider, "paddle"), eq(billingEvents.eventId, event.event_id)));
  if (seen) return { duplicate: true, outcome: null };

  const occurredAt = Date.parse(event.occurred_at);
  let teamId: string | null = null;
  let outcome: Outcome = "recorded";
  let patch: Patch | null = null;

  if (event.event_type.startsWith("subscription.")) {
    const sub = paddleSubscriptionSchema.safeParse(event.data);
    if (!sub.success) {
      log.warn("Billing event not understood", { type: event.event_type });
    } else {
      const team = await teamForSubscription(db, sub.data);
      if (!team) {
        outcome = "no_team";
      } else {
        teamId = team.id;
        ({ outcome, patch } = decide(sub.data, team, occurredAt, config.teamPriceId));
      }
    }
  } else {
    teamId = await teamMentioned(db, event.data);
  }

  const record = db.insert(billingEvents).values({
    id: ulid(now),
    provider: "paddle",
    eventId: event.event_id,
    type: event.event_type,
    teamId,
    occurredAt,
    receivedAt: now,
    outcome,
    payload,
  });
  try {
    if (patch && teamId) {
      await db.batch([
        record,
        db
          .update(teams)
          .set({ ...patch, changedAt: now })
          .where(
            and(
              eq(teams.id, teamId),
              or(isNull(teams.billingEventAt), lte(teams.billingEventAt, occurredAt)),
            ),
          ),
      ]);
    } else {
      await record;
    }
  } catch (error) {
    // The same event, delivered twice at once: the other delivery recorded and applied it.
    if (isUniqueViolation(error)) return { duplicate: true, outcome: null };
    throw error;
  }
  if (outcome !== "applied" && outcome !== "recorded") {
    log.warn("Billing event not applied", { type: event.event_type, outcome });
  } else {
    log.info("Billing event received", { type: event.event_type, outcome });
  }
  return { duplicate: false, outcome };
}

/** The owner's view of the team's billing. */
export function billingFor(
  row: TeamBilling,
  config: BillingConfig | null,
  now: number,
): BillingResponse {
  const status = row.billingStatus ?? "none";
  const enabled = config !== null;
  // A team on a plan the operator granted doesn't need to pay for it; one already paying uses the portal instead.
  const onFree = planInForce(row.plan, row.planUntil, now) === "free";
  return {
    enabled,
    mode: config?.mode ?? null,
    status,
    renewsAt: isRunning(row.billingStatus) ? row.billingRenewsAt : null,
    cancelsAt: isRunning(row.billingStatus) ? row.billingCancelsAt : null,
    graceUntil: status === "past_due" ? row.billingGraceUntil : null,
    canUpgrade: enabled && !isRunning(row.billingStatus) && onFree,
    canManage: enabled && row.billingCustomerId !== null,
  };
}

/** The banner's facts, for an owner whose team's renewal payment failed and is still in its grace period. */
export function billingWarningFor(
  row: { billingStatus: string | null; billingGraceUntil: number | null },
  now: number,
): BillingWarning {
  if (row.billingStatus !== "past_due" || row.billingGraceUntil === null) return null;
  return row.billingGraceUntil > now ? { graceUntil: row.billingGraceUntil } : null;
}

export { teamById as billingTeam };
