import {
  EMAIL_CODE_MAX_ATTEMPTS,
  emailCodeVerifyResponseSchema,
  signInMethodsResponseSchema,
  signInOptionsResponseSchema,
  teamResponseSchema,
} from "@tishu/shared";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { ulid } from "ulid";
import { describe, expect, it, vi } from "vitest";
import { newCode } from "../src/auth/email-code";
import { MICROSOFT_TOKEN_URL, CONSUMER_TENANT } from "../src/auth/microsoft";
import { newSession } from "../src/auth/sessions";
import {
  emailCodes,
  emailLog,
  members,
  sessions,
  signInMethods,
  teams,
  users,
} from "../src/db/schema";
import { addressHash } from "../src/email/send";
import app from "../src/index";
import { call, db, errorBody, makeTeam, randomIp } from "./helpers";
import { bearer, cookieFrom, googleSignIn, idToken } from "./google";

/**
 * Step 5.03: the email code, Microsoft, several ways into one account, and the team's choice of ways in.
 * Gate A's checklist for these flows is in docs/plans/5.03.md.
 */

const ORIGIN = { origin: "https://tishu.test" };
let n = 0;
const fresh = (label: string) => `${label}-${++n}-${Date.now()}@example.com`;

async function invite(email: string, methods?: ("google" | "microsoft" | "email")[]) {
  const team = await makeTeam(`T${++n}`);
  const id = await team.addMember("Invitee", "member", "invited", null, email);
  if (methods) {
    await db().update(teams).set({ signInMethods: methods }).where(eq(teams.id, team.teamId));
  }
  return { team, id };
}

/** Asks for a code with the email service mocked, and returns the code from the email that would have gone. */
async function askForCode(email: string, ip = randomIp()) {
  const sent: string[] = [];
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith("https://resend.test/")) throw new Error(`Unexpected fetch to ${url}`);
    sent.push(String(init?.body ?? ""));
    return Response.json({ id: `code-${sent.length}` });
  });
  try {
    const res = await call("/api/auth/email/start", {
      body: { email },
      headers: { ...ORIGIN, "cf-connecting-ip": ip },
    });
    const payload = sent[0]
      ? (JSON.parse(sent[0]) as { text: string; subject: string; headers?: Record<string, string> })
      : null;
    const code = payload?.text.match(/\b(\d{6})\b/)?.[1] ?? null;
    return { res, code, payload };
  } finally {
    spy.mockRestore();
  }
}

function verify(email: string, code: string, ip = randomIp(), returnTo?: string) {
  return call("/api/auth/email/verify", {
    body: { email, code, ...(returnTo !== undefined && { returnTo }) },
    headers: { ...ORIGIN, "cf-connecting-ip": ip },
  });
}

const otherCode = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

async function emailSignIn(email: string) {
  const { code } = await askForCode(email);
  if (!code) throw new Error("No code sent");
  const res = await verify(email, code);
  const body = res.ok ? emailCodeVerifyResponseSchema.parse(await res.json()) : null;
  return { res, next: body?.next ?? null, session: cookieFrom(res, "tishu_session") };
}

const methodsOf = (userId: string) =>
  db().select().from(signInMethods).where(eq(signInMethods.userId, userId));

