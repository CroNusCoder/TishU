import {
  readWorkingDays,
  TEAM_STREAK_MIN,
  type TeamHealthResponse,
  type TeamResponse,
  updateRhythmRequestSchema,
  updateSettingsRequestSchema,
} from "@tishu/shared";
import { and, asc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { requireCan, settingsOf } from "../auth/permissions";
import { lastCronRun } from "../cron";
import { getDb } from "../db/client";
import { auditLog, members, teams, pushSubscriptions } from "../db/schema";
import { parseJson } from "../lib/http";
import { streaksFor } from "../lib/streaks";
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
