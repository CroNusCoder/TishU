import { meResponseSchema } from "@tishu/shared";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { type GoogleIdentity, pkceChallenge, safeReturnTo, verifyClaims } from "../src/auth/google";
import { signInWithGoogle } from "../src/auth/signin";
import { auditLog, members, sessions, users } from "../src/db/schema";
import app from "../src/index";
import type { Runtime } from "../src/notify";
import { as, call, db, makeTeam, signIn } from "./helpers";
import { bearer, CLIENT_ID, cookieFrom, googleSignIn, startGoogle } from "./google";

// Storage is shared within this file, so every test uses its own addresses.
let n = 0;
const fresh = (label: string) => `${label}-${++n}-${Date.now()}@example.com`;

const failed = (location: string) => expect(location).toBe("/signin?error=failed");

async function invite(email: string, options: { role?: "lead" | "member" } = {}) {
  const team = await makeTeam(`T${++n}`);
  const id = await team.addMember("Invitee", options.role ?? "member", "invited", null, email);
  return { team, id };
}

const me = async (token: string | undefined) => {
  const res = await call("/api/me", { headers: bearer(token ?? "") });
  return { status: res.status, body: res.ok ? meResponseSchema.parse(await res.json()) : null };
};

describe("GET /api/auth/google/start", () => {
  it("sends them to Google with state, nonce, PKCE and the account chooser", async () => {
    const { res, location, flowCookie, state, nonce } = await startGoogle();
    expect(res.status).toBe(302);
    expect(location.origin + location.pathname).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
    const params = location.searchParams;
    expect(params.get("client_id")).toBe(CLIENT_ID);
    expect(params.get("redirect_uri")).toBe("https://tishu.test/api/auth/google/callback");
    expect(params.get("response_type")).toBe("code");
    expect(params.get("scope")).toBe("openid email profile");
    expect(params.get("prompt")).toBe("select_account");
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(state).not.toBe(nonce);

    // The verifier stays in the cookie; only its hash goes to Google.
    const flow = JSON.parse(atob(flowCookie.replace(/-/g, "+").replace(/_/g, "/"))) as {
      verifier: string;
      state: string;
    };
    expect(flow.state).toBe(state);
    expect(params.get("code_challenge")).toBe(await pkceChallenge(flow.verifier));
    expect(location.toString()).not.toContain(flow.verifier);
  });

  it("keeps the flow in a short-lived, locked-down cookie", async () => {
    const { res } = await startGoogle();
    const header = res.headers.getSetCookie().find((c) => c.startsWith("tishu_google=")) ?? "";
    expect(header).toContain("HttpOnly");
    expect(header).toContain("Secure");
    expect(header).toContain("SameSite=Lax");
    expect(header).toContain("Max-Age=600");
    expect(header).toContain("Path=/api/auth/google");
  });

  it("starts a new flow each time", async () => {
    const a = await startGoogle();
    const b = await startGoogle();
    expect(a.state).not.toBe(b.state);
    expect(a.nonce).not.toBe(b.nonce);
  });

  it("is off, not broken, when no Google client is set up", async () => {
    const res = await app.fetch(new Request("https://tishu.test/api/auth/google/start"), {
      ...env,
      GOOGLE_CLIENT_ID: "",
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/signin?error=unavailable");
  });

  it("never uses the local stand-in for Google outside local development", async () => {
    for (const ENVIRONMENT of ["staging", "production"] as const) {
      const fakeEnv = {
        ...env,
        ENVIRONMENT,
        GOOGLE_CLIENT_ID: "fake",
        GOOGLE_CLIENT_SECRET: "fake",
      };
      const start = await app.fetch(
        new Request("https://tishu.test/api/auth/google/start"),
        fakeEnv,
      );
      expect(start.headers.get("location")).toBe("/signin?error=unavailable");
      for (const path of ["/api/auth/google/fake", "/api/auth/google/fake/approve"]) {
        const res = await app.fetch(new Request(`https://tishu.test${path}`), fakeEnv);
        expect(res.status, `${ENVIRONMENT} ${path}`).toBe(404);
      }
    }
    // With a real client id, even locally, there's no stand-in either.
    const res = await app.fetch(new Request("https://tishu.test/api/auth/google/fake"), {
      ...env,
      ENVIRONMENT: "local",
    });
    expect(res.status).toBe(404);
  });
});

describe("GET /api/auth/google/callback", () => {
  it("first sign-in links the invited member, signs them in and shows the welcome screen", async () => {
    const email = fresh("first");
    const { team, id } = await invite(email);
    const { res, location, session, requests } = await googleSignIn(email, { sub: "sub-first" });

    expect(res.status).toBe(302);
    expect(location).toBe("/welcome");
    const [member] = await db().select().from(members).where(eq(members.id, id));
    expect(member?.status).toBe("active");
    const [user] = await db().select().from(users).where(eq(users.googleSub, "sub-first"));
    expect(member?.userId).toBe(user?.id);
    expect(user).toMatchObject({ email, name: "Signed In Person", currentTeamId: team.teamId });

    const result = await me(session);
    expect(result.status).toBe(200);
    expect(result.body?.member.id).toBe(id);

    // The code went to Google with the PKCE verifier and our secret, and nothing of Google's was kept.
    const sent = new URLSearchParams(requests[0]?.body);
    expect(sent.get("grant_type")).toBe("authorization_code");
    expect(sent.get("code")).toBe("one-time-code");
    expect(sent.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(sent.get("client_secret")).toBe(env.GOOGLE_CLIENT_SECRET);
    const everything = JSON.stringify([
      await db().select().from(users),
      await db().select().from(sessions),
    ]);
    expect(everything).not.toContain("not-kept");
    expect(everything).not.toContain("one-time-code");

    const [joined] = await db().select().from(auditLog).where(eq(auditLog.target, id));
    expect(joined?.action).toBe("member.joined");
  });

  it("sets a session cookie: HttpOnly, Secure, Lax, 90 days, and only its hash is stored", async () => {
    const email = fresh("cookie");
    await invite(email);
    const { res, session } = await googleSignIn(email);
    const header = res.headers.getSetCookie().find((c) => c.startsWith("tishu_session=")) ?? "";
    expect(header).toContain("HttpOnly");
    expect(header).toContain("Secure");
    expect(header).toContain("SameSite=Lax");
    expect(header).toContain(`Max-Age=${90 * 24 * 60 * 60}`);
    expect(session).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = JSON.stringify(await db().select().from(sessions));
    expect(stored).not.toContain(session);
    // The flow cookie is used up.
    expect(cookieFrom(res, "tishu_google")).toBe("");
  });

  it("a later sign-in finds them by Google's id, even with a new address on the account", async () => {
    const email = fresh("later");
    const { id } = await invite(email);
    await googleSignIn(email, { sub: "sub-later" });

    const again = await googleSignIn(fresh("renamed"), { sub: "sub-later" });
    // With nowhere asked for, the app opens on their start page, which the web app picks by role.
    expect(again.location).toBe("/?from=start");
    expect((await me(again.session)).body?.member.id).toBe(id);
    expect(await db().select().from(users).where(eq(users.googleSub, "sub-later"))).toHaveLength(1);
  });

  it("comes back to a safe returnTo, and ignores an unsafe one", async () => {
    const email = fresh("return");
    await invite(email);
    await googleSignIn(email, { sub: "sub-return" });

    const safe = await googleSignIn(email, { sub: "sub-return", returnTo: "/tasks?view=mine" });
    expect(safe.location).toBe("/tasks?view=mine");
    for (const returnTo of [
      "https://evil.test/",
      "//evil.test",
      "/\\evil.test",
      "\\\\evil.test",
      "/%2f%2fevil.test",
      "javascript:alert(1)",
      "/api/members",
      "tasks",
    ]) {
      const result = await googleSignIn(email, { sub: "sub-return", returnTo });
      expect(result.location, returnTo).toBe("/?from=start");
    }
  });

  it("refuses a wrong state", async () => {
    const email = fresh("state");
    await invite(email);
    const result = await googleSignIn(email, { state: (real) => `${real.slice(0, -1)}x` });
    failed(result.location);
    expect(result.session).toBeUndefined();
    expect(result.requests).toHaveLength(0);
  });

  it("refuses a callback with no flow cookie", async () => {
    const res = await call("/api/auth/google/callback?state=abc&code=xyz");
    expect(res.headers.get("location")).toBe("/signin?error=failed");
  });

  it("refuses a wrong nonce", async () => {
    const email = fresh("nonce");
    await invite(email);
    failed((await googleSignIn(email, { claims: { nonce: "someone-elses" } })).location);
    failed((await googleSignIn(email, { claims: { nonce: undefined } })).location);
  });

  it("refuses a wrong audience", async () => {
    const email = fresh("aud");
    await invite(email);
    failed((await googleSignIn(email, { claims: { aud: "another-app" } })).location);
    failed((await googleSignIn(email, { claims: { aud: [CLIENT_ID, "another-app"] } })).location);
  });

  it("refuses a wrong issuer", async () => {
    const email = fresh("iss");
    await invite(email);
    failed((await googleSignIn(email, { claims: { iss: "https://evil.test" } })).location);
  });

  it("refuses an expired token", async () => {
    const email = fresh("expired");
    await invite(email);
    const exp = Math.floor(Date.now() / 1000) - 1;
    failed((await googleSignIn(email, { claims: { exp } })).location);
  });

  it("refuses an unverified email", async () => {
    const email = fresh("unverified");
    const { id } = await invite(email);
    failed((await googleSignIn(email, { claims: { email_verified: false } })).location);
    failed((await googleSignIn(email, { claims: { email_verified: undefined } })).location);
    const [member] = await db().select().from(members).where(eq(members.id, id));
    expect(member).toMatchObject({ status: "invited", userId: null });
  });

  it("says when they cancelled at Google", async () => {
    const flow = await startGoogle();
    const res = await call(`/api/auth/google/callback?state=${flow.state}&error=access_denied`, {
      headers: { cookie: `tishu_google=${flow.flowCookie}` },
    });
    expect(res.headers.get("location")).toBe("/signin?error=cancelled");
  });

  it("fails cleanly when Google's token endpoint refuses the code", async () => {
    const email = fresh("refused");
    await invite(email);
    failed((await googleSignIn(email, { tokenStatus: 400 })).location);
  });

  it("an uninvited address gets no session, and is told which account it used", async () => {
    const email = fresh("stranger");
    const result = await googleSignIn(email);
    expect(result.session).toBeUndefined();
    const url = new URL(result.location, "https://tishu.test");
    expect(url.pathname).toBe("/signin");
    expect(url.searchParams.get("error")).toBe("not_invited");
    expect(url.searchParams.get("account")).toBe(email);
  });

  it("a revoked member gets no session, and isn't re-activated", async () => {
    const email = fresh("revoked");
    const team = await makeTeam(`T${++n}`);
    const id = await team.addMember("Gone", "member", "revoked", null, email);
    const result = await googleSignIn(email);
    expect(result.location).toMatch(/error=not_invited/);
    const [member] = await db().select().from(members).where(eq(members.id, id));
    expect(member?.status).toBe("revoked");
  });

  it("an ended member gets no session, by status or by a passed end date", async () => {
    const a = fresh("ended");
    const teamA = await makeTeam(`T${++n}`);
    await teamA.addMember("Ended", "member", "ended", null, a);
    expect((await googleSignIn(a)).location).toMatch(/error=not_invited/);

    const b = fresh("past-end");
    const teamB = await makeTeam(`T${++n}`);
    const id = await teamB.addMember("Past", "member", "invited", Date.now() - 1000, b);
    expect((await googleSignIn(b)).location).toMatch(/error=not_invited/);
    const [member] = await db().select().from(members).where(eq(members.id, id));
    expect(member?.status).toBe("invited");
  });

  it("a member linked to another account is never re-linked", async () => {
    const email = fresh("linked");
    const { id } = await invite(email);
    await googleSignIn(email, { sub: "sub-owner-of-row" });

    // Someone else's Google account now carries the same address.
    const other = await googleSignIn(email, { sub: "sub-somebody-else" });
    expect(other.location).toMatch(/error=not_invited/);
    expect(other.session).toBeUndefined();
    const [member] = await db().select().from(members).where(eq(members.id, id));
    const [owner] = await db().select().from(users).where(eq(users.googleSub, "sub-owner-of-row"));
    expect(member?.userId).toBe(owner?.id);
  });

  it("two accounts with the same address signing in at once: exactly one gets the membership", async () => {
    const email = fresh("race");
    const { id } = await invite(email);
    const runtime: Runtime = { db: db(), keys: {}, waitUntil: () => undefined };
    const identity = (sub: string): GoogleIdentity => ({
      sub,
      email,
      name: "Racer",
      avatarUrl: null,
    });
    const now = Date.now();
    const results = await Promise.all([
      signInWithGoogle(runtime, identity("sub-race-a"), now),
      signInWithGoogle(runtime, identity("sub-race-b"), now),
    ]);
    const winners = results.filter((result) => result.kind === "signed_in");
    expect(winners).toHaveLength(1);
    expect(results.filter((result) => result.kind === "not_invited")).toHaveLength(1);
    const [member] = await db().select().from(members).where(eq(members.id, id));
    expect(member?.userId).toBe(winners[0]?.kind === "signed_in" ? winners[0].userId : "none");
    const joined = await db()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "member.joined"), eq(auditLog.target, id)));
    expect(joined).toHaveLength(1);
  });

  it("after Reset sign-in, the next account with the address links afresh", async () => {
    const email = fresh("reset");
    const { team, id } = await invite(email);
    const first = await googleSignIn(email, { sub: "sub-reset-old" });
    const reset = await as(team.adminId, `/api/members/${id}/reset-sign-in`, {
      body: {},
      headers: { origin: "https://tishu.test" },
    });
    expect(reset.status).toBe(200);
    expect((await me(first.session)).status).toBe(401);

    const second = await googleSignIn(email, { sub: "sub-reset-new" });
    expect(second.location).toBe("/welcome");
    expect((await me(second.session)).body?.member.id).toBe(id);
    expect((await me(first.session)).status).toBe(401);
  });

  it("a user invited to two teams gets both memberships", async () => {
    const email = fresh("two-teams");
    const one = await invite(email);
    const two = await invite(email, { role: "lead" });
    const result = await googleSignIn(email, { sub: "sub-two-teams" });
    expect(result.location).toBe("/welcome");

    const [user] = await db().select().from(users).where(eq(users.googleSub, "sub-two-teams"));
    const rows = await db()
      .select()
      .from(members)
      .where(eq(members.userId, user?.id ?? ""));
    expect(rows.map((r) => r.id).sort()).toEqual([one.id, two.id].sort());
    expect(rows.every((r) => r.status === "active")).toBe(true);
    // The session opens one team: the oldest membership, since they haven't used either yet.
    expect((await me(result.session)).body?.member.id).toBe(one.id);
  });

  it("opens the team they used last, if they're still active there", async () => {
    const email = fresh("current");
    const one = await invite(email);
    const two = await invite(email);
    const first = await googleSignIn(email, { sub: "sub-current" });
    expect((await me(first.session)).body?.member.id).toBe(one.id);

    await db()
      .update(users)
      .set({ currentTeamId: two.team.teamId })
      .where(eq(users.googleSub, "sub-current"));
    const again = await googleSignIn(email, { sub: "sub-current" });
    expect((await me(again.session)).body?.member.id).toBe(two.id);

    // Revoked from the second team: back to the first.
    await db().update(members).set({ status: "revoked" }).where(eq(members.id, two.id));
    const third = await googleSignIn(email, { sub: "sub-current" });
    expect((await me(third.session)).body?.member.id).toBe(one.id);
  });

  it("gives a busy address a rest after 20 failures", async () => {
    const ip = "203.0.113.77";
    const statuses: string[] = [];
    for (let i = 0; i < 22; i++) {
      const res = await call("/api/auth/google/callback?state=x&code=y", {
        headers: { "cf-connecting-ip": ip },
      });
      statuses.push(res.headers.get("location") ?? "");
    }
    expect(statuses.slice(0, 20).every((l) => l === "/signin?error=failed")).toBe(true);
    expect(statuses.slice(20)).toEqual(["/signin?error=too_many", "/signin?error=too_many"]);
  });
});