async function userOfMember(memberId: string) {
  const [row] = await db().select().from(members).where(eq(members.id, memberId));
  return row?.userId ?? null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Microsoft: the same round trip as Google's, with Microsoft's token endpoint mocked.

const MS_CLIENT_ID = env.MICROSOFT_CLIENT_ID;
const WORK_TENANT = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

async function microsoftSignIn(
  email: string,
  options: { tid?: string; oid?: string; claims?: Record<string, unknown> } = {},
) {
  const start = await call("/api/auth/microsoft/start");
  const location = new URL(start.headers.get("location") ?? "");
  const flowCookie = cookieFrom(start, "tishu_microsoft") ?? "";
  const tid = options.tid ?? CONSUMER_TENANT;
  const claims = {
    iss: `https://login.microsoftonline.com/${tid}/v2.0`,
    aud: MS_CLIENT_ID,
    tid,
    oid: options.oid ?? crypto.randomUUID(),
    exp: Math.floor(Date.now() / 1000) + 3600,
    nonce: location.searchParams.get("nonce") ?? "",
    email,
    name: "Microsoft Person",
    ...options.claims,
  };
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== MICROSOFT_TOKEN_URL) throw new Error(`Unexpected fetch to ${url}`);
    return Response.json({ access_token: "not-kept", id_token: idToken(claims) });
  });
  try {
    const res = await call(
      `/api/auth/microsoft/callback?state=${encodeURIComponent(location.searchParams.get("state") ?? "")}&code=c`,
      { headers: { cookie: `tishu_microsoft=${flowCookie}` } },
    );
    return {
      res,
      start: location,
      location: res.headers.get("location") ?? "",
      session: cookieFrom(res, "tishu_session"),
    };
  } finally {
    spy.mockRestore();
  }
}

// ---------------------------------------------------------------------------------------------------------------------

describe("GET /api/auth/options", () => {
  it("says which ways in are set up here", async () => {
    const res = await call("/api/auth/options");
    expect(res.status).toBe(200);
    expect(signInOptionsResponseSchema.parse(await res.json())).toEqual({
      google: true,
      microsoft: true,
      email: true,
    });
  });

  it("leaves out the ways that aren't set up", async () => {
    const res = await app.fetch(new Request("https://tishu.test/api/auth/options"), {
      ...env,
      MICROSOFT_CLIENT_ID: "",
      EMAIL_PROVIDER: "",
    });
    expect(await res.json()).toEqual({ google: true, microsoft: false, email: false });
  });
});

describe("email code: asking for one", () => {
  it("answers the same for a known and an unknown address, and sends six digits", async () => {
    const known = fresh("known");
    await invite(known);
    const a = await askForCode(known);
    const b = await askForCode(fresh("nobody"));
    expect(a.res.status).toBe(200);
    expect(b.res.status).toBe(200);
    expect(await a.res.json()).toEqual(await b.res.json());
    expect(a.code).toMatch(/^\d{6}$/);
    expect(b.code).toMatch(/^\d{6}$/);
    expect(a.payload?.subject).toBe("Your TishU sign-in code");
    // Not a digest: no unsubscribe link.
    expect(a.payload?.headers?.["List-Unsubscribe"]).toBeUndefined();
  });

  it("keeps only a hash of the code, never the code or the address", async () => {
    const email = fresh("hashed");
    const { code } = await askForCode(email);
    const rows = await db()
      .select()
      .from(emailCodes)
      .where(eq(emailCodes.emailHash, await addressHash(email)));
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row?.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows)).not.toContain(code ?? "none");
    expect(JSON.stringify(rows)).not.toContain(email);
    const [logged] = await db()
      .select()
      .from(emailLog)
      .where(eq(emailLog.toHash, await addressHash(email)));
    expect(logged).toMatchObject({ kind: "sign_in_code", status: "sent", teamId: null });
  });

  it("refuses a malformed address", async () => {
    const res = await call("/api/auth/email/start", {
      body: { email: "not-an-address" },
      headers: ORIGIN,
    });
    expect(res.status).toBe(400);
  });

  it("is off, and says so, when email isn't set up", async () => {
    const res = await app.fetch(
      new Request("https://tishu.test/api/auth/email/start", {
        method: "POST",
        headers: { ...ORIGIN, "content-type": "application/json", "cf-connecting-ip": randomIp() },
        body: JSON.stringify({ email: fresh("off") }),
      }),
      { ...env, EMAIL_PROVIDER: "" },
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual(errorBody("email_sign_in_off"));
  });

  it("sends at most 3 codes to one address in 15 minutes, from any number of addresses", async () => {
    const email = fresh("flood");
    for (let i = 0; i < 3; i += 1) expect((await askForCode(email)).res.status).toBe(200);
    const fourth = await askForCode(email);
    expect(fourth.res.status).toBe(429);
    expect(fourth.code).toBeNull();
  });

  it("sends at most 10 codes an hour from one network address", async () => {
    const ip = randomIp();
    for (let i = 0; i < 10; i += 1)
      expect((await askForCode(fresh("spray"), ip)).res.status).toBe(200);
    expect((await askForCode(fresh("spray"), ip)).res.status).toBe(429);
  });

  it("draws every code evenly from all six-digit numbers", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i += 1) {
      const code = newCode();
      expect(code).toMatch(/^\d{6}$/);
      seen.add(code);
    }
    expect(seen.size).toBeGreaterThan(1990);
  });
});

