import { type WaitlistResponse, waitlistRequestSchema } from "@tishu/shared";
import { Hono } from "hono";
import { ulid } from "ulid";
import { takeAttempt, type ThrottleRule } from "../auth/throttle";
import { getDb } from "../db/client";
import { waitlist as waitlistTable } from "../db/schema";
import { parseJson } from "../lib/http";
import { log } from "../lib/log";
import { clientIp } from "../lib/rate-limit";
import type { AppEnv } from "../types";

const MINUTE_MS = 60 * 1000;

/** On top of the per-IP binding every public route has: a person signs up once, so a handful per hour is plenty. */
export const waitlistIpRule = (ip: string): ThrottleRule => ({
  key: `waitlist:ip:${ip}`,
  limit: 5,
  windowMs: 60 * MINUTE_MS,
});

/** A ceiling for everyone together, so a flood from many addresses can't fill the table. */
export const WAITLIST_ALL_RULE: ThrottleRule = {
  key: "waitlist:all",
  limit: 200,
  windowMs: 60 * MINUTE_MS,
};

/** `POST /api/waitlist` (step 1.18). Needs no sign-in, so it is rate limited twice and answers the same every time. */
export const waitlist = new Hono<AppEnv>();

waitlist.post("/", async (c) => {
  const db = getDb(c.env);
  const now = Date.now();
  // Counted before the body is read, so a flood of bad requests uses up the limit too.
  const [ipOk, allOk] = await Promise.all([
    takeAttempt(db, waitlistIpRule(clientIp(c)), now),
    takeAttempt(db, WAITLIST_ALL_RULE, now),
  ]);
  if (!ipOk || !allOk) {
    c.header("retry-after", String(WAITLIST_ALL_RULE.windowMs / 1000));
    return c.json({ error: "rate_limited" }, 429);
  }
  const body = await parseJson(c, waitlistRequestSchema);
  if (body.website) {
    // The honeypot: only a bot fills a field people can't see. It gets the same answer and nothing is kept.
    log.info("Waitlist honeypot caught a signup");
    return c.json<WaitlistResponse>({ ok: true });
  }
  // An email already on the list keeps its first row; the answer doesn't say which happened.
  await db
    .insert(waitlistTable)
    .values({
      id: ulid(now),
      email: body.email,
      teamSize: body.teamSize,
      note: body.note ?? "",
      createdAt: now,
    })
    .onConflictDoNothing({ target: waitlistTable.email });
  return c.json<WaitlistResponse>({ ok: true });
});
