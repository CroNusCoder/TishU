import {
  DEFAULT_QUIET_HOURS,
  type LanguageCode,
  readTeamLanguages,
  updatePreferencesRequestSchema,
  type MeResponse,
} from "@tishu/shared";
import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { sha256Hex } from "../lib/crypto";
import { settingsOf } from "../auth/permissions";
import { clearSessionCookie, readToken } from "../auth/sessions";
import { type Db, getDb } from "../db/client";
import { auditLog, members, projects, pushSubscriptions, sessions } from "../db/schema";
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
