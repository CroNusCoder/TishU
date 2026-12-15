import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { joinAttempts, waitlist } from "../src/db/schema";
import { WAITLIST_ALL_RULE } from "../src/routes/waitlist";
import { call, db, randomIp } from "./helpers";

const signUp = (body: unknown, ip = randomIp()) =>
  call("/api/waitlist", { body, headers: { "cf-connecting-ip": ip } });

const rows = () => db().select().from(waitlist).orderBy(waitlist.id);

beforeEach(async () => {
  await db().delete(waitlist);
  await db().delete(joinAttempts);
});

describe("waitlist (step 1.18)", () => {
  it("stores a valid signup once, with the email in lower case", async () => {
    const res = await signUp({ email: " Ana@Example.com", teamSize: "2-5", note: "We run a lab" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await rows()).toEqual([
      {
        id: expect.any(String),
        email: "ana@example.com",
        teamSize: "2-5",
        note: "We run a lab",
        approvedAt: null,
        createdAt: expect.any(Number),
      },
    ]);
  });

  it("doesn't store an email twice, keeps the first signup and answers the same", async () => {
    await signUp({ email: "ana@example.com", teamSize: "2-5" });
    const again = await signUp({ email: "ANA@example.com", teamSize: "16+", note: "Again" });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ok: true });
    expect((await rows()).map((r) => [r.email, r.teamSize, r.note])).toEqual([
      ["ana@example.com", "2-5", ""],
    ]);
  });

  it("stores nothing when the hidden honeypot field is filled, and gives the bot the same answer", async () => {
    const res = await signUp({ email: "bot@example.com", teamSize: "1", website: "http://spam" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await rows()).toEqual([]);
  });

  it("refuses a bad email, an unknown team size and extra fields, storing nothing", async () => {
    for (const body of [
      { email: "not-an-email", teamSize: "2-5" },
      { email: "a@b.co", teamSize: "50" },
      { email: "a@b.co", teamSize: "2-5", note: "x".repeat(501) },
      { email: "a@b.co", teamSize: "2-5", teamId: "t1" },
    ]) {
      expect((await signUp(body)).status, JSON.stringify(body).slice(0, 40)).toBe(400);
    }
    expect(await rows()).toEqual([]);
  });

  it("needs no sign-in, and refuses a form posted from another site", async () => {
    expect((await signUp({ email: "a@b.co", teamSize: "1" })).status).toBe(200);
    const res = await call("/api/waitlist", {
      body: { email: "c@d.co", teamSize: "1" },
      headers: { origin: "https://evil.example" },
    });
    expect(res.status).toBe(403);
    expect(await rows()).toHaveLength(1);
  });

  it("holds the per-address limit: the sixth signup in an hour from one address is refused", async () => {
    const ip = randomIp();
    for (let i = 0; i < 5; i += 1) {
      expect((await signUp({ email: `p${i}@example.com`, teamSize: "1" }, ip)).status).toBe(200);
    }
    const sixth = await signUp({ email: "p5@example.com", teamSize: "1" }, ip);
    expect(sixth.status).toBe(429);
    expect(sixth.headers.get("retry-after")).toBe("3600");
    expect(await rows()).toHaveLength(5);
    // Another address still gets in.
    expect((await signUp({ email: "q@example.com", teamSize: "1" })).status).toBe(200);
  });

  it("counts bad requests too, so a flood of junk uses up the limit", async () => {
    const ip = randomIp();
    for (let i = 0; i < 5; i += 1) await signUp({ email: "junk" }, ip);
    expect((await signUp({ email: "real@example.com", teamSize: "1" }, ip)).status).toBe(429);
  });

  it("holds the ceiling for everyone together", async () => {
    const windowStart = Date.now() - (Date.now() % WAITLIST_ALL_RULE.windowMs);
    await db()
      .insert(joinAttempts)
      .values({ ipOrTeamKey: WAITLIST_ALL_RULE.key, windowStart, count: WAITLIST_ALL_RULE.limit });
    expect((await signUp({ email: "late@example.com", teamSize: "1" })).status).toBe(429);
    expect(await rows()).toEqual([]);
    const [counter] = await db()
      .select()
      .from(joinAttempts)
      .where(eq(joinAttempts.ipOrTeamKey, WAITLIST_ALL_RULE.key));
    expect(counter?.count).toBeGreaterThan(WAITLIST_ALL_RULE.limit);
  });
});
