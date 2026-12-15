import type { Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../types";

/**
 * Step 1.06: Google sign-in, as a plain OpenID Connect redirect flow run by the Worker. No Google script is loaded in
 * the page, so the CSP stays strict. Google's access and refresh tokens are never kept: only the ID token's claims are
 * read, once, to learn who signed in.
 */

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];

/** On a developer's machine with no Google client set up, a stand-in for Google that only ever runs locally. */
export const FAKE_CLIENT_ID = "fake";
export const FAKE_ISSUER = "https://fake-google.local";

export const CALLBACK_PATH = "/api/auth/google/callback";
export const FLOW_COOKIE = "tishu_google";
export const FLOW_COOKIE_PATH = "/api/auth/google";
export const FLOW_MAX_AGE_S = 10 * 60;

// The Vite dev server proxies /api to the Worker and says which address the browser used. Only trusted locally.
const LOCAL_APP_HOSTS = ["localhost:5173", "127.0.0.1:5173"];

/** A same-origin path to come back to, or null. Rejects anything a browser could read as another site. */
export function safeReturnTo(value: string | null | undefined): string | null {
  if (!value || value.length > 512) return null;
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return null;
  // Control characters, backslashes and encoded slashes can all be bent into another origin by some browser.
  // eslint-disable-next-line no-control-regex -- control characters are exactly what this refuses.
  if (/[\u0000-\u001f\u007f\\]/.test(value) || /%(2f|5c)/i.test(value)) return null;
  if (value.startsWith("/api/")) return null;
  try {
    const url = new URL(value, "https://tishu.invalid");
    if (url.origin !== "https://tishu.invalid") return null;
    return url.pathname + url.search + url.hash;
  } catch {
    return null;
  }
}

/** The address the person's browser is on: where Google sends them back to. */
export function appOrigin(c: Context<AppEnv>) {
  const forwardedHost = c.req.header("x-forwarded-host");
  if (c.env.ENVIRONMENT === "local" && forwardedHost && LOCAL_APP_HOSTS.includes(forwardedHost)) {
    return `http://${forwardedHost}`;
  }
  return new URL(c.req.url).origin;
}

export type GoogleConfig = { clientId: string; clientSecret: string; fake: boolean };

/** Null when sign-in isn't set up on this Worker: the client id or secret is missing. */
export function googleConfig(env: Env): GoogleConfig | null {
  const clientId = env.GOOGLE_CLIENT_ID;
  const clientSecret = env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) return null;
  const fake = clientId === FAKE_CLIENT_ID;
  // The stand-in is refused anywhere but a developer's machine, whatever the secrets say.
  if (fake && env.ENVIRONMENT !== "local") return null;
  return { clientId, clientSecret, fake };
}

export function base64url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64urlDecode(value: string) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export const randomValue = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

