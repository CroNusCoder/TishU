import { z } from "zod";
import { MAP_HISTORY_DAYS } from "./map-history";

/**
 * Step 5.04: what each plan allows. The table lives in code, so no team can edit it; the operator grants a plan with
 * `pnpm admin:grant-plan` (and, from step 5.05, payment does). These numbers are proposals for the owner to choose
 * from (docs/plans/5.04.md); prices are set at the payment provider, never here.
 *
 * Reaching a limit never deletes or hides what a team already has: it only stops adding more of it.
 */

export const PLAN_IDS = ["free", "team"] as const;
export const planIdSchema = z.enum(PLAN_IDS);
export type PlanId = (typeof PLAN_IDS)[number];

export const LIMIT_KEYS = [
  "members",
  "guests",
  "storageBytes",
  "aiMonthlyMicros",
  "shareLinks",
  "mapHistoryDays",
] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];
export type PlanLimits = Record<LimitKey, number>;

const GB = 1024 * 1024 * 1024;
const USD = 1_000_000;

export const PLANS: Record<PlanId, { label: string; limits: PlanLimits }> = {
  free: {
    label: "Free",
    limits: {
      members: 5,
      guests: 3,
      storageBytes: 1 * GB,
      aiMonthlyMicros: 1 * USD,
      shareLinks: 5,
      mapHistoryDays: 30,
    },
  },
  team: {
    label: "Team",
    limits: {
      members: 15,
      guests: 30,
      storageBytes: 25 * GB,
      aiMonthlyMicros: 15 * USD,
      shareLinks: 200,
      mapHistoryDays: MAP_HISTORY_DAYS,
    },
  },
};

export const LIMIT_LABELS: Record<LimitKey, string> = {
  members: "Members",
  guests: "Guests",
  storageBytes: "File storage",
  aiMonthlyMicros: "AI this month",
  shareLinks: "Share links",
  mapHistoryDays: "Map history",
};

/** A plan stored on a team, as it reads today: a broken value or a plan past its end date is the free plan. */
export function planInForce(plan: unknown, planUntil: number | null, now: number): PlanId {
  const parsed = planIdSchema.safeParse(plan);
  if (!parsed.success) return "free";
  if (parsed.data !== "free" && planUntil !== null && planUntil <= now) return "free";
  return parsed.data;
}

export function limitsFor(plan: PlanId): PlanLimits {
  return PLANS[plan].limits;
}

/** The plan after this one, for "what the next plan gives". None after the biggest. */
export function nextPlan(plan: PlanId): PlanId | null {
  const index = PLAN_IDS.indexOf(plan);
  return PLAN_IDS[index + 1] ?? null;
}

/** "1.2 GB", "340 MB", "$0.42", "30 days": a limit or a use, in plain words. */
export function formatLimit(key: LimitKey, value: number): string {
  switch (key) {
    case "storageBytes": {
      if (value >= GB) return `${(value / GB).toFixed(value % GB === 0 ? 0 : 1)} GB`;
      const mb = value / (1024 * 1024);
      return `${mb >= 10 || mb === 0 ? Math.round(mb) : mb.toFixed(1)} MB`;
    }
    case "aiMonthlyMicros":
      return `$${(value / USD).toFixed(2)}`;
    case "mapHistoryDays":
      return `${value} ${value === 1 ? "day" : "days"}`;
    default:
      return String(value);
  }
}

const usageRowSchema = z.object({
  key: z.enum(LIMIT_KEYS),
  /** Null where there is nothing to count (how far back the map goes). */
  used: z.number().int().nonnegative().nullable(),
  limit: z.number().int().nonnegative(),
  /** The same limit on the next plan; null when there is no bigger plan. */
  next: z.number().int().nonnegative().nullable(),
});
export type UsageRow = z.infer<typeof usageRowSchema>;

export const usageResponseSchema = z.object({
  plan: planIdSchema,
  /** The plan stored on the team, which differs from `plan` once it has run out. */
  stored: planIdSchema,
  planUntil: z.number().int().nullable(),
  expired: z.boolean(),
  next: planIdSchema.nullable(),
  limits: z.array(usageRowSchema),
});
export type UsageResponse = z.infer<typeof usageResponseSchema>;

/** Every limit-reached error code, so the UI can offer the Usage page beside it. */
export const PLAN_LIMIT_ERRORS = [
  "plan_limit_members",
  "plan_limit_guests",
  "plan_limit_storage",
  "plan_limit_ai",
  "plan_limit_share_links",
  "plan_limit_history",
] as const;