describe("email code: using it", () => {
  it("signs in an invited address, links the membership and records the way in", async () => {
    const email = fresh("invited");
    const { id, team } = await invite(email);
    const { res, next, session } = await emailSignIn(email);
    expect(res.status).toBe(200);
    expect(next).toBe("/welcome");
    expect(session).toBeTruthy();
    const userId = await userOfMember(id);
    expect(userId).not.toBeNull();
    const methods = await methodsOf(userId ?? "");
    expect(methods).toMatchObject([{ provider: "email", subject: email, email }]);
    const [row] = await db()
      .select()
      .from(sessions)
      .where(eq(sessions.userId, userId ?? ""));
    expect(row).toMatchObject({ teamId: team.teamId, signInMethodId: methods[0]?.id });
  });

  it("goes back where they were going, but only within the app", async () => {
    const email = fresh("return");
    await invite(email);
    await emailSignIn(email); // links the invite; the next sign-in isn't a first one
    const { code } = await askForCode(email);
    const res = await verify(email, code ?? "", randomIp(), "/tasks?view=mine");
    expect(emailCodeVerifyResponseSchema.parse(await res.json()).next).toBe("/tasks?view=mine");
    const again = await askForCode(email);
    const away = await verify(email, again.code ?? "", randomIp(), "//evil.example");
    expect(emailCodeVerifyResponseSchema.parse(await away.json()).next).toBe("/?from=start");
  });

  it("an address with no team gets the setup grant, as with Google", async () => {
    const email = fresh("teamless");
    const { code } = await askForCode(email);
    const res = await verify(email, code ?? "");
    const { next } = emailCodeVerifyResponseSchema.parse(await res.json());
    expect(next).toBe(`/signin?error=not_invited&account=${encodeURIComponent(email)}`);
    expect(cookieFrom(res, "tishu_session")).toBeUndefined();
    expect(cookieFrom(res, "tishu_setup")).toBeTruthy();
  });

  it("works once", async () => {
    const email = fresh("once");
    await invite(email);
    const { code } = await askForCode(email);
    expect((await verify(email, code ?? "")).status).toBe(200);
    const again = await verify(email, code ?? "");
    expect(again.status).toBe(400);
    expect(await again.json()).toEqual(errorBody("wrong_code"));
  });

  it("stops working after 10 minutes", async () => {
    const email = fresh("late");
    await invite(email);
    const { code } = await askForCode(email);
    await db()
      .update(emailCodes)
      .set({ expiresAt: Date.now() - 1 })
      .where(eq(emailCodes.emailHash, await addressHash(email)));
    expect((await verify(email, code ?? "")).status).toBe(400);
  });

  it("lasts 10 minutes from when it was asked for", async () => {
    const email = fresh("ttl");
    const before = Date.now();
    await askForCode(email);
    const [row] = await db()
      .select()
      .from(emailCodes)
      .where(eq(emailCodes.emailHash, await addressHash(email)));
    expect((row?.expiresAt ?? 0) - (row?.createdAt ?? 0)).toBe(10 * 60 * 1000);
    expect(row?.createdAt).toBeGreaterThanOrEqual(before);
  });

  it(`dies after ${EMAIL_CODE_MAX_ATTEMPTS} wrong tries, even if the right one comes next`, async () => {
    const email = fresh("guess");
    await invite(email);
    const { code } = await askForCode(email);
    for (let i = 0; i < EMAIL_CODE_MAX_ATTEMPTS; i += 1) {
      expect((await verify(email, otherCode(code ?? "000000"))).status).toBe(400);
    }
    expect((await verify(email, code ?? "")).status).toBe(400);
  });

  it("counts parallel guesses: no more than 5 are ever compared", async () => {
    const email = fresh("parallel");
    const { code } = await askForCode(email);
    const wrong = otherCode(code ?? "000000");
    await Promise.all(Array.from({ length: 9 }, () => verify(email, wrong)));
    const [row] = await db()
      .select()
      .from(emailCodes)
      .where(eq(emailCodes.emailHash, await addressHash(email)));
    expect(row?.attempts).toBeLessThanOrEqual(EMAIL_CODE_MAX_ATTEMPTS);
    expect(row?.usedAt).not.toBeNull();
  });

  it("only the newest code works", async () => {
    const email = fresh("newest");
    await invite(email);
    const first = await askForCode(email);
    const second = await askForCode(email);
    if (first.code !== second.code)
      expect((await verify(email, first.code ?? "")).status).toBe(400);
    expect((await verify(email, second.code ?? "")).status).toBe(200);
  });

  it("a code for one address doesn't work for another", async () => {
    const a = fresh("mine");
    const b = fresh("theirs");
    await invite(b);
    const { code } = await askForCode(a);
    expect((await verify(b, code ?? "")).status).toBe(400);
  });

  it("allows 10 tries an hour for one address, from any number of network addresses", async () => {
    const email = fresh("tries");
    let limited = false;
    for (let i = 0; i < 11; i += 1) {
      const res = await verify(email, "123456");
      if (i < 10) expect(res.status).toBe(400);
      else limited = res.status === 429;
    }
    expect(limited).toBe(true);
  });

  it("allows 30 tries in 15 minutes from one network address", async () => {
    const ip = randomIp();
    for (let i = 0; i < 30; i += 1)
      expect((await verify(fresh("ip"), "123456", ip)).status).toBe(400);
    const res = await verify(fresh("ip"), "123456", ip);
    // The per-minute limit on public routes may answer first; either way the 31st try isn't compared.
    expect(res.status).toBe(429);
    expect(["too_many", "rate_limited"]).toContain(((await res.json()) as { error: string }).error);
  });

  it("refuses anything but six digits before looking", async () => {
    for (const code of ["12345", "1234567", "abcdef", " 12345"]) {
      expect((await verify(fresh("shape"), code)).status).toBe(400);
    }
  });
});

