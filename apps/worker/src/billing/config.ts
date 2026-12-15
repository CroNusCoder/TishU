import type { BillingMode } from "@tishu/shared";
import { readOrigin } from "../email/config";
import { log } from "../lib/log";

/**
 * Step 5.05: the payment settings for one environment, read from its variables and two secrets. Billing is off unless
 * every piece is there; the owner then sees no Upgrade button and the webhook answers 404. The provider is Paddle
 * (docs/plans/5.05.md says why); the rest of TishU only sees `BillingConfig` and lib/billing.
 *
 * Test mode everywhere but production, live mode only in production: any other pairing keeps billing off, so a
 * staging deploy can never take real money and production can never pretend to.
 */

export interface BillingConfig {
  provider: "paddle";
  mode: BillingMode;
  /** The provider's API. Only tests change it. */
  apiUrl: string;
  apiKey: string;
  webhookSecret: string;
  /** Paddle.js's client-side token ("test_…" or "live_…"). Public by design: it only opens checkouts. */
  clientToken: string;
  /** The provider's price id for the Team plan. */
  teamPriceId: string;
  /** Where the web app is served, for the way back after paying. */
  appOrigin: string;
  /** The separate hostname that serves only the checkout page, so the provider's script never runs on the app's. */
  payOrigin: string;
}

export interface BillingEnv {
  ENVIRONMENT?: string;
  BILLING_PROVIDER?: string;
  /** "sandbox" or "live". */
  PADDLE_ENV?: string;
  PADDLE_API_URL?: string;
  PADDLE_API_KEY?: string;
  PADDLE_WEBHOOK_SECRET?: string;
  PADDLE_CLIENT_TOKEN?: string;
  PADDLE_PRICE_TEAM?: string;
  APP_ORIGIN?: string;
  BILLING_PAY_ORIGIN?: string;
}

const PADDLE_API = { test: "https://sandbox-api.paddle.com", live: "https://api.paddle.com" };

/** The mode this environment may use, or null when the pairing is wrong. */
export function billingMode(environment: string | undefined, paddleEnv: string | undefined) {
  const wanted = paddleEnv?.trim();
  if (environment === "production") return wanted === "live" ? "live" : null;
  return wanted === "sandbox" ? "test" : null;
}

const filled = (value: string | undefined) => {
  const text = value?.trim();
  return text ? text : null;
};

export function billingConfig(env: BillingEnv): BillingConfig | null {
  if (env.BILLING_PROVIDER?.trim() !== "paddle") return null;
  const mode = billingMode(env.ENVIRONMENT, env.PADDLE_ENV);
  if (!mode) {
    log.warn("Billing is off: PADDLE_ENV doesn't suit this environment", {
      environment: env.ENVIRONMENT ?? null,
    });
    return null;
  }
  const apiKey = filled(env.PADDLE_API_KEY);
  const webhookSecret = filled(env.PADDLE_WEBHOOK_SECRET);
  const clientToken = filled(env.PADDLE_CLIENT_TOKEN);
  const teamPriceId = filled(env.PADDLE_PRICE_TEAM);
  const appOrigin = readOrigin(env.APP_ORIGIN);
  const payOrigin = readOrigin(env.BILLING_PAY_ORIGIN);
  if (!apiKey || !webhookSecret || !clientToken || !teamPriceId || !appOrigin || !payOrigin) {
    return null;
  }
  // A live token in test mode, or the other way round, opens the wrong account's checkout.
  if (!clientToken.startsWith(mode === "live" ? "live_" : "test_")) {
    log.warn("Billing is off: the client token is for the other mode", { mode });
    return null;
  }
  // The checkout page must be its own origin: the provider's script would otherwise run beside the session cookie.
  if (payOrigin === appOrigin) {
    log.warn("Billing is off: BILLING_PAY_ORIGIN must differ from APP_ORIGIN", {});
    return null;
  }
  const apiUrl = (mode === "test" && readOrigin(env.PADDLE_API_URL)) || PADDLE_API[mode];
  return {
    provider: "paddle",
    mode,
    apiUrl,
    apiKey,
    webhookSecret,
    clientToken,
    teamPriceId,
    appOrigin,
    payOrigin,
  };
}

/** True for the checkout page's hostname, when billing is set up. Nothing else is served there. */
export function isPayHost(url: URL, env: BillingEnv) {
  // The cheap test first: this runs on every request, and billingConfig logs when the settings are wrong.
  if (readOrigin(env.BILLING_PAY_ORIGIN) !== url.origin) return false;
  const config = billingConfig(env);
  return config !== null && url.origin === config.payOrigin;
}
