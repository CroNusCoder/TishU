import { filesHost } from "../src/files-host";
import { ulid } from "ulid";
import { describe, expect, it } from "vitest";
import { app } from "../src/index";
import { call, makeTeam, randomIp, signIn } from "./helpers";
import { ROUTES } from "./route-list";

/** Middleware entries, not routes. */
const MIDDLEWARE = new Set(["ALL /*", "ALL /api/*", "ALL /.well-known/oauth-*"]);

const registered = [...new Set(app.routes.map((r) => `${r.method} ${r.path}`))].filter(
  (key) => !MIDDLEWARE.has(key),
);
const withIds = (path: string) => path.replace(/:[a-zA-Z]+/g, () => ulid()).replace("/*", "/x");
const sessionRoutes = Object.entries(ROUTES)
  .filter(([, row]) => row.access === "session")
  .map(([key]) => key.split(" ") as [string, string])
  .filter(([method]) => method !== "ALL");

const send = (method: string, path: string, headers: Record<string, string> = {}) =>
  call(withIds(path), {
    method,
    headers: { origin: "https://tishu.test", ...headers },
    ...(["POST", "PUT", "PATCH"].includes(method) && { body: {} }),
  });

describe("every /api route", () => {
  it("is in the reviewed list, and the list has nothing that isn't a route", () => {
    expect(registered.filter((key) => !(key in ROUTES))).toEqual([]);
    expect(Object.keys(ROUTES).filter((key) => !registered.includes(key))).toEqual([]);
  });

  it.each(sessionRoutes)("%s %s answers 401 without a session", async (method, path) => {
    const res = await send(method, path);
    expect(res.status).toBe(401);
  });

  it.each(sessionRoutes)("%s %s refuses a made-up token", async (method, path) => {
    const res = await send(method, path, { authorization: `Bearer ${"a".repeat(43)}` });
    expect(res.status).toBe(401);
  });

  it("the per-session rate limit covers every signed-in route", async () => {
    const team = await makeTeam();
    const { token } = await signIn(team.adminId);
    const auth = { authorization: `Bearer ${token}` };
    // Use up this session's limit (300 a minute in tests, as on staging and production), from many addresses.
    const useUpLimit = async () => {
      for (let i = 0; i < 700; i += 1) {
        if ((await call("/api/me", { headers: auth })).status === 429) return true;
      }
      return false;
    };
    expect(await useUpLimit()).toBe(true);
    for (const [method, path] of sessionRoutes) {
      let res = await send(method, path, auth);
      // The limit counts per minute, so a new minute can start partway through the list: use it up again and retry.
      if (res.status !== 429 && (await useUpLimit())) res = await send(method, path, auth);
      expect(res.status, `${method} ${path}`).toBe(429);
    }
  });

  it.each(
    Object.entries(ROUTES)
      .filter(([key, row]) => row.access === "operator" && !key.startsWith("ALL "))
      .map(([key]) => key.split(" ") as [string, string]),
  )(
    "%s %s is a 404 without an operator session, even with a team session",
    async (method, path) => {
      expect((await send(method, path)).status).toBe(404);
      const team = await makeTeam();
      const { token } = await signIn(team.adminId);
      expect((await send(method, path, { authorization: `Bearer ${token}` })).status).toBe(404);
    },
  );

  it("the signed-out rate limit covers every public route", async () => {
    const ip = randomIp();
    const from = { "cf-connecting-ip": ip };
    let limited = false;
    for (let i = 0; i < 100 && !limited; i += 1) {
      limited = (await call("/api/health", { headers: from })).status === 429;
    }
    expect(limited).toBe(true);
    const publicRoutes = Object.entries(ROUTES)
      .filter(
        ([key, row]) =>
          (row.access === "public" || row.access === "operator") &&
          !row.limit &&
          !key.startsWith("ALL "),
      )
      .map(([key]) => key.split(" ") as [string, string]);
    for (const [method, path] of publicRoutes) {
      const res = await send(method, path, from);
      expect(res.status, `${method} ${path}`).toBe(429);
    }
  });
});

describe("the connector's signed-out routes", () => {
  it("all share the connector's per-address limit", async () => {
    const from = { "cf-connecting-ip": randomIp() };
    let limited = false;
    for (let i = 0; i < 400 && !limited; i += 1) {
      limited =
        (await call("/.well-known/oauth-authorization-server", { headers: from })).status === 429;
    }
    expect(limited).toBe(true);
    const routes = Object.entries(ROUTES)
      .filter(([key, row]) => row.limit === "oauth" && !key.startsWith("ALL "))
      .map(([key]) => key.split(" ") as [string, string]);
    for (const [method, path] of routes) {
      const res = await send(method, path, from);
      expect(res.status, `${method} ${path}`).toBe(429);
    }
  });
});

// Gate C: the files hostname is reviewed too. It serves only signed file links; everything else is a 404.
const FILES_HOST_ROUTES = {
  "GET /f/:id": "a signed link, checked and unexpired, from the files hostname only",
  "GET /x/:id":
    "step 5.06: a signed export link (its own signing scope), for a ready, unexpired export",
  "ALL /*": "rate limit by IP, then 404 for anything else",
};

describe("the files hostname", () => {
  it("has only the reviewed routes", () => {
    const keys = [...new Set(filesHost.routes.map((r) => `${r.method} ${r.path}`))];
    expect(keys.sort()).toEqual(Object.keys(FILES_HOST_ROUTES).sort());
  });
});