describe("Microsoft", () => {
  it("starts with state, nonce, PKCE and the account picker at the common endpoint", async () => {
    const res = await call("/api/auth/microsoft/start?returnTo=%2Ftasks");
    const location = new URL(res.headers.get("location") ?? "");
    expect(location.origin + location.pathname).toBe(
      "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    );
    expect(location.searchParams.get("client_id")).toBe(MS_CLIENT_ID);
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    expect(location.searchParams.get("redirect_uri")).toBe(
      "https://tishu.test/api/auth/microsoft/callback",
    );
    expect(location.searchParams.get("state")?.length).toBeGreaterThanOrEqual(32);
    const header = res.headers.getSetCookie().find((c) => c.startsWith("tishu_microsoft=")) ?? "";
    expect(header).toContain("HttpOnly");
    expect(header).toContain("Path=/api/auth/microsoft");
  });

  it("signs in a personal account and links the invitation", async () => {
    const email = fresh("personal");
    const { id } = await invite(email);
    const { location, session } = await microsoftSignIn(email);
    expect(location).toBe("/welcome");
    expect(session).toBeTruthy();
    const methods = await methodsOf((await userOfMember(id)) ?? "");
    expect(methods).toMatchObject([{ provider: "microsoft", email }]);
    expect(methods[0]?.subject).toMatch(new RegExp(`^${CONSUMER_TENANT}:`));
  });

  it("signs in a work account whose tenant has proved the domain", async () => {
    const email = fresh("work-ok");
    await invite(email);
    const { location } = await microsoftSignIn(email, {
      tid: WORK_TENANT,
      claims: { xms_edov: true },
    });
    expect(location).toBe("/welcome");
  });

  it("never trusts a work account's address that Microsoft hasn't verified", async () => {
    const email = fresh("work-unverified");
    const { id } = await invite(email);
    for (const claims of [{}, { xms_edov: false }]) {
      const { location, session } = await microsoftSignIn(email, { tid: WORK_TENANT, claims });
      expect(location).toBe("/signin?error=failed");
      expect(session).toBeUndefined();
    }
    expect(await userOfMember(id)).toBeNull();
    expect(await db().select().from(signInMethods).where(eq(signInMethods.email, email))).toEqual(
      [],
    );
  });

  it("checks the issuer against the token's own tenant, the audience, the expiry and the nonce", async () => {
    const email = fresh("claims");
    await invite(email);
    for (const claims of [
      { iss: `https://login.microsoftonline.com/${WORK_TENANT}/v2.0` },
      { iss: "https://evil.example/v2.0" },
      { aud: "someone-else" },
      { aud: [MS_CLIENT_ID, "someone-else"] },
      { exp: Math.floor(Date.now() / 1000) - 10 },
      { nonce: "replayed" },
      { email: undefined },
    ]) {
      const { location, session } = await microsoftSignIn(email, { claims });
      expect(location, JSON.stringify(claims)).toBe("/signin?error=failed");
      expect(session).toBeUndefined();
    }
  });

  it("is off, not broken, when no Microsoft client is set up", async () => {
    const res = await app.fetch(new Request("https://tishu.test/api/auth/microsoft/start"), {
      ...env,
      MICROSOFT_CLIENT_ID: "",
    });
    expect(res.headers.get("location")).toBe("/signin?error=unavailable");
  });

  it("never uses the local stand-in outside local development", async () => {
    for (const ENVIRONMENT of ["staging", "production"] as const) {
      const fakeEnv = {
        ...env,
        ENVIRONMENT,
        MICROSOFT_CLIENT_ID: "fake",
        MICROSOFT_CLIENT_SECRET: "fake",
      };
      for (const path of ["/api/auth/microsoft/fake", "/api/auth/microsoft/fake/approve"]) {
        const res = await app.fetch(new Request(`https://tishu.test${path}`), fakeEnv);
        expect(res.status, `${ENVIRONMENT} ${path}`).toBe(404);
      }
    }
  });
});

describe("several ways into one account", () => {
  it("an email code for a Google account's address joins that account", async () => {
    const email = fresh("g-then-code");
    const { id } = await invite(email);
    await googleSignIn(email, { sub: `sub-${email}` });
    const userId = await userOfMember(id);
    const { next } = await emailSignIn(email);
    expect(next).toBe("/?from=start");
    const methods = await methodsOf(userId ?? "");
    expect(methods.map((m) => m.provider).sort()).toEqual(["email", "google"]);
    expect(await db().select().from(users).where(eq(users.email, email))).toHaveLength(1);
  });

  it("Microsoft, then Google, for the same verified address: one account", async () => {
    const email = fresh("ms-then-g");
    const { id } = await invite(email);
    await microsoftSignIn(email);
    const userId = await userOfMember(id);
    await googleSignIn(email, { sub: `sub-${email}` });
    expect((await methodsOf(userId ?? "")).map((m) => m.provider).sort()).toEqual([
      "google",
      "microsoft",
    ]);
  });

  it("an unverified address never joins accounts, from any provider", async () => {
    const email = fresh("unverified-link");
    const { id } = await invite(email);
    await googleSignIn(email, { sub: `sub-${email}` });
    const userId = await userOfMember(id);
    await microsoftSignIn(email, { tid: WORK_TENANT });
    await googleSignIn(email, { sub: "sub-other", claims: { email_verified: false } });
    expect(await methodsOf(userId ?? "")).toHaveLength(1);
    expect(
      await db().select().from(signInMethods).where(eq(signInMethods.email, email)),
    ).toHaveLength(1);
  });

  it("a second Google account for the same address doesn't take over the first", async () => {
    const email = fresh("two-google");
    const { id } = await invite(email);
    await googleSignIn(email, { sub: "sub-first-holder" });
    const holder = await userOfMember(id);
    const other = await googleSignIn(email, { sub: "sub-second-holder" });
    expect(other.location).toMatch(/error=not_invited/);
    expect(await methodsOf(holder ?? "")).toHaveLength(1);
  });

  it("with two accounts on one address, a new way in starts its own account", async () => {
    const email = fresh("ambiguous");
    await googleSignIn(email, { sub: "sub-amb-1" });
    await googleSignIn(email, { sub: "sub-amb-2" });
    const before = await db().select().from(users).where(eq(users.email, email));
    expect(before).toHaveLength(2);
    await emailSignIn(email);
    const after = await db().select().from(users).where(eq(users.email, email));
    expect(after).toHaveLength(3);
  });

  it("a known way in signs in to its own account even after the address changes", async () => {
    const email = fresh("moved");
    const { id } = await invite(email);
    const oid = crypto.randomUUID();
    await microsoftSignIn(email, { oid });
    const userId = await userOfMember(id);
    const moved = fresh("moved-new");
    const again = await microsoftSignIn(moved, { oid });
    expect(again.session).toBeTruthy();
    const [method] = await methodsOf(userId ?? "");
    expect(method?.email).toBe(moved);
  });
});

describe("ways in, in settings", () => {
  async function account() {
    const email = fresh("settings");
    const { id, team } = await invite(email);
    const google = await googleSignIn(email, { sub: `sub-${email}` });
    const code = await emailSignIn(email);
    return { email, id, team, google: google.session ?? "", code: code.session ?? "" };
  }

  const list = async (token: string) => {
    const res = await call("/api/me/sign-in-methods", { headers: bearer(token) });
    return signInMethodsResponseSchema.parse(await res.json()).methods;
  };

  const remove = (token: string, methodId: string) =>
    call(`/api/me/sign-in-methods/${methodId}`, { method: "DELETE", headers: bearer(token) });

  it("lists each way in, and which one this device used", async () => {
    const { email, google, code } = await account();
    const fromGoogle = await list(google);
    expect(fromGoogle.map((m) => [m.provider, m.email, m.current])).toEqual([
      ["google", email, true],
      ["email", email, false],
    ]);
    expect((await list(code)).find((m) => m.current)?.provider).toBe("email");
  });

  it("removes another way in and signs out every device that used it", async () => {
    const { google, code } = await account();
    const target = (await list(google)).find((m) => m.provider === "email");
    const res = await remove(google, target?.id ?? "");
    expect(res.status).toBe(200);
    expect((await list(google)).map((m) => m.provider)).toEqual(["google"]);
    expect((await call("/api/me", { headers: bearer(code) })).status).toBe(401);
    expect((await call("/api/me", { headers: bearer(google) })).status).toBe(200);
  });

  it("won't remove the way this device signed in with", async () => {
    const { google } = await account();
    const current = (await list(google)).find((m) => m.current);
    const res = await remove(google, current?.id ?? "");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual(errorBody("current_method"));
  });

  it("won't remove the last way in", async () => {
    const email = fresh("last");
    await invite(email);
    const { session } = await emailSignIn(email);
    const [only] = await list(session ?? "");
    const res = await remove(session ?? "", only?.id ?? "");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual(errorBody("last_method"));
  });

  it("someone else's way in is not found", async () => {
    const mine = await account();
    const theirs = await account();
    const target = (await list(theirs.google))[1];
    const res = await remove(mine.google, target?.id ?? "");
    expect(res.status).toBe(404);
    expect(await list(theirs.google)).toHaveLength(2);
  });
});

describe("the team's ways in", () => {
  const setMethods = (memberId: string, methods: unknown) =>
    call("/api/team/sign-in", {
      method: "PATCH",
      body: { methods },
      headers: { authorization: `Bearer ${memberId}` },
    });

  async function ownerSession(
    team: Awaited<ReturnType<typeof makeTeam>>,
    provider: "google" | "email",
  ) {
    const [owner] = await db().select().from(members).where(eq(members.id, team.adminId));
    const userId = ulid();
    const email = fresh("owner");
    await db().insert(users).values({ id: userId, email, name: "Owner", createdAt: Date.now() });
    const methodId = ulid();
    await db()
      .insert(signInMethods)
      .values({
        id: methodId,
        userId,
        provider,
        subject: provider === "email" ? email : `sub-${userId}`,
        email,
        createdAt: Date.now(),
      });
    await db()
      .update(members)
      .set({ userId, email })
      .where(eq(members.id, owner?.id ?? ""));
    const session = await newSession(
      { userId, teamId: team.teamId, memberId: team.adminId, signInMethodId: methodId },
      null,
      Date.now(),
    );
    await db().insert(sessions).values(session.row);
    return session.token;
  }

  it("shows the team's ways in, all three by default", async () => {
    const team = await makeTeam();
    const token = await ownerSession(team, "google");
    const res = await call("/api/team", { headers: bearer(token) });
    expect(teamResponseSchema.parse(await res.json()).signInMethods).toEqual([
      "google",
      "microsoft",
      "email",
    ]);
  });

  it("an owner turns a way off: members signed in that way are signed out, others stay", async () => {
    const team = await makeTeam();
    const owner = await ownerSession(team, "google");
    const email = fresh("member-code");
    await team.addMember("Coder", "member", "invited", null, email);
    const coder = await emailSignIn(email);
    expect((await call("/api/me", { headers: bearer(coder.session ?? "") })).status).toBe(200);

    const res = await setMethods(owner, ["google", "microsoft"]);
    expect(res.status).toBe(200);
    expect((await call("/api/me", { headers: bearer(coder.session ?? "") })).status).toBe(401);
    expect((await call("/api/me", { headers: bearer(owner) })).status).toBe(200);
    const [row] = await db().select().from(teams).where(eq(teams.id, team.teamId));
    expect(row?.signInMethods).toEqual(["google", "microsoft"]);

    // And the next email code for that address can't open this team.
    const again = await emailSignIn(email);
    expect(again.next).toBe("/signin?error=method_not_allowed&allowed=google%2Cmicrosoft");
    expect(again.session).toBeUndefined();
  });

  it("sessions from before step 5.03 count as Google", async () => {
    const team = await makeTeam();
    const owner = await ownerSession(team, "email");
    const [legacy] = await db().select().from(members).where(eq(members.id, team.memberId));
    const userId = ulid();
    await db()
      .insert(users)
      .values({ id: userId, email: fresh("legacy"), name: "L", createdAt: Date.now() });
    await db()
      .update(members)
      .set({ userId })
      .where(eq(members.id, legacy?.id ?? ""));
    const old = await newSession(
      { userId, teamId: team.teamId, memberId: team.memberId },
      null,
      Date.now(),
    );
    await db().insert(sessions).values(old.row);
    expect((await setMethods(owner, ["email"])).status).toBe(200);
    expect((await call("/api/me", { headers: bearer(old.token) })).status).toBe(401);
  });

  it("won't shut out the way the owner is signed in with, or leave no way at all", async () => {
    const team = await makeTeam();
    const owner = await ownerSession(team, "google");
    const res = await setMethods(owner, ["email"]);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual(errorBody("current_method"));
    expect((await setMethods(owner, [])).status).toBe(400);
    expect((await setMethods(owner, ["google", "google"])).status).toBe(400);
    expect((await setMethods(owner, ["google", "passkey"])).status).toBe(400);
  });

  it("only those who change team settings may change it", async () => {
    const team = await makeTeam();
    const res = await call("/api/team/sign-in", {
      method: "PATCH",
      body: { methods: ["google"] },
      headers: bearer((await import("./helpers").then((h) => h.signIn(team.internId))).token),
    });
    expect(res.status).toBe(404);
    const [row] = await db().select().from(teams).where(eq(teams.id, team.teamId));
    expect(row?.signInMethods).toEqual(["google", "microsoft", "email"]);
  });

  it("an invitation isn't linked by a way the team doesn't allow", async () => {
    const email = fresh("strict-invite");
    const { id } = await invite(email, ["google"]);
    const { next, session } = await emailSignIn(email);
    expect(next).toBe("/signin?error=method_not_allowed&allowed=google");
    expect(session).toBeUndefined();
    const [row] = await db().select().from(members).where(eq(members.id, id));
    expect(row).toMatchObject({ status: "invited", userId: null });
    // Google, which the team allows, still works.
    expect((await googleSignIn(email)).location).toBe("/welcome");
  });

  it("signs in to the teams that allow the way, and won't switch to one that doesn't", async () => {
    const email = fresh("two-teams");
    const open = await invite(email);
    const strict = await invite(email, ["google"]);
    const { session } = await emailSignIn(email);
    const me = await call("/api/me", { headers: bearer(session ?? "") });
    expect(((await me.json()) as { member: { id: string } }).member.id).toBe(open.id);
    // The strict team's invitation wasn't linked by the email code.
    const [strictRow] = await db().select().from(members).where(eq(members.id, strict.id));
    expect(strictRow?.status).toBe("invited");

    // Google links it, and a Google session can switch to it; the email-code session can't.
    const google = await googleSignIn(email);
    expect(google.session).toBeTruthy();
    const refused = await call("/api/teams/switch", {
      body: { teamId: strict.team.teamId },
      headers: bearer(session ?? ""),
    });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual(errorBody("sign_in_method_not_allowed"));
  });

  it("is in the audit log", async () => {
    const team = await makeTeam();
    const owner = await ownerSession(team, "google");
    await setMethods(owner, ["google"]);
    const { results } = await env.DB.prepare(
      "SELECT action, target FROM audit_log WHERE team_id = ? AND action = 'sign_in.changed'",
    )
      .bind(team.teamId)
      .all<{ action: string; target: string }>();
    expect(results).toEqual([
      { action: "sign_in.changed", target: JSON.stringify({ methods: ["google"] }) },
    ]);
  });
});

describe("migration 0038", () => {
  it("copies every Google account into sign_in_methods", async () => {
    const migration = env.TEST_MIGRATIONS.find((m) => m.name.startsWith("0038_"));
    const backfill = migration?.queries.find((q) => /INSERT INTO `?sign_in_methods`?/.test(q));
    expect(backfill).toBeDefined();
    const userId = ulid();
    const email = fresh("legacy-google");
    await env.DB.prepare(
      "INSERT INTO users (id, google_sub, email, name, created_at) VALUES (?, ?, ?, 'Legacy', 1)",
    )
      .bind(userId, `legacy-${userId}`, email)
      .run();
    await env.DB.prepare(backfill ?? "").run();
    const rows = await db()
      .select()
      .from(signInMethods)
      .where(and(eq(signInMethods.userId, userId), eq(signInMethods.provider, "google")));
    expect(rows).toMatchObject([{ subject: `legacy-${userId}`, email }]);
  });
});
