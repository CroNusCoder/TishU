import { and, eq, gt, lt } from "drizzle-orm";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { ulid } from "ulid";
import type { Db } from "../db/client";
import { setupGrants, users } from "../db/schema";
import { sha256Hex } from "../lib/crypto";
import { randomToken } from "./sessions";

/**
 * Step 5.01: a signed-in Google account with no team gets this instead of a session. It reaches only /api/setup, where
 * it lets them see whether they may create a team and create one. It never opens any team's data.
 */
export const SETUP_COOKIE = "tishu_setup";
export const SETUP_COOKIE_PATH = "/api/setup";
export const SETUP_GRANT_MS = 30 * 60 * 1000;

export async function issueSetupGrant(
  db: Db,
  userId: string,
  now: number,
  signInMethodId: string | null = null,
) {
  const token = randomToken();
  await db.insert(setupGrants).values({
    id: ulid(now),
    userId,
    signInMethodId,
    tokenHash: await sha256Hex(token),
    expiresAt: now + SETUP_GRANT_MS,
    createdAt: now,
  });
  return token;
}

export function setSetupCookie(c: Context, token: string) {
  setCookie(c, SETUP_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: SETUP_COOKIE_PATH,
    maxAge: SETUP_GRANT_MS / 1000,
  });
}

export function clearSetupCookie(c: Context) {
  deleteCookie(c, SETUP_COOKIE, { path: SETUP_COOKIE_PATH, secure: true });
}

/** The account behind this request's grant, or null when there's none or it has run out. */
export async function readSetupGrant(c: Context, db: Db, now: number) {
  const token = getCookie(c, SETUP_COOKIE);
  if (!token || token.length > 128) return null;
  const [row] = await db
    .select({
      grantId: setupGrants.id,
      id: users.id,
      name: users.name,
      email: users.email,
      signInMethodId: setupGrants.signInMethodId,
    })
    .from(setupGrants)
    .innerJoin(users, eq(setupGrants.userId, users.id))
    .where(and(eq(setupGrants.tokenHash, await sha256Hex(token)), gt(setupGrants.expiresAt, now)));
  return row ?? null;
}

export async function endSetupGrant(db: Db, grantId: string) {
  await db.delete(setupGrants).where(eq(setupGrants.id, grantId));
}

export async function clearOldSetupGrants(db: Db, now: number) {
  await db.delete(setupGrants).where(lt(setupGrants.expiresAt, now));
}
