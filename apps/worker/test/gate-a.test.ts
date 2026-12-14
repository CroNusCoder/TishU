import { env } from "cloudflare:workers";
import { eq, getTableColumns } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import gitignore from "../../../.gitignore?raw";
import wranglerConfig from "../wrangler.jsonc?raw";
import { SESSION_COOKIE } from "../src/auth/sessions";
import { members, sessions, users } from "../src/db/schema";
import app from "../src/index";
import { describeError } from "../src/lib/http";
import { cookieFrom, startGoogle } from "./google";
import { as, call, db, errorBody, makeTeam, signIn } from "./helpers";

// Gate A: attempts to break sign-in, sessions and access. Each of these started from a suspicion in the code review.

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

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
    const res = await call("/api/auth/signout", {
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

  it.each(["/api/auth/signout", "/api/devices/sign-out-others", "/api/members", "/api/tasks"])(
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
      new Request("https://tishu.test/api/devices/sign-out-others", {
        method: "POST",
        headers: { ...bearer(token), "content-type": "application/json" },
        body: "{}",
      }),
      brokenDb,
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual(errorBody("server_error"));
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
    "/api/auth/google/../../members",
    "/api/auth/google/..%2f..%2fmembers",
    "/api/auth/%2e%2e/members",
    "/api/auth/signout/../../members",
    "/api/health/../members",
    "/api/auth/",
    "/api/auth/members",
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
    await db().update(members).set({ role: "member" }).where(eq(members.id, id));
    expect((await call("/api/members", { headers: bearer(token) })).status).toBe(404);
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

  it("the local seed SQL lives in a gitignored folder", () => {
    expect(gitignore.split(/\r?\n/)).toContain(".wrangler/");
  });
});

describe("gate A, step 1.06 onwards: Google sign-in", () => {
  it("wrangler.jsonc holds no Google client secret", () => {
    expect(wranglerConfig).not.toMatch(/GOOGLE_CLIENT_SECRET|GOCSPX-/);
  });

  it("no Google token is stored: users and sessions have no column for one", () => {
    for (const table of [users, sessions]) {
      const names = Object.values(getTableColumns(table)).map((column) => column.name);
      expect(names.filter((name) => /token|refresh|access/i.test(name))).toEqual(
        table === sessions ? ["token_hash"] : [],
      );
    }
  });

  it("off a developer's machine, Google is sent back to the address the request came to, never a forwarded host", async () => {
    for (const ENVIRONMENT of ["staging", "production"] as const) {
      const res = await app.fetch(
        new Request("https://tishu.test/api/auth/google/start", {
          headers: { "x-forwarded-host": "localhost:5173" },
        }),
        { ...env, ENVIRONMENT, GOOGLE_CLIENT_ID: "real-id", GOOGLE_CLIENT_SECRET: "real-secret" },
      );
      const target = new URL(res.headers.get("location") ?? "");
      expect(target.origin).toBe("https://accounts.google.com");
      expect(target.searchParams.get("redirect_uri")).toBe(
        "https://tishu.test/api/auth/google/callback",
      );
    }
  });

  it.each([
    ["two states", "state=a&state=b&code=c"],
    ["a huge code", `state=a&code=${"c".repeat(5000)}`],
    ["a huge error", `state=a&error=${"e".repeat(300)}`],
    ["no code", "state=a"],
  ])("a callback with %s fails without signing anyone in", async (_label, query) => {
    const res = await call(`/api/auth/google/callback?${query}`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/signin?error=failed");
    expect(res.headers.get("set-cookie") ?? "").not.toMatch(new RegExp(`${SESSION_COOKIE}=[^;]`));
  });

  it("a refused callback clears the flow cookie too", async () => {
    const flow = await startGoogle();
    const wrong = await call(`/api/auth/google/callback?state=not-${flow.state}&code=c`, {
      headers: { cookie: `tishu_google=${flow.flowCookie}` },
    });
    expect(wrong.headers.get("location")).toBe("/signin?error=failed");
    expect(cookieFrom(wrong, "tishu_google")).toBe("");
  });
});
