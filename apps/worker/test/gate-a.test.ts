import { pairingCodeResponseSchema } from "@tishu/shared";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import gitignore from "../../../.gitignore?raw";
import wranglerConfig from "../wrangler.jsonc?raw";
import { SESSION_COOKIE } from "../src/auth/sessions";
import { endInternships } from "../src/cron";
import { joinAttempts, members, pairingCodes, sessions } from "../src/db/schema";
import app from "../src/index";
import { describeError } from "../src/lib/http";
import { as, call, db, errorBody, makeTeam, signIn } from "./helpers";

// Gate A: attempts to break sign-in, sessions and access. Each of these started from a suspicion in the code review.

let lastIp = 0;
let ip: string;
beforeEach(async () => {
  ip = `203.0.113.${++lastIp}`;
  await db().delete(joinAttempts).where(eq(joinAttempts.ipOrTeamKey, "pair:all"));
});

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

const newPairingCode = async (token: string) =>
  pairingCodeResponseSchema.parse(
    await (await call("/api/devices/pairing-code", { body: {}, headers: bearer(token) })).json(),
  ).code;

const pair = (code: string, fromIp = ip) =>
  call("/api/pair", { body: { code }, headers: { "cf-connecting-ip": fromIp } });

describe("throttles hold under simultaneous requests", () => {
  it("20 wrong joins at once from one IP get at most 5 real tries", async () => {
    const team = await makeTeam();
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        call("/api/join", {
          body: { teamCode: team.teamCode, memberCode: "2222-2222" },
          headers: { "cf-connecting-ip": ip },
        }),
      ),
    );
    expect(results.filter((r) => r.status === 401).length).toBeLessThanOrEqual(5);
    expect(results.filter((r) => r.status === 429).length).toBeGreaterThanOrEqual(15);
  });

  it("20 wrong pairing guesses at once from one IP get at most 5 real tries", async () => {
    const results = await Promise.all(Array.from({ length: 20 }, () => pair("000000")));
    expect(results.filter((r) => r.status === 401).length).toBeLessThanOrEqual(5);
  });

  it("80 wrong pairing guesses at once from many IPs get at most 50 real tries", async () => {
    const results = await Promise.all(
      Array.from({ length: 80 }, (_, i) => pair("000000", `192.0.2.${i}`)),
    );
    expect(results.filter((r) => r.status === 401).length).toBeLessThanOrEqual(50);
  });
});

describe("a stolen device can't come back", () => {
  it("signing out everywhere kills a pairing code made beforehand", async () => {
    const team = await makeTeam();
    const stolen = await signIn(team.internId);
    const code = await newPairingCode(stolen.token);
    const owner = await signIn(team.internId);
    await call("/api/logout/all", { body: {}, headers: bearer(owner.token) });
    expect((await pair(code)).status).toBe(401);
    expect(await db().select().from(sessions).where(eq(sessions.memberId, team.internId))).toEqual(
      [],
    );
  });

  it("revoking kills a pairing code, even after the member is brought back", async () => {
    const team = await makeTeam();
    const stolen = await signIn(team.internId);
    const code = await newPairingCode(stolen.token);
    await as(team.adminId, `/api/members/${team.internId}/revoke`, { body: {} });

    const res = await as(team.adminId, `/api/members/${team.internId}/code`, { body: {} });
    const { code: memberCode } = (await res.json()) as { code: string };
    const joined = await call("/api/join", {
      body: { teamCode: team.teamCode, memberCode },
      headers: { "cf-connecting-ip": ip },
    });
    expect(joined.status).toBe(200);

    expect((await pair(code)).status).toBe(401);
  });

  it("an ended internship removes unused pairing codes", async () => {
    const team = await makeTeam();
    const stolen = await signIn(team.internId);
    await newPairingCode(stolen.token);
    await db()
      .update(members)
      .set({ endsOn: Date.now() - 1 })
      .where(eq(members.id, team.internId));
    await endInternships(db(), Date.now());
    expect(
      await db().select().from(pairingCodes).where(eq(pairingCodes.memberId, team.internId)),
    ).toEqual([]);
  });
});

describe("Quick Send's read-once rule", () => {
  const url = (id: string) => `/api/clip/${id}`;

  it("a HEAD request doesn't use up a delete-on-open clip", async () => {
    const id = "e".repeat(64);
    await call(url(id), { method: "PUT", body: { data: "QUJD", ttl: 300, burn: true } });
    const head = await call(url(id), { method: "HEAD" });
    expect(head.status).toBe(405);
    const read = await call(url(id));
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ data: "QUJD", burned: true });
  });
});

