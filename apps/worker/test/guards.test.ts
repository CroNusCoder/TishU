import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { SESSION_COOKIE } from "../src/auth/sessions";
import app from "../src/index";
import { call, errorBody, makeTeam, signIn } from "./helpers";

const SITE = "https://tishu.test";
const CLIP = `/api/clip/${"b".repeat(64)}`;
const clipBody = { data: "QUJD", ttl: 300 };

describe("Origin check on writes", () => {
  it("allows the app's own origin", async () => {
    const res = await call(CLIP, {
      method: "PUT",
      body: clipBody,
      headers: { origin: SITE },
    });
    expect(res.status).toBe(200);
  });

  it.each([
    "https://evil.test",
    "http://tishu.test",
    "https://tishu.test.evil.test",
    "https://tishu.test:8443",
    "null",
  ])("refuses %s", async (origin) => {
    const res = await call(`/api/clip/${"c".repeat(64)}`, {
      method: "PUT",
      body: clipBody,
      headers: { origin },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(errorBody("bad_origin"));
  });

  it("refuses a cross-site write using a session cookie", async () => {
    const team = await makeTeam();
    const { token } = await signIn(team.adminId);
    const res = await call("/api/auth/signout", {
      body: {},
      headers: { origin: "https://evil.test", cookie: `${SESSION_COOKIE}=${token}` },
    });
    expect(res.status).toBe(403);
    // Still signed in.
    expect(
      (await call("/api/me", { headers: { cookie: `${SESSION_COOKIE}=${token}` } })).status,
    ).toBe(200);
  });

  it("refuses a cookie write with no Origin at all", async () => {
    const team = await makeTeam();
    const { token } = await signIn(team.adminId);
    const res = await call("/api/auth/signout", {
      body: {},
      headers: { cookie: `${SESSION_COOKIE}=${token}` },
    });
    expect(res.status).toBe(403);
  });

  it("allows a Bearer write with no Origin, for the phone app", async () => {
    const team = await makeTeam();
    const { token } = await signIn(team.adminId);
    const res = await call("/api/auth/signout", {
      body: {},
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
  });

  it("checks DELETE too", async () => {
    const res = await call(CLIP, { method: "DELETE", headers: { origin: "https://evil.test" } });
    expect(res.status).toBe(403);
  });

  it("doesn't apply to reads", async () => {
    const res = await call("/api/health", { headers: { origin: "https://evil.test" } });
    expect(res.status).toBe(200);
  });

  it("trusts the Vite dev server only when ENVIRONMENT is local", async () => {
    const request = () =>
      new Request(`${SITE}/api/auth/signout`, {
        method: "POST",
        headers: {
          origin: "http://localhost:5173",
          "content-type": "application/json",
          "cf-connecting-ip": "198.51.100.200",
        },
        body: JSON.stringify({}),
      });
    expect((await app.fetch(request(), { ...env, ENVIRONMENT: "local" })).status).toBe(200);
    expect((await app.fetch(request(), { ...env, ENVIRONMENT: "staging" })).status).toBe(403);
    expect((await app.fetch(request(), { ...env, ENVIRONMENT: "production" })).status).toBe(403);
  });
});

describe("JSON requirement on writes", () => {
  const write = (path: string, method: string, contentType?: string) =>
    call(path, {
      method,
      headers: { ...(contentType && { "content-type": contentType }), origin: SITE },
    });

  it.each([
    "text/plain",
    "application/x-www-form-urlencoded",
    "multipart/form-data",
    "application/jsonp",
  ])("refuses %s", async (contentType) => {
    const res = await write("/api/auth/signout", "POST", contentType);
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual(errorBody("json_required"));
  });

  it("refuses a missing content type", async () => {
    expect((await write("/api/auth/signout", "POST")).status).toBe(415);
    expect((await write(CLIP, "PUT")).status).toBe(415);
  });

  it("accepts application/json with a charset", async () => {
    const res = await call(`/api/clip/${"d".repeat(64)}`, {
      method: "PUT",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: undefined,
    });
    // Past the guard: it fails on the empty body instead.
    expect(res.status).toBe(400);
  });

  it("doesn't require a body on DELETE", async () => {
    expect((await write(CLIP, "DELETE")).status).toBe(200);
  });
});
