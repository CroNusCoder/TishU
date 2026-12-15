import { env } from "cloudflare:workers";
import { vi } from "vitest";
import { GOOGLE_TOKEN_URL } from "../src/auth/google";
import { call } from "./helpers";

const ORIGIN = "https://tishu.test";

export const CLIENT_ID = env.GOOGLE_CLIENT_ID;

const b64url = (value: string) =>
  btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** An ID token as Google's token endpoint returns it. Its signature isn't read, so it's a placeholder. */
export const idToken = (claims: Record<string, unknown>) =>
  `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(JSON.stringify(claims))}.signature`;

/** Reads one cookie out of a response's Set-Cookie headers. */
export function cookieFrom(res: Response, name: string) {
  for (const header of res.headers.getSetCookie()) {
    const [pair] = header.split(";");
    const [key, ...value] = (pair ?? "").split("=");
    if (key?.trim() === name) return value.join("=");
  }
  return undefined;
}

/** Step one: GET /start. Returns the short-lived cookie and the state and nonce sent to Google. */
export async function startGoogle(returnTo?: string, forOperator = false) {
  const params = new URLSearchParams();
  if (returnTo !== undefined) params.set("returnTo", returnTo);
  if (forOperator) params.set("for", "operator");
  const query = params.size === 0 ? "" : `?${params.toString()}`;
  const res = await call(`/api/auth/google/start${query}`);
  const location = new URL(res.headers.get("location") ?? "");
  return {
    res,
    location,
    flowCookie: cookieFrom(res, "tishu_google") ?? "",
    state: location.searchParams.get("state") ?? "",
    nonce: location.searchParams.get("nonce") ?? "",
  };
}

export type ClaimOverrides = Record<string, unknown>;

/**
 * The whole round trip with Google's token endpoint mocked: start, then come back to the callback with a code. The
 * claims default to a valid, verified account for `email`; `claims` changes any of them. Returns the callback's answer.
 */
export async function googleSignIn(
  email: string,
  options: {
    sub?: string;
    claims?: ClaimOverrides;
    returnTo?: string;
    state?: (real: string) => string;
    tokenStatus?: number;
    headers?: Record<string, string>;
    /** Step 5.07: the operator console's sign-in (`/start?for=operator`). */
    forOperator?: boolean;
  } = {},
) {
  const flow = await startGoogle(options.returnTo, options.forOperator);
  const claims = {
    iss: "https://accounts.google.com",
    aud: CLIENT_ID,
    sub: options.sub ?? `sub-${email}`,
    exp: Math.floor(Date.now() / 1000) + 3600,
    iat: Math.floor(Date.now() / 1000),
    nonce: flow.nonce,
    email,
    email_verified: true,
    name: "Signed In Person",
    ...options.claims,
  };
  const requests: { url: string; body: string }[] = [];
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    requests.push({ url, body: String(init?.body ?? "") });
    if (url !== GOOGLE_TOKEN_URL) throw new Error(`Unexpected fetch to ${url}`);
    return new Response(
      JSON.stringify({ access_token: "not-kept", id_token: idToken(claims), token_type: "Bearer" }),
      { status: options.tokenStatus ?? 200, headers: { "content-type": "application/json" } },
    );
  });
  try {
    const state = options.state ? options.state(flow.state) : flow.state;
    const res = await call(
      `/api/auth/google/callback?state=${encodeURIComponent(state)}&code=one-time-code`,
      { headers: { ...options.headers, cookie: `tishu_google=${flow.flowCookie}` } },
    );
    return {
      res,
      requests,
      location: res.headers.get("location") ?? "",
      session: cookieFrom(res, "tishu_session"),
      operator: cookieFrom(res, "tishu_operator"),
    };
  } finally {
    spy.mockRestore();
  }
}

/** Signs in through Google and returns the session token, failing the test if it didn't work. */
export async function googleSessionToken(email: string, sub?: string) {
  const result = await googleSignIn(email, { sub });
  if (!result.session) throw new Error(`Sign-in failed: ${result.location}`);
  return result.session;
}

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
export { ORIGIN };
