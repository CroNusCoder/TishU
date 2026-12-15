import { z } from "zod";
import { log } from "../lib/log";
import type { BillingConfig } from "./config";

/**
 * Step 5.05: Paddle Billing. Three calls out (a checkout for the Team plan, a link to the customer portal) and one in
 * (signed webhooks). Card details are typed on Paddle's own checkout, never on a TishU page.
 *
 * Webhook signatures: the `Paddle-Signature` header is `ts=<unix seconds>;h1=<hex>`, where h1 is HMAC-SHA256 of
 * `<ts>:<raw body>` under the endpoint's secret. There can be more than one h1 while a secret is being rotated.
 */

/** Paddle suggests 5 seconds. A little more allows for a slow first byte; a repeat is harmless anyway. */
export const PADDLE_TOLERANCE_MS = 30 * 1000;

const encoder = new TextEncoder();

function toHex(bytes: ArrayBuffer) {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Compares without stopping at the first difference, so timing says nothing about the right signature. */
function sameText(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function signPaddle(secret: string, timestamp: string, body: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return toHex(await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}:${body}`)));
}

export async function verifyPaddleSignature(
  secret: string,
  header: string | undefined,
  body: string,
  now: number,
): Promise<boolean> {
  if (!secret || !header || header.length > 1024) return false;
  let timestamp: string | null = null;
  const given: string[] = [];
  for (const part of header.split(";")) {
    const [name, value] = part.split("=", 2).map((s) => s.trim());
    if (!value) continue;
    if (name === "ts") timestamp = value;
    else if (name === "h1" && /^[0-9a-f]{64}$/i.test(value)) given.push(value.toLowerCase());
  }
  if (!timestamp || !/^\d{1,12}$/.test(timestamp) || given.length === 0) return false;
  if (Math.abs(now - Number(timestamp) * 1000) > PADDLE_TOLERANCE_MS) return false;
  const expected = await signPaddle(secret, timestamp, body);
  // Check every one, not stopping at the first match.
  return given.map((value) => sameText(value, expected)).includes(true);
}

/** What TishU reads from a subscription. Paddle sends far more; the rest is kept in billing_events as received. */
const periodSchema = z.object({ starts_at: z.string(), ends_at: z.string() });
export const paddleSubscriptionSchema = z.object({
  id: z.string().regex(/^sub_[a-z0-9]{26}$/),
  status: z.enum(["trialing", "active", "past_due", "paused", "canceled"]),
  customer_id: z.string().regex(/^ctm_[a-z0-9]{26}$/),
  custom_data: z.record(z.string(), z.unknown()).nullish(),
  items: z.array(z.object({ price: z.object({ id: z.string() }) })).default([]),
  current_billing_period: periodSchema.nullish(),
  scheduled_change: z
    .object({ action: z.enum(["cancel", "pause", "resume"]), effective_at: z.string() })
    .nullish(),
  canceled_at: z.string().nullish(),
  paused_at: z.string().nullish(),
});
export type PaddleSubscription = z.infer<typeof paddleSubscriptionSchema>;

export const paddleEventSchema = z.object({
  event_id: z.string().min(1).max(64),
  event_type: z.string().min(1).max(64),
  occurred_at: z.string().datetime({ offset: true }),
  data: z.unknown(),
});
export type PaddleEvent = z.infer<typeof paddleEventSchema>;

export class BillingProviderError extends Error {}

async function call(config: BillingConfig, path: string, body: unknown): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`${config.apiUrl}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new BillingProviderError("unreachable");
  }
  if (!res.ok) {
    // Paddle's error code is safe to log; its message can echo what was sent, so it stays out.
    const code = await res
      .json()
      .then((json: unknown) =>
        typeof json === "object" && json && "error" in json
          ? String((json.error as { code?: unknown }).code ?? "")
          : "",
      )
      .catch(() => "");
    log.warn("Paddle refused a request", {
      path: path.split("/")[1] ?? "",
      status: res.status,
      code,
    });
    throw new BillingProviderError(`status ${res.status}`);
  }
  return res.json().catch(() => {
    throw new BillingProviderError("bad json");
  });
}

const transactionResponseSchema = z.object({
  data: z.object({ id: z.string(), checkout: z.object({ url: z.string().nullable() }).nullable() }),
});

/**
 * A checkout for the Team plan, tied to the team by `custom_data`. Paddle returns a link to TishU's own checkout
 * page (`?_ptxn=`), where its script opens the payment form. The link is checked before it is handed out.
 */
export async function createCheckout(
  config: BillingConfig,
  team: { id: string; customerId: string | null },
): Promise<string> {
  const json = await call(config, "/transactions", {
    items: [{ price_id: config.teamPriceId, quantity: 1 }],
    custom_data: { team_id: team.id },
    ...(team.customerId ? { customer_id: team.customerId } : {}),
    collection_mode: "automatic",
    checkout: { url: `${config.payOrigin}/pay` },
  });
  const parsed = transactionResponseSchema.safeParse(json);
  const url = parsed.success ? parsed.data.data.checkout?.url : null;
  if (!url || !isOwnCheckoutLink(url, config)) throw new BillingProviderError("checkout link");
  return url;
}

export function isOwnCheckoutLink(url: string, config: BillingConfig) {
  try {
    const parsed = new URL(url);
    return (
      parsed.origin === config.payOrigin &&
      parsed.pathname === "/pay" &&
      /^txn_[a-z0-9]{26}$/.test(parsed.searchParams.get("_ptxn") ?? "")
    );
  } catch {
    return false;
  }
}

const portalResponseSchema = z.object({
  data: z.object({ urls: z.object({ general: z.object({ overview: z.string() }) }) }),
});

/** Paddle's customer portal: the card, invoices and receipts, and cancelling. Its link works for a short while only. */
export async function createPortalLink(
  config: BillingConfig,
  customerId: string,
  subscriptionId: string | null,
): Promise<string> {
  if (!/^ctm_[a-z0-9]{26}$/.test(customerId)) throw new BillingProviderError("customer id");
  const json = await call(config, `/customers/${customerId}/portal-sessions`, {
    ...(subscriptionId ? { subscription_ids: [subscriptionId] } : {}),
  });
  const parsed = portalResponseSchema.safeParse(json);
  const url = parsed.success ? parsed.data.data.urls.general.overview : null;
  if (!url || !isPaddleLink(url)) throw new BillingProviderError("portal link");
  return url;
}

/** An https link on paddle.com or one of its subdomains. */
export function isPaddleLink(url: string) {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      (parsed.hostname === "paddle.com" || parsed.hostname.endsWith(".paddle.com"))
    );
  } catch {
    return false;
  }
}