export async function pkceChallenge(verifier: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

/** What the short-lived cookie holds between leaving for Google and coming back. */
export const flowSchema = z.object({
  state: z.string().min(32).max(64),
  verifier: z.string().min(43).max(128),
  nonce: z.string().min(32).max(64),
  returnTo: z.string().max(512).nullable(),
  /** Step 5.07: set when the sign-in is for the operator console, which has its own session. */
  purpose: z.literal("operator").optional(),
});
export type Flow = z.infer<typeof flowSchema>;

export const encodeFlow = (flow: Flow) => base64url(new TextEncoder().encode(JSON.stringify(flow)));

export function decodeFlow(value: string | undefined): Flow | null {
  if (!value || value.length > 2048) return null;
  try {
    const parsed = flowSchema.safeParse(
      JSON.parse(new TextDecoder().decode(base64urlDecode(value))),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function authorizationUrl(
  config: GoogleConfig,
  origin: string,
  flow: Flow,
  challenge: string,
) {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: config.clientId,
    redirect_uri: origin + CALLBACK_PATH,
    scope: "openid email profile",
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  const base = config.fake ? `${origin}/api/auth/google/fake` : GOOGLE_AUTH_URL;
  return `${base}?${params.toString()}`;
}

const claimsSchema = z.object({
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  sub: z.string().min(1).max(255),
  exp: z.number(),
  nonce: z.string().optional(),
  email: z.string().max(254).optional(),
  email_verified: z.union([z.boolean(), z.literal("true"), z.literal("false")]).optional(),
  name: z.string().max(200).optional(),
  picture: z.string().max(2048).optional(),
});
export type IdTokenClaims = z.infer<typeof claimsSchema>;

export type GoogleIdentity = { sub: string; email: string; name: string; avatarUrl: string | null };

export type SignInFailure =
  | "cancelled"
  | "bad_state"
  | "token_exchange_failed"
  | "bad_token"
  | "wrong_issuer"
  | "wrong_audience"
  | "expired"
  | "wrong_nonce"
  | "email_not_verified";

export class GoogleSignInError extends Error {
  constructor(readonly reason: SignInFailure) {
    super(reason);
  }
}

/** The ID token's middle part. Its signature isn't checked: see `exchangeCode`. */
export function readIdToken(idToken: string): IdTokenClaims {
  const parts = idToken.split(".");
  if (parts.length !== 3 || !parts[1]) throw new GoogleSignInError("bad_token");
  try {
    const json: unknown = JSON.parse(new TextDecoder().decode(base64urlDecode(parts[1])));
    const parsed = claimsSchema.safeParse(json);
    if (!parsed.success) throw new GoogleSignInError("bad_token");
    return parsed.data;
  } catch (error) {
    if (error instanceof GoogleSignInError) throw error;
    throw new GoogleSignInError("bad_token");
  }
}

/** Every check Google's OpenID Connect documentation asks for on an ID token from its token endpoint. */
export function verifyClaims(
  claims: IdTokenClaims,
  expected: { clientId: string; nonce: string; now: number; fake: boolean },
): GoogleIdentity {
  const issuers = expected.fake ? [FAKE_ISSUER] : GOOGLE_ISSUERS;
  if (!issuers.includes(claims.iss)) throw new GoogleSignInError("wrong_issuer");
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (audiences.length !== 1 || audiences[0] !== expected.clientId) {
    throw new GoogleSignInError("wrong_audience");
  }
  if (claims.exp * 1000 <= expected.now) throw new GoogleSignInError("expired");
  if (claims.nonce === undefined || claims.nonce !== expected.nonce) {
    throw new GoogleSignInError("wrong_nonce");
  }
  const verified = claims.email_verified === true || claims.email_verified === "true";
  if (!claims.email || !verified) throw new GoogleSignInError("email_not_verified");
  const email = claims.email.trim().toLowerCase();
  const avatarUrl = claims.picture?.startsWith("https://") ? claims.picture : null;
  return {
    sub: claims.sub,
    email,
    name: claims.name?.trim() || email.split("@")[0] || email,
    avatarUrl,
  };
}

const tokenResponseSchema = z.object({ id_token: z.string().min(1).max(8192) });

/**
 * Swaps the one-time code for an ID token. The token comes straight from Google over TLS, in answer to a request that
 * carries our client secret and PKCE verifier, so its signature needn't be checked (OpenID Connect Core 3.1.3.7, point
 * 6). The access token in the same answer is dropped unread.
 */
export async function exchangeCode(
  config: GoogleConfig,
  input: { code: string; verifier: string; redirectUri: string },
): Promise<IdTokenClaims> {
  if (config.fake) return fakeClaimsFromCode(input.code);

  let response: Response;
  try {
    response = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        code: input.code,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: input.redirectUri,
        grant_type: "authorization_code",
        code_verifier: input.verifier,
      }),
    });
  } catch {
    throw new GoogleSignInError("token_exchange_failed");
  }
  if (!response.ok) throw new GoogleSignInError("token_exchange_failed");
  const parsed = tokenResponseSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new GoogleSignInError("token_exchange_failed");
  return readIdToken(parsed.data.id_token);
}

// The local stand-in: its "code" is the claims themselves. It is only reachable when googleConfig says fake, which
// it only does with ENVIRONMENT=local.
export const fakeCodeFor = (claims: IdTokenClaims) =>
  base64url(new TextEncoder().encode(JSON.stringify(claims)));

function fakeClaimsFromCode(code: string) {
  try {
    const parsed = claimsSchema.safeParse(
      JSON.parse(new TextDecoder().decode(base64urlDecode(code))),
    );
    if (parsed.success) return parsed.data;
  } catch {
    // Falls through.
  }
  throw new GoogleSignInError("token_exchange_failed");
}
