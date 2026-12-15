import { z } from "zod";

/**
 * Step 5.05: paying for a plan. The owner pays on the provider's own pages; card details never reach TishU. The
 * provider tells the worker what happened through signed webhooks, and the team's plan follows from those alone.
 */

/** Where a team's subscription stands. "none": it has never paid. Mirrors the provider's own words. */
export const BILLING_STATUSES = [
  "none",
  "trialing",
  "active",
  "past_due",
  "paused",
  "canceled",
] as const;
export const billingStatusSchema = z.enum(BILLING_STATUSES);
export type BillingStatus = (typeof BILLING_STATUSES)[number];

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * After a renewal payment fails, the team keeps its paid plan this long while the provider retries the card and the
 * owner sees a banner. After that it has the free plan's limits. Nothing is deleted either way.
 */
export const BILLING_GRACE_DAYS = 14;
export const BILLING_GRACE_MS = BILLING_GRACE_DAYS * DAY_MS;

/**
 * A paid period's plan lasts this much past the period's end, so a renewal webhook that arrives a little late never
 * drops a paying team to the free plan for an hour.
 */
export const BILLING_RENEWAL_SLACK_MS = 3 * DAY_MS;

/** "test" on staging and every developer's machine, "live" only in production. */
export const billingModeSchema = z.enum(["test", "live"]);
export type BillingMode = z.infer<typeof billingModeSchema>;

export const billingResponseSchema = z.object({
  /** False until the operator has set up payment for this deployment. The buttons hide then. */
  enabled: z.boolean(),
  mode: billingModeSchema.nullable(),
  status: billingStatusSchema,
  /** When the current paid period ends and the next payment is due, UTC ms. */
  renewsAt: z.number().nullable(),
  /** Set when the owner has asked to stop: the plan runs to this moment and then ends. */
  cancelsAt: z.number().nullable(),
  /** Set while a failed payment is being retried: the paid plan's limits last until this moment. */
  graceUntil: z.number().nullable(),
  /** Upgrade starts a new subscription; offered only when the team has none running. */
  canUpgrade: z.boolean(),
  /** The provider's page for the card, invoices and receipts, and cancelling. Needs a past payment. */
  canManage: z.boolean(),
});
export type BillingResponse = z.infer<typeof billingResponseSchema>;

/** Where to send the owner. The worker checks the address before handing it out; the page checks it again. */
export const billingLinkResponseSchema = z.object({
  url: z
    .string()
    .url()
    .refine((value) => value.startsWith("https://"), "Must be https"),
});
export type BillingLinkResponse = z.infer<typeof billingLinkResponseSchema>;

/** For an owner, what the banner shows while a payment is being retried. Null for everyone else. */
export const billingWarningSchema = z.object({ graceUntil: z.number() }).nullable();
export type BillingWarning = z.infer<typeof billingWarningSchema>;

export const BILLING_ERRORS = [
  "billing_off",
  "billing_already_paid",
  "billing_no_customer",
  "billing_provider_error",
] as const;
