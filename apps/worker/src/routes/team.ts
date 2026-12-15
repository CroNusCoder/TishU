import {
  readWorkingDays,
  TEAM_STREAK_MIN,
  type TeamHealthResponse,
  type TeamResponse,
  updateRhythmRequestSchema,
  updateSettingsRequestSchema,
  updateTeamSignInRequestSchema,
  type UsageResponse,
} from "@tishu/shared";
import { and, asc, eq, inArray, isNull, notInArray, or } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { requireCan, settingsOf } from "../auth/permissions";
import { lastCronRun } from "../cron";
import { getDb } from "../db/client";
import { auditLog, members, pushSubscriptions, sessions, signInMethods, teams } from "../db/schema";
import { readTeamSignInMethods, sessionProvider } from "../auth/sign-in-policy";
import { apiError, parseJson } from "../lib/http";
import { usageFor } from "../lib/plans";
import { clearStreakAnchors, streaksFor } from "../lib/streaks";
import { afterResponse, liveRooms } from "../live/announce";
import type { AppEnv } from "../types";

export const team = new Hono<AppEnv>();

team.get("/", async (c) => {
  const { member, team: current } = c.var.auth;
  const rows = await getDb(c.env)
    .select({ id: members.id, name: members.name, role: members.role, status: members.status })
    .from(members)
    .where(and(eq(members.teamId, current.id), inArray(members.status, ["invited", "active"])))
    .orderBy(asc(members.createdAt), asc(members.id));
  const subscribed = await getDb(c.env)
    .selectDistinct({ memberId: pushSubscriptions.memberId })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.teamId, current.id));
  // Step 3.05: shown beside a name only from 2 days up, and the list keeps its order, so no one is ranked.
  const streaks = await streaksFor(
    getDb(c.env),
    current,
    rows.filter((m) => m.status === "active"),
    Date.now(),
  );
  const shown = (id: string) => {
    const streak = streaks.get(id);
    return streak && streak.days >= TEAM_STREAK_MIN ? streak : null;
  };

  return c.json<TeamResponse>({
    name: current.name,
    settings: settingsOf(current),
    rhythm: { workingDays: readWorkingDays(current.workingDays), streaksOn: current.streaksOn },
    signInMethods: readTeamSignInMethods(current.signInMethods),
    youId: member.id,
    members: rows.map((m) => ({
      id: m.id,
      name: m.name,
      role: m.role,
      isOwner: m.role === "owner",
      joined: m.status === "active",
      notificationsOn: subscribed.some((s) => s.memberId === m.id),
      streak: shown(m.id),
    })),
  });
});

// How long the 5-minute cron can go quiet before an admin should hear about it.
const CRON_STALE_MS = 15 * 60 * 1000;

team.get("/health", requireCan("team_settings"), async (c) => {
  const lastCronAt = await lastCronRun(getDb(c.env));
  return c.json<TeamHealthResponse>({
    lastCronAt,
    stale: lastCronAt === null || Date.now() - lastCronAt > CRON_STALE_MS,
  });
});

/** Step 5.04: the owner's Usage page: the plan, each limit, what's used, and what the next plan gives. */
team.get("/usage", requireCan("see_usage"), async (c) => {
  const db = getDb(c.env);
  const [row] = await db.select().from(teams).where(eq(teams.id, c.var.auth.team.id));
  if (!row) throw apiError(404, "not_found");
  return c.json<UsageResponse>(await usageFor(db, row, Date.now()));
});

team.patch("/settings", requireCan("team_settings"), async (c) => {
  const { member, team: current } = c.var.auth;
  const body = await parseJson(c, updateSettingsRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();

  await db.batch([
    db
      .update(teams)
      .set({ ...body, changedAt: now })
      .where(eq(teams.id, current.id)),
    // Kept streaks were counted on the old working week (step 5.09).
    clearStreakAnchors(db, current.id),
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: current.id,
      actorId: member.id,
      action: "settings.changed",
      target: JSON.stringify(body),
      at: now,
    }),
  ]);
  return c.json({ ok: true });
});

/** Step 3.05: the working week and whether streaks show. */
team.patch("/rhythm", requireCan("team_settings"), async (c) => {
  const { member, team: current } = c.var.auth;
  const body = await parseJson(c, updateRhythmRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();

  await db.batch([
    db
      .update(teams)
      .set({ ...body, changedAt: now })
      .where(eq(teams.id, current.id)),
    // Kept streaks were counted on the old working week (step 5.09).
    clearStreakAnchors(db, current.id),
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: current.id,
      actorId: member.id,
      action: "rhythm.changed",
      target: JSON.stringify(body),
      at: now,
    }),
  ]);
  return c.json({ ok: true });
});

/**
 * Step 5.03: which ways in this team allows. Sessions opened another way are signed out at once. The admin can't
 * shut out the way they're signed in with themselves, so a change never locks out the person making it.
 */
team.patch("/sign-in", requireCan("team_settings"), async (c) => {
  const { member, team: current, signInMethodId } = c.var.auth;
  const body = await parseJson(c, updateTeamSignInRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();

  const mine = await sessionProvider(db, signInMethodId);
  if (!body.methods.includes(mine)) throw apiError(409, "current_method");

  // Sessions from before 5.03 have no way recorded: they were all Google.
  const shutOut = db
    .select({ id: signInMethods.id })
    .from(signInMethods)
    .where(notInArray(signInMethods.provider, body.methods));
  const signOut = body.methods.includes("google")
    ? db
        .delete(sessions)
        .where(and(eq(sessions.teamId, current.id), inArray(sessions.signInMethodId, shutOut)))
    : db
        .delete(sessions)
        .where(
          and(
            eq(sessions.teamId, current.id),
            or(isNull(sessions.signInMethodId), inArray(sessions.signInMethodId, shutOut)),
          ),
        );

  await db.batch([
    db
      .update(teams)
      .set({ signInMethods: body.methods, changedAt: now })
      .where(eq(teams.id, current.id)),
    signOut,
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: current.id,
      actorId: member.id,
      action: "sign_in.changed",
      target: JSON.stringify(body),
      at: now,
    }),
  ]);
  // Step 3.08: live connections of the devices just signed out close too.
  const rooms = liveRooms(c.env);
  if (rooms) await afterResponse(c, rooms.recheck(current.id));
  return c.json({ ok: true });
});
