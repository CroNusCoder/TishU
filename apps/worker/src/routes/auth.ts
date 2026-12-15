import {
  DEFAULT_QUIET_HOURS,
  type LanguageCode,
  readTeamLanguages,
  updatePreferencesRequestSchema,
  type MeResponse,
  type SignInMethodsResponse,
} from "@tishu/shared";
import { and, asc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { sha256Hex } from "../lib/crypto";
import { allowed, settingsOf } from "../auth/permissions";
import { billingWarningFor } from "../billing/apply";
import { clearSessionCookie, readToken } from "../auth/sessions";
import { type Db, getDb } from "../db/client";
import {
  auditLog,
  members,
  projects,
  pushSubscriptions,
  sessions,
  signInMethods,
} from "../db/schema";
import { log } from "../lib/log";
import { apiError, parseJson } from "../lib/http";
import type { AppEnv } from "../types";
import { afterResponse, liveRooms } from "../live/announce";

async function projectNames(db: Db, teamId: string, ids: string[]) {
  if (ids.length === 0) return [];
  const rows = await db
    .select({ id: projects.id, name: projects.name, sort: projects.sort })
    .from(projects)
    .where(and(eq(projects.teamId, teamId), inArray(projects.id, ids)));
  // Sorted here: D1 counts rows SQLite sorts as rows read, and this runs on every Home load.
  return rows.sort((a, b) => a.sort - b.sort).map(({ id, name }) => ({ id, name }));
}

/** Step 4.03: a member's reading language counts only while the team still offers it. */
function preferredLanguageOf(
  member: { preferredLanguage: string | null },
  team: { aiLanguages: unknown },
) {
  const offered = readTeamLanguages(team.aiLanguages);
  return offered.find((code) => code === member.preferredLanguage) ?? (null as LanguageCode | null);
}

export const me = new Hono<AppEnv>();

me.get("/", async (c) => {
  const { member, team, allowedProjectIds } = c.var.auth;
  return c.json<MeResponse>({
    member: { id: member.id, name: member.name, role: member.role, endsOn: member.endsOn },
    team: { name: team.name, timezone: team.timezone },
    projects: await projectNames(getDb(c.env), team.id, await allowedProjectIds()),
    actor: { settings: settingsOf(team), ownBranchIds: await c.var.auth.ownBranchIds() },
    preferences: {
      summary: member.notifySummary,
      taskDone: member.notifyDone,
      overdue: member.notifyOverdue,
      quietHours: member.quietHours ?? DEFAULT_QUIET_HOURS,
      preferredLanguage: preferredLanguageOf(member, team),
      emailSummary: member.emailSummary,
      emailReview: member.emailReview,
    },
    billing: (await allowed(c.var.auth, "manage_billing"))
      ? billingWarningFor(team, Date.now())
      : null,
    // Step 5.06: everyone sees that the team is being deleted; only the owner can undo it.
    deletion:
      team.deletionRequestedAt !== null && team.deletionDueAt !== null
        ? { requestedAt: team.deletionRequestedAt, dueAt: team.deletionDueAt }
        : null,
    // Step 5.07: the operator suspended the team, so it's read-only for now.
    suspended: team.suspendedAt !== null,
  });
});

me.patch("/preferences", async (c) => {
  const { member, team } = c.var.auth;
  const body = await parseJson(c, updatePreferencesRequestSchema);
  if (
    body.preferredLanguage &&
    !readTeamLanguages(team.aiLanguages).includes(body.preferredLanguage)
  ) {
    throw apiError(400, "language_not_offered");
  }
  await getDb(c.env)
    .update(members)
    .set({
      ...(body.summary !== undefined && { notifySummary: body.summary }),
      ...(body.taskDone !== undefined && { notifyDone: body.taskDone }),
      ...(body.overdue !== undefined && { notifyOverdue: body.overdue }),
      ...(body.quietHours !== undefined && { quietHours: body.quietHours }),
      ...(body.preferredLanguage !== undefined && { preferredLanguage: body.preferredLanguage }),
      ...(body.emailSummary !== undefined && { emailSummary: body.emailSummary }),
      ...(body.emailReview !== undefined && { emailReview: body.emailReview }),
    })
    .where(and(eq(members.id, member.id), eq(members.teamId, team.id)));
  return c.json({ ok: true });
});

/**
 * Step 5.03: the ways into this account. Only for the person themselves in the browser: the connector can't see or
 * change how anyone signs in.
 */
me.get("/sign-in-methods", async (c) => {
  const auth = c.var.auth;
  if (auth.via) throw apiError(404, "not_found");
  const rows = await getDb(c.env)
    .select()
    .from(signInMethods)
    .where(eq(signInMethods.userId, auth.userId))
    .orderBy(asc(signInMethods.createdAt), asc(signInMethods.id));
  const current = currentMethodId(rows, auth.signInMethodId);
  return c.json<SignInMethodsResponse>({
    methods: rows.map((row) => ({
      id: row.id,
      provider: row.provider,
      email: row.email,
      createdAt: row.createdAt,
      lastUsedAt: row.lastUsedAt,
      current: row.id === current,
    })),
  });
});

/** The way this session signed in. Sessions from before 5.03 record none: they came in with the account's Google. */
function currentMethodId(
  rows: { id: string; provider: string }[],
  signInMethodId: string | null,
): string | null {
  if (signInMethodId) return signInMethodId;
  return rows.find((row) => row.provider === "google")?.id ?? null;
}

me.delete("/sign-in-methods/:id", async (c) => {
  const auth = c.var.auth;
  if (auth.via) throw apiError(404, "not_found");
  const id = c.req.param("id");
  const db = getDb(c.env);
  const rows = await db
    .select({ id: signInMethods.id, provider: signInMethods.provider })
    .from(signInMethods)
    .where(eq(signInMethods.userId, auth.userId));
  // Someone else's way in is as unknown as one that doesn't exist.
  if (!rows.some((row) => row.id === id)) throw apiError(404, "not_found");
  if (rows.length <= 1) throw apiError(409, "last_method");
  if (currentMethodId(rows, auth.signInMethodId) === id) throw apiError(409, "current_method");

  // Every device that signed in this way is signed out, in every team; a setup grant from it goes with it (cascade).
  const [gone] = await db.batch([
    db
      .delete(sessions)
      .where(and(eq(sessions.userId, auth.userId), eq(sessions.signInMethodId, id)))
      .returning({ teamId: sessions.teamId }),
    db
      .delete(signInMethods)
      .where(and(eq(signInMethods.id, id), eq(signInMethods.userId, auth.userId))),
  ]);
  log.info("Sign-in method removed", { signedOut: gone.length });
  const rooms = liveRooms(c.env);
  if (rooms) {
    for (const teamId of new Set(gone.map((row) => row.teamId))) {
      await afterResponse(c, rooms.recheck(teamId));
    }
  }
  return c.json({ ok: true });
});

/**
 * `POST /api/auth/signout`: ends this device's session. It sits outside the auth middleware, so it works even when the
 * session has already ended: whatever token came with it is deleted, and the cookie is cleared either way.
 */
export const signOut = new Hono<AppEnv>();

signOut.post("/", async (c) => {
  const token = readToken(c);
  if (token) {
    const gone = await getDb(c.env)
      .delete(sessions)
      .where(eq(sessions.tokenHash, await sha256Hex(token)))
      .returning({ teamId: sessions.teamId });
    // Step 3.08: this device's live connection closes too.
    const rooms = liveRooms(c.env);
    const teamId = gone[0]?.teamId;
    if (rooms && teamId) await afterResponse(c, rooms.recheck(teamId));
  }
  clearSessionCookie(c);
  return c.json({ ok: true });
});

export const logout = new Hono<AppEnv>();

logout.post("/all", async (c) => {
  const { member, team } = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();
  await db.batch([
    db.delete(pushSubscriptions).where(eq(pushSubscriptions.memberId, member.id)),
    db.delete(sessions).where(eq(sessions.memberId, member.id)),
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: team.id,
      actorId: member.id,
      action: "sessions.ended",
      target: member.id,
      at: now,
    }),
  ]);
  clearSessionCookie(c);
  return c.json({ ok: true });
});
