import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import pageHeaders from "../../web/public/_headers?raw";
import wranglerConfig from "../wrangler.jsonc?raw";
import { RETRY_AFTER_SECONDS } from "../src/lib/rate-limit";
import { errorMessage } from "../src/lib/errors";
import { call, makeTeam, randomIp, signIn } from "./helpers";

// Step 1.08. The staging and production limits per minute, which vitest.config.ts gives these tests: 30
// unauthenticated requests per IP, 300 signed-in requests per session. Each test uses its own IPs and sessions.
const PUBLIC_LIMIT = 30;
const SESSION_LIMIT = 300;

const health = (ip: string) => call("/api/health", { headers: { "cf-connecting-ip": ip } });
const me = (token: string, ip = randomIp()) =>
  call("/api/me", { headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": ip } });

async function useUp(send: () => Promise<Response>, limit: number) {
  // The binding counts asynchronously, so a few extra may slip through, and its minute window may roll over
  // part way. Either way it must refuse within two windows' worth.
  for (let i = 0; i < 2 * limit + 20; i += 1) {
    const res = await send();
    if (res.status === 429) return { res, sent: i + 1 };
    expect(res.status, `request ${i + 1}`).toBeLessThan(400);
  }
  throw new Error("Never limited");
}

describe("rate limits", () => {
  it("an unauthenticated route answers 429 with Retry-After and a plain message once an IP uses up its limit", async () => {
    const ip = randomIp();
    const { res, sent } = await useUp(() => health(ip), PUBLIC_LIMIT);
    expect(sent).toBeGreaterThan(PUBLIC_LIMIT);
    expect(res.headers.get("retry-after")).toBe(String(RETRY_AFTER_SECONDS));
    expect(await res.json()).toMatchObject({
      error: "rate_limited",
      message: errorMessage("rate_limited"),
    });
    // Another address is counted on its own.
    expect((await health(randomIp())).status).toBe(200);
  });

  it("sign-in itself counts as unauthenticated", async () => {
    const ip = randomIp();
    const start = () => call("/api/auth/google/start", { headers: { "cf-connecting-ip": ip } });
    const { res } = await useUp(start, PUBLIC_LIMIT);
    expect(res.status).toBe(429);
  });

  it("a signed-in session has its own limit, whatever addresses it comes from", async () => {
    const team = await makeTeam();
    const first = (await signIn(team.adminId)).token;
    const second = (await signIn(team.adminId)).token;
    const { res, sent } = await useUp(() => me(first), SESSION_LIMIT);
    expect(sent).toBeGreaterThan(SESSION_LIMIT);
    expect(res.headers.get("retry-after")).toBe(String(RETRY_AFTER_SECONDS));
    // The same person on another device, and anyone else, carry on.
    expect((await me(second)).status).toBe(200);
    expect((await me((await signIn(team.internId)).token)).status).toBe(200);
  });

  it("a limited session doesn't use up its address's public limit", async () => {
    const team = await makeTeam();
    const ip = randomIp();
    const token = (await signIn(team.adminId)).token;
    await useUp(() => me(token, ip), SESSION_LIMIT);
    expect((await health(ip)).status).toBe(200);
  });

  it("every environment has all three limiters, and none counts in KV", () => {
    for (const name of ["IP_LIMIT", "PUBLIC_LIMIT", "SESSION_LIMIT"]) {
      expect(wranglerConfig.match(new RegExp(`"name": "${name}"`, "g"))).toHaveLength(3);
      expect(env[name as "IP_LIMIT"]).toBeDefined();
    }
    const ids = [...wranglerConfig.matchAll(/"namespace_id": "(\d+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("request guards", () => {
  it("an oversized body is refused before it is parsed", async () => {
    const team = await makeTeam();
    const token = (await signIn(team.adminId)).token;
    // Not JSON at all: parsing it would answer 400, so a 413 shows the size check came first.
    const res = await exports.default.fetch("https://tishu.test/api/tasks", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "cf-connecting-ip": randomIp(),
      },
      body: "x".repeat(300 * 1024),
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ error: "too_large" });
  });
});

describe("security headers", () => {
  const expectApiHeaders = (res: Response) => {
    expect(res.headers.get("content-security-policy")).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("cache-control")).toBe("no-store");
  };

  it("are on API answers, errors and refusals included", async () => {
    const team = await makeTeam();
    const token = (await signIn(team.adminId)).token;
    expectApiHeaders(await call("/api/health"));
    expectApiHeaders(await me(token));
    expectApiHeaders(await call("/api/me"));
    expectApiHeaders(await call("/api/nope"));
    const ip = randomIp();
    expectApiHeaders((await useUp(() => health(ip), PUBLIC_LIMIT)).res);
  });

  it("HSTS is sent on the real domains only", async () => {
    expect((await call("/api/health")).headers.get("strict-transport-security")).toBeNull();
    const app = (await import("../src/index")).default;
    const res = await app.fetch(
      new Request("https://tishu.test/api/health", { headers: { "cf-connecting-ip": randomIp() } }),
      { ...env, ENVIRONMENT: "production" },
    );
    expect(res.headers.get("strict-transport-security")).toBe("max-age=31536000");
  });

  it("the Worker adds the same page headers as _headers, so pages keep them with the Worker in front", async () => {
    const { PAGE_HEADERS } = await import("../src/page-headers");
    for (const [name, value] of Object.entries(PAGE_HEADERS)) {
      expect(pageHeaders).toContain(`${name}: ${value}`);
    }
    const lines = pageHeaders.split("\n").filter((line) => /^\s+\S+:/.test(line));
    expect(lines).toHaveLength(Object.keys(PAGE_HEADERS).length);
    const res = await call("/tasks");
    expect(res.headers.get("content-security-policy")).toBe(
      PAGE_HEADERS["Content-Security-Policy"],
    );
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });

  it("pages get a strict CSP from _headers: no inline script, no other origins", () => {
    const csp = /Content-Security-Policy: (.*)/.exec(pageHeaders)?.[1] ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|https?:|\*/);
    for (const header of [
      "X-Content-Type-Options: nosniff",
      "Referrer-Policy: no-referrer",
      "Strict-Transport-Security: max-age=31536000",
    ]) {
      expect(pageHeaders).toContain(header);
    }
  });
});
