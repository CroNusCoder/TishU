import { TRIAL_PASS_MS } from "@tishu/shared";
import { and, eq, gt, lt } from "drizzle-orm";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { ulid } from "ulid";
import type { Db } from "../db/client";
import { applicants, trialPasses, users } from "../db/schema";
import { sha256Hex } from "../lib/crypto";
import { randomToken } from "./sessions";

/**
 * Step 5.12: an applicant on trial isn't a member and never gets a session. Signing in with the address they applied
 * with gives them this pass instead. It reaches only /api/trial, where they see their trial task and its guide and hand
 * it in. It opens nothing else of any team.
 */
export const TRIAL_COOKIE = "tishu_trial";
export const TRIAL_COOKIE_PATH = "/api/trial";

/** Whether this verified address has a trial waiting anywhere. */
export async function hasTrial(db: Db, email: string) {
  const [row] = await db
    .select({ id: applicants.id })
    .from(applicants)
    .where(and(eq(applicants.email, email.toLowerCase()), eq(applicants.status, "trial")))
    .limit(1);
  return row !== undefined;
}

/** Sets a pass when the account's address has a trial waiting. Returns whether it did. */
export async function issueTrialPassIfDue(
  c: Context,
  db: Db,
  user: { id: string; email: string },
  now: number,
) {
  if (!(await hasTrial(db, user.email))) return false;
  const token = randomToken();
  await db.insert(trialPasses).values({
    id: ulid(now),
    userId: user.id,
    tokenHash: await sha256Hex(token),
    expiresAt: now + TRIAL_PASS_MS,
    createdAt: now,
  });
  setCookie(c, TRIAL_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: TRIAL_COOKIE_PATH,
    maxAge: TRIAL_PASS_MS / 1000,
  });
  return true;
}

export function clearTrialCookie(c: Context) {
  deleteCookie(c, TRIAL_COOKIE, { path: TRIAL_COOKIE_PATH, secure: true });
}

/** The account behind this request's pass, or null when there's none or it has run out. */
export async function readTrialPass(c: Context, db: Db, now: number) {
  const token = getCookie(c, TRIAL_COOKIE);
  if (!token || token.length > 128) return null;
  const [row] = await db
    .select({ passId: trialPasses.id, userId: users.id, name: users.name, email: users.email })
    .from(trialPasses)
    .innerJoin(users, eq(trialPasses.userId, users.id))
    .where(and(eq(trialPasses.tokenHash, await sha256Hex(token)), gt(trialPasses.expiresAt, now)));
  return row ?? null;
}

export async function endTrialPass(db: Db, passId: string) {
  await db.delete(trialPasses).where(eq(trialPasses.id, passId));
}

export async function clearOldTrialPasses(db: Db, now: number) {
  await db.delete(trialPasses).where(lt(trialPasses.expiresAt, now));
}
