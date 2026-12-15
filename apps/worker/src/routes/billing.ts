import type { BillingLinkResponse, BillingResponse } from "@tishu/shared";
import { type Context, Hono } from "hono";
import { billingFor, billingTeam, receivePaddleEvent } from "../billing/apply";
import { billingConfig } from "../billing/config";
import {
  BillingProviderError,
  createCheckout,
  createPortalLink,
  paddleEventSchema,
  verifyPaddleSignature,
} from "../billing/paddle";
import { requireCan } from "../auth/permissions";
import { getDb } from "../db/client";
import { apiError } from "../lib/http";
import { log } from "../lib/log";
import type { AppEnv } from "../types";

// Step 5.05: paying for a plan. The owner's three routes, and the webhook nobody signs in for: the provider's
// signature is its proof, so it skips the origin check and is rate limited by IP like every public route.

export const BILLING_WEBHOOK_PATH = "/api/billing/webhook";
export const isBillingPublic = (path: string) => path === BILLING_WEBHOOK_PATH;

export const billing = new Hono<AppEnv>();

billing.post("/webhook", async (c) => {
  const config = billingConfig(c.env);
  if (!config) throw apiError(404, "not_found");
  const body = await c.req.text();
  const now = Date.now();
  if (
    !(await verifyPaddleSignature(
      config.webhookSecret,
      c.req.header("paddle-signature"),
      body,
      now,
    ))
  ) {
    throw apiError(401, "bad_signature");
  }
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw apiError(400, "bad_json");
  }
  const event = paddleEventSchema.safeParse(json);
  if (!event.success) throw apiError(400, "bad_request");
  const result = await receivePaddleEvent(getDb(c.env), config, event.data, body, now);
  return c.json({ ok: true, duplicate: result.duplicate });
});

const ownTeam = async (c: Context<AppEnv>) => {
  const row = await billingTeam(getDb(c.env), c.var.auth.team.id);
  if (!row) throw apiError(404, "not_found");
  return row;
};

billing.get("/", requireCan("manage_billing"), async (c) => {
  return c.json<BillingResponse>(billingFor(await ownTeam(c), billingConfig(c.env), Date.now()));
});

/** A checkout for the Team plan. Only for a team on the free plan with no subscription running. */
billing.post("/checkout", requireCan("manage_billing"), async (c) => {
  const config = billingConfig(c.env);
  if (!config) throw apiError(409, "billing_off");
  const row = await ownTeam(c);
  if (!billingFor(row, config, Date.now()).canUpgrade) throw apiError(409, "billing_already_paid");
  try {
    const url = await createCheckout(config, { id: row.id, customerId: row.billingCustomerId });
    log.info("Checkout started", { mode: config.mode });
    return c.json<BillingLinkResponse>({ url });
  } catch (error) {
    if (error instanceof BillingProviderError) throw apiError(503, "billing_provider_error");
    throw error;
  }
});

/** The provider's page for the card, invoices and receipts, and cancelling. */
billing.post("/portal", requireCan("manage_billing"), async (c) => {
  const config = billingConfig(c.env);
  if (!config) throw apiError(409, "billing_off");
  const row = await ownTeam(c);
  if (!row.billingCustomerId) throw apiError(409, "billing_no_customer");
  try {
    const url = await createPortalLink(config, row.billingCustomerId, row.billingSubscriptionId);
    return c.json<BillingLinkResponse>({ url });
  } catch (error) {
    if (error instanceof BillingProviderError) throw apiError(503, "billing_provider_error");
    throw error;
  }
});
