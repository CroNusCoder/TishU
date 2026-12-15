import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { ulid } from "ulid";
import { type Db, getDb } from "../db/client";
import { members, sessions, teams } from "../db/schema";
import { sha256Hex } from "../lib/crypto";
import { apiError } from "../lib/http";
import { authForCaller } from "../connector/caller";
import type { AppEnv } from "../types";
import { loadAllowedProjectIds, loadOwnBranchIds } from "./access";

const HOUR_MS = 60 * 60 * 1000;
export const SESSION_DAYS = 90;
const SESSION_MS = SESSION_DAYS * 24 * HOUR_MS;
export const SESSION_COOKIE = "tishu_session";

// Sliding the expiry on every request would be a D1 write per request; once an hour is plenty over 90 days.
const SLIDE_AFTER_MS = HOUR_MS;

export const sessionExpiry = (now: number, endsOn: number | null) =>
  endsOn === null ? now + SESSION_MS : Math.min(now + SESSION_MS, endsOn);

/** 256 random bits, base64url. */
export function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function newSession(
  ids: { userId: string; teamId: string; memberId: string; signInMethodId?: string | null },
  endsOn: number | null,
  now: number,
  deviceName: string | null = null,
) {
  const token = randomToken();
  const expiresAt = sessionExpiry(now, endsOn);
  return {
    token,
    expiresAt,
    row: {
      id: ulid(now),
      userId: ids.userId,
      teamId: ids.teamId,
      memberId: ids.memberId,
      tokenHash: await sha256Hex(token),
      deviceName,
      signInMethodId: ids.signInMethodId ?? null,
      lastSeenAt: now,
      expiresAt,
      createdAt: now,
    },
  };
}

export function setSessionCookie(c: Context, token: string, expiresAt: number, now: number) {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/",
    maxAge: Math.floor((expiresAt - now) / 1000),
  });
}

export function clearSessionCookie(c: Context) {
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true });
}

export function readToken(c: Context) {
  const header = c.req.header("authorization");
  if (header?.startsWith("Bearer ")) return header.slice("Bearer ".length);
  return getCookie(c, SESSION_COOKIE);
}

export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  // Step 3.01: a tool call through the Claude connector. Only the /mcp handler sets this, after checking the access
  // token, for the request it makes itself; nothing from outside can.
  const caller = c.env.CONNECTOR_CALLER;
  if (caller) {
    c.set("auth", authForCaller(getDb(c.env), caller));
    return next();
  }

  const token = readToken(c);
  if (!token) throw apiError(401, "unauthorized");

  const db = getDb(c.env);
  const now = Date.now();
  const [row] = await db
    .select({ session: sessions, member: members, team: teams })
    .from(sessions)
    .innerJoin(members, eq(sessions.memberId, members.id))
    .innerJoin(teams, eq(sessions.teamId, teams.id))
    .where(and(eq(sessions.tokenHash, await sha256Hex(token)), eq(members.teamId, teams.id)));

  const ended = row?.member.endsOn != null && row.member.endsOn <= now;
  // A membership unlinked from this account (Reset sign-in, or a new email) no longer lets the account in.
  const unlinked = row !== undefined && row.member.userId !== row.session.userId;
  if (!row || row.session.expiresAt <= now || row.member.status !== "active" || ended || unlinked) {
    if (row) await db.delete(sessions).where(eq(sessions.id, row.session.id));
    if (getCookie(c, SESSION_COOKIE) !== undefined) clearSessionCookie(c);
    // Returned rather than thrown: a thrown error's response would lose the cookie above.
    return c.json({ error: "unauthorized" }, 401);
  }

  if (now - row.session.lastSeenAt >= SLIDE_AFTER_MS) {
    const expiresAt = sessionExpiry(now, row.member.endsOn);
    await db
      .update(sessions)
      .set({ lastSeenAt: now, expiresAt })
      .where(eq(sessions.id, row.session.id));
    if (getCookie(c, SESSION_COOKIE) === token) setSessionCookie(c, token, expiresAt, now);
  }

  let allowed: Promise<string[]> | undefined;
  let ownBranches: Promise<string[]> | undefined;
  c.set("auth", {
    sessionId: row.session.id,
    userId: row.session.userId,
    signInMethodId: row.session.signInMethodId,
    member: row.member,
    team: row.team,
    allowedProjectIds: () => (allowed ??= loadAllowedProjectIds(db, row.member, row.team.id)),
    ownBranchIds: () => (ownBranches ??= loadOwnBranchIds(db, row.member, row.team.id)),
    via: null,
  });
  await next();
});

/** D1 allows 100 bound parameters a statement; the team id and the time take three. */
const LIVE_CHECK_CHUNK = 90;

/**
 * Step 3.08: which of these sessions would still get past `requireAuth` now, with their member's end date. The live
 * room asks after anyone is signed out, revoked, ended or unlinked, and closes the sockets of the rest.
 */
export async function liveSessions(db: Db, teamId: string, sessionIds: string[], now: number) {
  const alive = new Map<string, number | null>();
  for (let start = 0; start < sessionIds.length; start += LIVE_CHECK_CHUNK) {
    const chunk = sessionIds.slice(start, start + LIVE_CHECK_CHUNK);
    const rows = await db
      .select({ id: sessions.id, endsOn: members.endsOn })
      .from(sessions)
      .innerJoin(members, eq(sessions.memberId, members.id))
      .where(
        and(
          inArray(sessions.id, chunk),
          eq(sessions.teamId, teamId),
          eq(members.teamId, teamId),
          eq(members.status, "active"),
          eq(members.userId, sessions.userId),
          gt(sessions.expiresAt, now),
          or(isNull(members.endsOn), gt(members.endsOn, now)),
        ),
      );
    for (const row of rows) alive.set(row.id, row.endsOn);
  }
  return alive;
}