describe("responses are safe on a shared computer", () => {
  it.each([
    ["health", "/api/health"],
    ["unauthorized", "/api/me"],
    ["clip miss", `/api/clip/${"f".repeat(64)}`],
  ])("%s isn't cacheable and can't be sniffed", async (_label, path) => {
    const res = await call(path);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("signed-in data isn't cacheable", async () => {
    const team = await makeTeam();
    for (const path of ["/api/me", "/api/team", "/api/members", "/api/projects/tree"]) {
      const res = await as(team.adminId, path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("cache-control"), path).toBe("no-store");
      expect(res.headers.get("x-content-type-options"), path).toBe("nosniff");
    }
  });

  it("logging out clears the cookie, keeping its attributes", async () => {
    const team = await makeTeam();
    const { token } = await signIn(team.internId);
    const res = await call("/api/logout", {
      body: {},
      headers: {
        origin: "https://tishu.test",
        cookie: `${SESSION_COOKIE}=${token}`,
      },
    });
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`${SESSION_COOKIE}=;`);
    expect(cookie).toContain("Max-Age=0");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("Secure");
  });

  it("a dead session's cookie is cleared too", async () => {
    const res = await call("/api/me", { headers: { cookie: `${SESSION_COOKIE}=nope` } });
    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie") ?? "").toContain("Max-Age=0");
  });
});

describe("huge bodies", () => {
  const big = "x".repeat(300 * 1024);

  it.each(["/api/join", "/api/pair", "/api/members", "/api/tasks"])(
    "%s refuses one before reading it",
    async (path) => {
      const team = await makeTeam();
      const res = await as(team.adminId, path, { body: { junk: big } });
      expect(res.status).toBe(413);
      expect(await res.json()).toEqual(errorBody("too_large"));
    },
  );

  it("still allows the largest Quick Send clip", async () => {
    const res = await call(`/api/clip/${"1".repeat(64)}`, {
      method: "PUT",
      body: { data: "A".repeat(200_000), ttl: 300 },
    });
    expect(res.status).toBe(200);
  });
});

describe("errors say nothing useful", () => {
  it("a server error is generic", async () => {
    const team = await makeTeam();
    const { token } = await signIn(team.adminId);
    const brokenDb = {
      ...env,
      DB: new Proxy(env.DB, {
        get(target, key) {
          if (key === "prepare") {
            return (query: string) => {
              if (query.includes("insert")) throw new Error("SECRET internal detail");
              return target.prepare(query);
            };
          }
          const value = Reflect.get(target, key) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
    };
    const res = await app.fetch(
      new Request("https://tishu.test/api/devices/pairing-code", {
        method: "POST",
        headers: { ...bearer(token), "content-type": "application/json" },
        body: "{}",
      }),
      brokenDb,
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual(errorBody("server_error"));
  });

  it("with no pepper set, codes can't be made or used: it fails closed", async () => {
    const team = await makeTeam();
    const { token } = await signIn(team.adminId);
    const noPepper = { ...env, CODE_PEPPER: "" };
    const made = await app.fetch(
      new Request("https://tishu.test/api/members", {
        method: "POST",
        headers: { ...bearer(token), "content-type": "application/json" },
        body: JSON.stringify({ name: "X", role: "intern" }),
      }),
      noPepper,
    );
    expect(made.status).toBe(500);
    const joined = await app.fetch(
      new Request("https://tishu.test/api/join", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": ip },
        body: JSON.stringify({ teamCode: team.teamCode, memberCode: "2222-2222" }),
      }),
      noPepper,
    );
    expect(joined.status).toBe(500);
    expect(joined.headers.get("set-cookie")).toBeNull();
  });
});

describe("logs", () => {
  it("leave out query parameters, which Drizzle puts in its error message", () => {
    const error = new Error("Failed query: insert into sessions params: secret-hash", {
      cause: new Error("UNIQUE constraint failed"),
    });
    expect(describeError(error)).toBe("UNIQUE constraint failed");
    expect(describeError(new TypeError("details"))).toBe("TypeError");
  });
});

describe("the public paths can't be used to get around sign-in", () => {
  it.each([
    "/api/clip/..%2fmembers",
    "/api/clip/%2e%2e/members",
    "/api/clip/x/../../members",
    "/api/clip/../members",
    "/api/join/../members",
    "/api/health/../members",
    "/api/join/",
    "/api/health/",
    "//api/members",
    "/api//members",
    "/API/members",
    "/api/members/",
    "/api/members%2f",
  ])("%s returns no member data", async (path) => {
    const team = await makeTeam("Hidden");
    await as(team.adminId, "/api/members");
    const res = await call(path);
    expect(res.status).not.toBe(200);
    const text = await res.text();
    expect(text).not.toContain("Hidden");
    expect(text).not.toContain(team.adminId);
  });
});

describe("a session is only as good as its team", () => {
  it("a session row pointing at a different team than its member is refused", async () => {
    const a = await makeTeam();
    const b = await makeTeam();
    const { token, row } = await signIn(a.adminId);
    await db().update(sessions).set({ teamId: b.teamId }).where(eq(sessions.id, row.id));
    const res = await call("/api/members", { headers: bearer(token) });
    expect(res.status).toBe(401);
  });

  it("changing a member's role takes effect on the next request", async () => {
    const team = await makeTeam();
    const id = await team.addMember("Was admin", "admin");
    const { token } = await signIn(id);
    expect((await call("/api/members", { headers: bearer(token) })).status).toBe(200);
    await db().update(members).set({ role: "intern" }).where(eq(members.id, id));
    expect((await call("/api/members", { headers: bearer(token) })).status).toBe(403);
  });
});

describe("secrets stay out of the repo", () => {
  it("wrangler.jsonc holds no pepper or private VAPID key", () => {
    expect(wranglerConfig).not.toMatch(/CODE_PEPPER|VAPID_PRIVATE/i);
    // A P-256 private key is 43 characters in base64url. The public key, which belongs here, is 87.
    expect(wranglerConfig).not.toMatch(/"[\w-]{43}"/);
    for (const [, value] of wranglerConfig.matchAll(/"VAPID_PUBLIC_KEY":\s*"([^"]*)"/g)) {
      expect(value).toMatch(/^B[\w-]{86}$/);
    }
  });

  it(".dev.vars is gitignored", () => {
    expect(gitignore.split(/\r?\n/)).toContain(".dev.vars");
  });

  it("the local admin code and seed SQL live in a gitignored folder", () => {
    expect(gitignore.split(/\r?\n/)).toContain(".wrangler/");
  });
});
