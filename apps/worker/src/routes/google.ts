import { deviceLabel } from "../lib/device-label";
import { Hono } from "hono";
import { z } from "zod";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import {
  appOrigin,
  authorizationUrl,
  CALLBACK_PATH,
  decodeFlow,
  encodeFlow,
  exchangeCode,
  FAKE_ISSUER,
  fakeCodeFor,
  FLOW_COOKIE,
  FLOW_COOKIE_PATH,
  FLOW_MAX_AGE_S,
  googleConfig,
  GoogleSignInError,
  pkceChallenge,
  randomValue,
  safeReturnTo,
  verifyClaims,
} from "../auth/google";
import { signInWithGoogle } from "../auth/signin";
import { setSessionCookie } from "../auth/sessions";
import { issueSetupGrant, setSetupCookie } from "../auth/setup-grant";
import { giveBackAttempts, takeAttempt, type ThrottleRule } from "../auth/throttle";
import { getDb } from "../db/client";
import { log } from "../lib/log";
import { runtimeFor } from "../notify";
import type { AppEnv } from "../types";

const MINUTE_MS = 60 * 1000;

/** Failed sign-ins from one address. A success gives its attempt back. */
const callbackRule = (ip: string): ThrottleRule => ({
  key: `google:ip:${ip}`,
  limit: 20,
  windowMs: 15 * MINUTE_MS,
});

/** What Google sends back. Anything else in the address is ignored; anything malformed fails the sign-in. */
const callbackQuerySchema = z.object({
  state: z.string().min(1).max(128).optional(),
  code: z.string().min(1).max(4096).optional(),
  error: z.string().max(256).optional(),
});

export const google = new Hono<AppEnv>();

/** Where the sign-in screen shows what happened. Only fixed words go in the address, apart from the account used. */
const signInPage = (params: Record<string, string>) =>
  `/signin?${new URLSearchParams(params).toString()}`;

google.get("/start", async (c) => {
  const config = googleConfig(c.env);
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
    authorizationUrl(config, appOrigin(c), flow, await pkceChallenge(flow.verifier)),
    302,
  );
});

google.get("/callback", async (c) => {
  const flow = decodeFlow(getCookie(c, FLOW_COOKIE));
  // Single use, whatever happens next.
  deleteCookie(c, FLOW_COOKIE, { path: FLOW_COOKIE_PATH, secure: true });

  const config = googleConfig(c.env);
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
    if (!query.success) throw new GoogleSignInError("bad_state");
    const { state, code, error: refused } = query.data;
    if (!flow || !state || state !== flow.state) throw new GoogleSignInError("bad_state");
    // They pressed Cancel at Google, or Google refused: nothing to exchange.
    if (refused !== undefined) throw new GoogleSignInError("cancelled");
    if (!code) throw new GoogleSignInError("bad_state");

    const claims = await exchangeCode(config, {
      code,
      verifier: flow.verifier,
      redirectUri: appOrigin(c) + CALLBACK_PATH,
    });
    const identity = verifyClaims(claims, {
      clientId: config.clientId,
      nonce: flow.nonce,
      now,
      fake: config.fake,
    });

    const result = await signInWithGoogle(
      runtimeFor(c),
      identity,
      now,
      deviceLabel(c.req.header("user-agent")),
    );
    if (result.kind === "not_invited") {
      log.info("Google sign-in: not invited");
      // Step 5.01: no team yet, but a verified account. The grant lets the sign-in screen offer to create a team.
      // A real sign-in, so the attempt is given back like any success.
      await giveBackAttempts(db, [rule], now);
      setSetupCookie(c, await issueSetupGrant(db, result.userId, now));
      return c.redirect(signInPage({ error: "not_invited", account: result.email }), 302);
    }

    await giveBackAttempts(db, [rule], now);
    setSessionCookie(c, result.session.token, result.session.expiresAt, now);
    log.info("Google sign-in", { joined: result.joined });
    // With nowhere asked for, the app opens on each person's start page (owners, admins and leads: the map).
    return c.redirect(result.joined ? "/welcome" : (flow.returnTo ?? "/?from=start"), 302);
  } catch (error) {
    if (!(error instanceof GoogleSignInError)) throw error;
    log.warn("Google sign-in failed", { reason: error.reason });
    return c.redirect(
      signInPage({ error: error.reason === "cancelled" ? "cancelled" : "failed" }),
      302,
    );
  }
});

/**
 * The local stand-in for Google's account chooser: a developer's machine and the end-to-end tests sign in here with
 * any address. It exists only when googleConfig says fake, which needs ENVIRONMENT=local; anywhere else it's a 404.
 */
google.get("/fake", (c) => {
  const config = googleConfig(c.env);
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
<title>Choose an account (local stand-in for Google)</title>
<style>body{font:16px system-ui;max-width:24rem;margin:3rem auto;padding:0 1rem}label{display:block;margin:1rem 0 .25rem}input{font:inherit;width:100%;padding:.5rem}button{font:inherit;margin-top:1rem;padding:.6rem 1rem}</style>
</head><body>
<h1>Choose an account</h1>
<p>Local stand-in for Google. It only runs on a developer's machine.</p>
<form method="get" action="/api/auth/google/fake/approve">${keep}
<label for="email">Email</label><input id="email" name="email" type="email" required>
<label for="name">Name</label><input id="name" name="name">
<label><input type="checkbox" name="unverified" value="1" style="width:auto"> Email not verified</label>
<button type="submit">Continue</button>
</form>
<p><a href="${escapeHtml(signInPage({ error: "cancelled" }))}">Cancel</a></p>
</body></html>`);
});

google.get("/fake/approve", (c) => {
  const config = googleConfig(c.env);
  if (!config?.fake) return c.json({ error: "not_found" }, 404);
  const origin = appOrigin(c);
  // Only ever back to our own callback, like Google with its list of allowed addresses.
  if (c.req.query("redirect_uri") !== origin + CALLBACK_PATH) {
    return c.json({ error: "bad_request" }, 400);
  }
  const email = (c.req.query("email") ?? "").trim();
  const code = fakeCodeFor({
    iss: FAKE_ISSUER,
    aud: config.clientId,
    sub: `fake-${email.toLowerCase()}`,
    exp: Math.floor(Date.now() / 1000) + 300,
    nonce: c.req.query("nonce") ?? "",
    email,
    email_verified: c.req.query("unverified") !== "1",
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