describe("sessions after Google sign-in", () => {
  it("a session stops working once its membership is unlinked from the account", async () => {
    const team = await makeTeam(`T${++n}`);
    const { token } = await signIn(team.internId);
    await db().update(members).set({ userId: null }).where(eq(members.id, team.internId));
    expect((await me(token)).status).toBe(401);
  });

  it("a member of team A gets 404 on team B's task and project", async () => {
    const a = await makeTeam(`A${++n}`);
    const b = await makeTeam(`B${++n}`);
    const created = await as(b.adminId, "/api/tasks", {
      body: { title: "B's secret task", projectId: b.projectA },
      headers: { origin: "https://tishu.test" },
    });
    expect(created.status).toBe(201);
    const task = (await created.json()) as { id: string };

    for (const id of [a.adminId, a.memberId, a.internId]) {
      const taskRes = await as(id, `/api/tasks/${task.id}`);
      expect(taskRes.status).toBe(404);
      const projectRes = await as(id, `/api/projects/${b.projectA}`);
      expect(projectRes.status).toBe(404);
    }
  });
});

describe("safeReturnTo", () => {
  it.each(["/", "/tasks", "/tasks/abc?x=1#top", "/map"])("keeps %s", (value) => {
    expect(safeReturnTo(value)).toBe(value);
  });

  it.each([
    "",
    "tasks",
    "//evil.test",
    "/\\evil.test",
    "/%2F%2Fevil.test",
    "/\tevil",
    "/\nevil",
    "https://evil.test",
    "/api/me",
    `/${"a".repeat(600)}`,
  ])("drops %j", (value) => {
    expect(safeReturnTo(value)).toBeNull();
  });
});

describe("verifyClaims", () => {
  const base = {
    iss: "https://accounts.google.com",
    aud: "client",
    sub: "123",
    exp: Math.floor(Date.now() / 1000) + 60,
    nonce: "n",
    email: " Person@Example.COM ",
    email_verified: true,
  };
  const expected = { clientId: "client", nonce: "n", now: Date.now(), fake: false };

  it("lowercases the address and falls back to it for a name", () => {
    expect(verifyClaims(base, expected)).toEqual({
      sub: "123",
      email: "person@example.com",
      name: "person",
      avatarUrl: null,
    });
  });

  it("accepts Google's older issuer spelling and a string true", () => {
    expect(() =>
      verifyClaims({ ...base, iss: "accounts.google.com", email_verified: "true" }, expected),
    ).not.toThrow();
  });

  it("keeps only an https picture", () => {
    expect(
      verifyClaims({ ...base, picture: "http://x.test/a.png" }, expected).avatarUrl,
    ).toBeNull();
    expect(verifyClaims({ ...base, picture: "https://x.test/a.png" }, expected).avatarUrl).toBe(
      "https://x.test/a.png",
    );
  });
});
