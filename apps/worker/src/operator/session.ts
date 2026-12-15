import { and, eq, gt, lt } from "drizzle-orm";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { ulid } from "ulid";
import { type Db, getDb } from "../db/client";
import { operatorSessions } from "../db/schema";
import { sha256Hex } from "../lib/crypto";
import { clientIp } from "../lib/rate-limit";
import { randomToken } from "../auth/sessions";
import type { AppEnv } from "../types";
import { isOperatorEmail } from "./config";

/**
 * Step 5.07: the operator's own session. Short and fixed (an hour, never extended), on its own cookie that only
 * /api/operator receives, with SameSite=Strict so no other site can make the browser use it. Anyone without one, or
 * whose address has left `OPERATOR_EMAILS`, gets the same 404 as an address that doesn't exist.
 */

export const OPERATOR_COOKIE = "tishu_operator";
export const OPERATOR_COOKIE_PATH = "/api/operator";
export const OPERATOR_SESSION_MS = 60 * 60 * 1000;

export type OperatorSession = { id: string; email: string; expiresAt: number };

export type OperatorAppEnv = {
  Bindings: AppEnv["Bindings"];
  Variables: AppEnv["Variables"] & { operator: OperatorSession };
};

export async function startOperatorSession(c: Context, db: Db, email: string, now: number) {
  const token = randomToken();
  const expiresAt = now + OPERATOR_SESSION_MS;
  const session = { id: ulid(now), email: email.toLowerCase(), expiresAt };
  await db.insert(operatorSessions).values({
    ...session,
    tokenHash: await sha256Hex(token),
    createdAt: now,
  });
  setCookie(c, OPERATOR_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: "Strict",
    path: OPERATOR_COOKIE_PATH,
    maxAge: Math.floor(OPERATOR_SESSION_MS / 1000),
  });
  return session;
}

export async function endOperatorSession(c: Context, db: Db, sessionId: string) {
  await db.delete(operatorSessions).where(eq(operatorSessions.id, sessionId));
  deleteCookie(c, OPERATOR_COOKIE, { path: OPERATOR_COOKIE_PATH, secure: true });
}

export async function clearOldOperatorSessions(db: Db, now: number) {
  await db.delete(operatorSessions).where(lt(operatorSessions.expiresAt, now));
}

const notFound = (c: Context) => c.json({ error: "not_found" }, 404);

/**
 * Every /api/operator request. No valid operator session is a 404, never a 401, so the console can't be found by
 * probing. Unknown callers count against the public limit; operators against the per-session one.
 */
export const requireOperator = createMiddleware<OperatorAppEnv>(async (c, next) => {
  const token = getCookie(c, OPERATOR_COOKIE);
  const now = Date.now();
  const db = getDb(c.env);
  const row = token
    ? (
        await db
          .select()
          .from(operatorSessions)
          .where(
            and(
              eq(operatorSessions.tokenHash, await sha256Hex(token)),
              gt(operatorSessions.expiresAt, now),
            ),
          )
      )[0]
    : undefined;

  if (!row || !isOperatorEmail(c.env, row.email)) {
    const { success } = await c.env.PUBLIC_LIMIT.limit({ key: `public:${clientIp(c)}` });
    if (row) await db.delete(operatorSessions).where(eq(operatorSessions.id, row.id));
    if (token !== undefined) {
      deleteCookie(c, OPERATOR_COOKIE, { path: OPERATOR_COOKIE_PATH, secure: true });
    }
    if (!success) {
      c.header("retry-after", "60");
      return c.json({ error: "rate_limited" }, 429);
    }
    return notFound(c);
  }

  const { success } = await c.env.SESSION_LIMIT.limit({ key: `operator:${row.id}` });
  if (!success) {
    c.header("retry-after", "60");
    return c.json({ error: "rate_limited" }, 429);
  }
  c.set("operator", { id: row.id, email: row.email, expiresAt: row.expiresAt });
  await next();
});
