import { deviceLabel } from "../lib/device-label";
import { Hono } from "hono";
import { z } from "zod";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import {
  appOrigin,
  decodeFlow,
  encodeFlow,
  FLOW_MAX_AGE_S,
  pkceChallenge,
  randomValue,
  safeReturnTo,
} from "../auth/google";
import {
  exchangeMicrosoftCode,
  fakeMicrosoftCodeFor,
  microsoftAuthorizationUrl,
  microsoftConfig,
  MicrosoftSignInError,
  MS_CALLBACK_PATH as CALLBACK_PATH,
  CONSUMER_TENANT,
  MS_FAKE_ISSUER_PREFIX,
  MS_FLOW_COOKIE as FLOW_COOKIE,
  MS_FLOW_COOKIE_PATH as FLOW_COOKIE_PATH,
  verifyMicrosoftClaims,
} from "../auth/microsoft";
import { finishSignIn, signInPage } from "../auth/finish";
import { signInWithIdentity } from "../auth/signin";
import { giveBackAttempts, takeAttempt, type ThrottleRule } from "../auth/throttle";
import { getDb } from "../db/client";
import { log } from "../lib/log";
import { runtimeFor } from "../notify";
import type { AppEnv } from "../types";

const MINUTE_MS = 60 * 1000;

/** Failed sign-ins from one address. A success gives its attempt back. */
const callbackRule = (ip: string): ThrottleRule => ({
  key: `microsoft:ip:${ip}`,
  limit: 20,
  windowMs: 15 * MINUTE_MS,
});

/** What Microsoft sends back. Anything else in the address is ignored; anything malformed fails the sign-in. */
const callbackQuerySchema = z.object({
  state: z.string().min(1).max(128).optional(),
  code: z.string().min(1).max(4096).optional(),
  error: z.string().max(256).optional(),
});

/**
 * Step 5.03: `/api/auth/microsoft`, the same redirect flow as Google's (routes/google.ts), with Microsoft's own checks
 * on the address (auth/microsoft.ts).
 */
export const microsoft = new Hono<AppEnv>();

microsoft.get("/start", async (c) => {
  const config = microsoftConfig(c.env);
  if (!config) return c.redirect(signInPage({ error: "unavailable" }), 302);

  const flow = {
    state: randomValue(),
    verifier: randomValue(),
    nonce: randomValue(),
    returnTo: safeReturnTo(c.req.query("returnTo")),
  };
  setCookie(c, FLOW_COOKIE, encodeFlow(flow), {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: FLOW_COOKIE_PATH,
    maxAge: FLOW_MAX_AGE_S,
  });
  return c.redirect(
    microsoftAuthorizationUrl(config, appOrigin(c), flow, await pkceChallenge(flow.verifier)),
    302,
  );
});

microsoft.get("/callback", async (c) => {
  const flow = decodeFlow(getCookie(c, FLOW_COOKIE));
  // Single use, whatever happens next.
  deleteCookie(c, FLOW_COOKIE, { path: FLOW_COOKIE_PATH, secure: true });

  const config = microsoftConfig(c.env);
  if (!config) return c.redirect(signInPage({ error: "unavailable" }), 302);

  const db = getDb(c.env);
  const now = Date.now();
  const rule = callbackRule(c.req.header("cf-connecting-ip") ?? "unknown");
  if (!(await takeAttempt(db, rule, now))) {
    return c.redirect(signInPage({ error: "too_many" }), 302);
  }

  try {
    const query = callbackQuerySchema.safeParse({
      state: c.req.query("state"),
      code: c.req.query("code"),
      error: c.req.query("error"),
    });
    if (!query.success) throw new MicrosoftSignInError("bad_state");
    const { state, code, error: refused } = query.data;
    if (!flow || !state || state !== flow.state) throw new MicrosoftSignInError("bad_state");
    // They pressed Cancel at Microsoft, or Microsoft refused: nothing to exchange.
    if (refused !== undefined) throw new MicrosoftSignInError("cancelled");
    if (!code) throw new MicrosoftSignInError("bad_state");

    const claims = await exchangeMicrosoftCode(config, {
      code,
      verifier: flow.verifier,
      redirectUri: appOrigin(c) + CALLBACK_PATH,
    });
    const identity = verifyMicrosoftClaims(claims, {
      clientId: config.clientId,
      nonce: flow.nonce,
      now,
      fake: config.fake,
    });

    const result = await signInWithIdentity(
      runtimeFor(c),
      { provider: "microsoft", ...identity, avatarUrl: null },
      now,
      deviceLabel(c.req.header("user-agent")),
    );
    // A verified account, whatever the outcome: the attempt is given back like any success.
    await giveBackAttempts(db, [rule], now);
    return c.redirect(await finishSignIn(c, db, result, now, flow.returnTo), 302);
  } catch (error) {
    if (!(error instanceof MicrosoftSignInError)) throw error;
    log.warn("Microsoft sign-in failed", { reason: error.reason });
    return c.redirect(
      signInPage({ error: error.reason === "cancelled" ? "cancelled" : "failed" }),
      302,
    );
  }
});

