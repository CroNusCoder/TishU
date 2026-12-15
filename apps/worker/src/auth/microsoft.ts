import { z } from "zod";
import { base64url, base64urlDecode, type Flow, type SignInFailure } from "./google";

/**
 * Step 5.03: Microsoft sign-in, the same OpenID Connect redirect flow as Google (step 1.06), against Microsoft's
 * "common" endpoint so both work or school accounts and personal accounts can sign in. As with Google, only the ID
 * token's claims are read, once; Microsoft's access token is dropped unread.
 *
 * Microsoft lets a work or school tenant's admin put any address in the `email` claim without proving it, so an
 * address from Microsoft counts as verified only when Microsoft says so:
 * - a personal account (the consumer tenant), whose address Microsoft itself verified when the account was made, or
 * - a work or school account whose token carries `xms_edov: true`: the tenant has proved it owns the address's domain.
 * Anything else is refused as "email not verified", so it can never sign in to, or be linked to, someone's account.
 */

export const MICROSOFT_AUTH_URL = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
export const MICROSOFT_TOKEN_URL = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
/** The tenant every personal Microsoft account belongs to. */
export const CONSUMER_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad";

export const MS_FAKE_CLIENT_ID = "fake";
export const MS_FAKE_ISSUER_PREFIX = "https://fake-microsoft.local/";

export const MS_CALLBACK_PATH = "/api/auth/microsoft/callback";
export const MS_FLOW_COOKIE = "tishu_microsoft";
export const MS_FLOW_COOKIE_PATH = "/api/auth/microsoft";

export type MicrosoftConfig = { clientId: string; clientSecret: string; fake: boolean };

export interface MicrosoftEnv {
  ENVIRONMENT: string;
  MICROSOFT_CLIENT_ID?: string;
  MICROSOFT_CLIENT_SECRET?: string;
}

/** Null when Microsoft sign-in isn't set up on this Worker. The stand-in is refused anywhere but a developer's machine. */
export function microsoftConfig(env: MicrosoftEnv): MicrosoftConfig | null {
  const clientId = env.MICROSOFT_CLIENT_ID;
  const clientSecret = env.MICROSOFT_CLIENT_SECRET;
  if (!clientId || !clientSecret) return null;
  const fake = clientId === MS_FAKE_CLIENT_ID;
  if (fake && env.ENVIRONMENT !== "local") return null;
  return { clientId, clientSecret, fake };
}

export function microsoftAuthorizationUrl(
  config: MicrosoftConfig,
  origin: string,
  flow: Flow,
  challenge: string,
) {
  const params = new URLSearchParams({
    response_type: "code",
    response_mode: "query",
    client_id: config.clientId,
    redirect_uri: origin + MS_CALLBACK_PATH,
    scope: "openid email profile",
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  const base = config.fake ? `${origin}/api/auth/microsoft/fake` : MICROSOFT_AUTH_URL;
  return `${base}?${params.toString()}`;
}

const guid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

const claimsSchema = z.object({
  iss: z.string().max(256),
  aud: z.union([z.string(), z.array(z.string())]),
  tid: guid,
  oid: guid,
  exp: z.number(),
  nonce: z.string().optional(),
  email: z.string().max(254).optional(),
  xms_edov: z
    .union([z.boolean(), z.literal("true"), z.literal("false"), z.literal(1), z.literal(0)])
    .optional(),
  name: z.string().max(200).optional(),
});
export type MicrosoftClaims = z.infer<typeof claimsSchema>;

export type MicrosoftIdentity = { subject: string; email: string; name: string };

export class MicrosoftSignInError extends Error {
  constructor(readonly reason: SignInFailure) {
    super(reason);
  }
}

function parseClaims(json: unknown) {
  const parsed = claimsSchema.safeParse(json);
  if (!parsed.success) throw new MicrosoftSignInError("bad_token");
  return parsed.data;
}

/** The ID token's middle part. As with Google, it came straight from Microsoft's token endpoint over TLS. */
export function readMicrosoftIdToken(idToken: string): MicrosoftClaims {
  const parts = idToken.split(".");
  if (parts.length !== 3 || !parts[1]) throw new MicrosoftSignInError("bad_token");
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(base64urlDecode(parts[1])));
  } catch {
    throw new MicrosoftSignInError("bad_token");
  }
  return parseClaims(json);
}

/** Whether Microsoft vouches for the address in this token (see the top of this file). */
export function microsoftEmailVerified(claims: MicrosoftClaims) {
  if (claims.tid.toLowerCase() === CONSUMER_TENANT) return true;
  return claims.xms_edov === true || claims.xms_edov === "true" || claims.xms_edov === 1;
}

export function verifyMicrosoftClaims(
  claims: MicrosoftClaims,
  expected: { clientId: string; nonce: string; now: number; fake: boolean },
): MicrosoftIdentity {
  // With the "common" endpoint the issuer names the account's own tenant, and must match the token's tid.
  const issuer = expected.fake
    ? `${MS_FAKE_ISSUER_PREFIX}${claims.tid}/v2.0`
    : `https://login.microsoftonline.com/${claims.tid}/v2.0`;
  if (claims.iss !== issuer) throw new MicrosoftSignInError("wrong_issuer");
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (audiences.length !== 1 || audiences[0] !== expected.clientId) {
    throw new MicrosoftSignInError("wrong_audience");
  }
  if (claims.exp * 1000 <= expected.now) throw new MicrosoftSignInError("expired");
  if (claims.nonce === undefined || claims.nonce !== expected.nonce) {
    throw new MicrosoftSignInError("wrong_nonce");
  }
  if (!claims.email || !microsoftEmailVerified(claims)) {
    throw new MicrosoftSignInError("email_not_verified");
  }
  const email = claims.email.trim().toLowerCase();
  return {
    // The object id is the account's own id within its tenant; together they name one account for good.
    subject: `${claims.tid.toLowerCase()}:${claims.oid.toLowerCase()}`,
    email,
    name: claims.name?.trim() || email.split("@")[0] || email,
  };
}

const tokenResponseSchema = z.object({ id_token: z.string().min(1).max(8192) });

export async function exchangeMicrosoftCode(
  config: MicrosoftConfig,
  input: { code: string; verifier: string; redirectUri: string },
): Promise<MicrosoftClaims> {
  if (config.fake) return fakeClaimsFromCode(input.code);

  let response: Response;
  try {
    response = await fetch(MICROSOFT_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        code: input.code,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: input.redirectUri,
        grant_type: "authorization_code",
        code_verifier: input.verifier,
        scope: "openid email profile",
      }),
    });
  } catch {
    throw new MicrosoftSignInError("token_exchange_failed");
  }
  if (!response.ok) throw new MicrosoftSignInError("token_exchange_failed");
  const parsed = tokenResponseSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new MicrosoftSignInError("token_exchange_failed");
  return readMicrosoftIdToken(parsed.data.id_token);
}

// The local stand-in: its "code" is the claims themselves. Only reachable when microsoftConfig says fake.
export const fakeMicrosoftCodeFor = (claims: MicrosoftClaims) =>
  base64url(new TextEncoder().encode(JSON.stringify(claims)));

function fakeClaimsFromCode(code: string) {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(base64urlDecode(code)));
  } catch {
    throw new MicrosoftSignInError("token_exchange_failed");
  }
  const parsed = claimsSchema.safeParse(json);
  if (!parsed.success) throw new MicrosoftSignInError("token_exchange_failed");
  return parsed.data;
}
