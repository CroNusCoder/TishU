import {
  type AwayRange,
  can,
  listAwayQuerySchema,
  setAwayRequestSchema,
  zonedDay,
} from "@tishu/shared";
import { and, asc, count, eq, gte, inArray, lte } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { actorFor, ensure } from "../auth/permissions";
import { type Db, getDb } from "../db/client";
import { auditLog, members, teams, unavailableDays } from "../db/schema";
import { apiError, parseJson, parseQuery } from "../lib/http";
import { clearStreakAnchors } from "../lib/streaks";
import type { AppEnv } from "../types";

/** How many current and future entries one person may have, so a script can't fill the table. */
export const MAX_UPCOMING_AWAY = 30;

export const availability = new Hono<AppEnv>();

const LIVE = ["invited", "active"] as const;

/** Away days that overlap `from`…`to` for the team's current people, optionally one person's. */
export function selectAway(db: Db, teamId: string, from: string, to: string, memberId?: string) {
  return db
    .select({
      id: unavailableDays.id,
      memberId: unavailableDays.memberId,
      memberName: members.name,
      fromDay: unavailableDays.fromDay,
      toDay: unavailableDays.toDay,
      reason: unavailableDays.reason,
    })
    .from(unavailableDays)
    .innerJoin(
      members,
      and(eq(members.id, unavailableDays.memberId), eq(members.teamId, unavailableDays.teamId)),
    )
    .where(
      and(
        eq(unavailableDays.teamId, teamId),
        inArray(members.status, [...LIVE]),
        lte(unavailableDays.fromDay, to),
        gte(unavailableDays.toDay, from),
        memberId ? eq(unavailableDays.memberId, memberId) : undefined,
      ),
    )
    .orderBy(asc(unavailableDays.fromDay), asc(unavailableDays.id))
    .limit(500);
}

availability.get("/", async (c) => {
  const auth = c.var.auth;
  const query = parseQuery(c, listAwayQuerySchema);
  await ensure(auth, "see_availability", {}, 404);
  const actor = await actorFor(auth);
  const rows = await selectAway(getDb(c.env), auth.team.id, query.from, query.to, query.memberId);
  return c.json<{ away: AwayRange[] }>({
    away: rows.map((row) => ({
      ...row,
      canRemove: can(actor, "set_availability", { memberId: row.memberId }),
    })),
  });
});

availability.post("/", async (c) => {
  const auth = c.var.auth;
  const { team } = auth;
  const body = await parseJson(c, setAwayRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();

  // Someone in another team, gone, or a guest is "not found", whoever is asking.
  const [target] = await db
    .select({ id: members.id })
    .from(members)
    .where(
      and(
        eq(members.id, body.memberId),
        eq(members.teamId, team.id),
        inArray(members.status, [...LIVE]),
        inArray(members.role, ["owner", "admin", "lead", "member"]),
      ),
    );
  if (!target) throw apiError(404, "not_found");
  await ensure(auth, "set_availability", { memberId: target.id }, 403);

  const today = zonedDay(now, team.timezone);
  const [upcoming] = await db
    .select({ n: count() })
    .from(unavailableDays)
    .where(and(eq(unavailableDays.memberId, target.id), gte(unavailableDays.toDay, today)));
  if ((upcoming?.n ?? 0) >= MAX_UPCOMING_AWAY) throw apiError(400, "too_many_away");

  const id = ulid(now);
  await db.batch([
    db.insert(unavailableDays).values({
      id,
      teamId: team.id,
      memberId: target.id,
      fromDay: body.fromDay,
      toDay: body.toDay,
      reason: body.reason,
      createdBy: auth.member.id,
      createdAt: now,
    }),
    // Away days change how their streak counts (step 5.09).
    clearStreakAnchors(db, team.id, target.id),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: team.id,
      actorId: auth.member.id,
      action: "away.added",
      targetKind: "member",
      targetId: target.id,
      detail: { from: body.fromDay, to: body.toDay, reason: body.reason },
      at: now,
    }),
  ]);
  return c.json({ id }, 201);
});

availability.delete("/:id", async (c) => {
  const auth = c.var.auth;
  const { team } = auth;
  const db = getDb(c.env);
  const now = Date.now();
  const [row] = await db
    .select({ id: unavailableDays.id, memberId: unavailableDays.memberId })
    .from(unavailableDays)
    .where(and(eq(unavailableDays.id, c.req.param("id")), eq(unavailableDays.teamId, team.id)));
  if (!row) throw apiError(404, "not_found");
  await ensure(auth, "set_availability", { memberId: row.memberId }, 403);

  await db.batch([
    db.delete(unavailableDays).where(eq(unavailableDays.id, row.id)),
    clearStreakAnchors(db, team.id, row.memberId),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: team.id,
      actorId: auth.member.id,
      action: "away.removed",
      targetKind: "member",
      targetId: row.memberId,
      at: now,
    }),
  ]);
  return c.json({ ok: true as const });
});