/**
 * The local stand-in for Microsoft's account chooser: a developer's machine and the end-to-end tests sign in here with
 * any address. It exists only when microsoftConfig says fake, which needs ENVIRONMENT=local; anywhere else it's a 404.
 */
microsoft.get("/fake", (c) => {
  const config = microsoftConfig(c.env);
  if (!config?.fake) return c.json({ error: "not_found" }, 404);
  const keep = ["state", "nonce", "redirect_uri"]
    .map((name) => {
      const value = c.req.query(name) ?? "";
      return `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
    })
    .join("");
  c.header(
    "content-security-policy",
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
  );
  return c.html(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pick an account (local stand-in for Microsoft)</title>
<style>body{font:16px system-ui;max-width:24rem;margin:3rem auto;padding:0 1rem}label{display:block;margin:1rem 0 .25rem}input{font:inherit;width:100%;padding:.5rem}button{font:inherit;margin-top:1rem;padding:.6rem 1rem}</style>
</head><body>
<h1>Pick an account</h1>
<p>Local stand-in for Microsoft. It only runs on a developer's machine.</p>
<form method="get" action="/api/auth/microsoft/fake/approve">${keep}
<label for="email">Email</label><input id="email" name="email" type="email" required>
<label for="name">Name</label><input id="name" name="name">
<label><input type="checkbox" name="unverified" value="1" style="width:auto"> Work account whose domain isn't verified</label>
<button type="submit">Continue</button>
</form>
<p><a href="${escapeHtml(signInPage({ error: "cancelled" }))}">Cancel</a></p>
</body></html>`);
});

microsoft.get("/fake/approve", (c) => {
  const config = microsoftConfig(c.env);
  if (!config?.fake) return c.json({ error: "not_found" }, 404);
  const origin = appOrigin(c);
  // Only ever back to our own callback, like Google with its list of allowed addresses.
  if (c.req.query("redirect_uri") !== origin + CALLBACK_PATH) {
    return c.json({ error: "bad_request" }, 400);
  }
  const email = (c.req.query("email") ?? "").trim();
  const unverified = c.req.query("unverified") === "1";
  // A personal account unless "unverified" is ticked: then a work tenant that hasn't proved the address's domain.
  const tid = unverified ? "00000000-0000-4000-8000-000000000001" : CONSUMER_TENANT;
  const oid = fakeOid(email.toLowerCase());
  const code = fakeMicrosoftCodeFor({
    iss: `${MS_FAKE_ISSUER_PREFIX}${tid}/v2.0`,
    aud: config.clientId,
    tid,
    oid,
    exp: Math.floor(Date.now() / 1000) + 300,
    nonce: c.req.query("nonce") ?? "",
    email,
    name: c.req.query("name")?.trim() || undefined,
  });
  const params = new URLSearchParams({ code, state: c.req.query("state") ?? "" });
  return c.redirect(`${origin}${CALLBACK_PATH}?${params.toString()}`, 302);
});

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** A stable made-up object id for an address, shaped like Microsoft's, for the local stand-in only. */
function fakeOid(email: string) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < email.length; i += 1) {
    hash ^= email.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const hex = hash.toString(16).padStart(8, "0");
  return `${hex}-0000-4000-8000-${hex}0000`;
}
