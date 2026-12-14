import {
  addDays,
  can,
  checkinRequestSchema,
  type PostCheckinResponse,
  type ResolveCheckinResponse,
  type TodayResponse,
  zonedDay,
} from "@tishu/shared";
import { and, asc, eq, inArray, lt } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { actorFor, ensure } from "../auth/permissions";
import { getDb } from "../db/client";
import { auditLog, checkins as checkinsTable, projects, teams } from "../db/schema";
import {
  loadBranchLeads,
  loadExpectedPeople,
  selectCheckins,
  withCanResolve,
} from "../lib/checkins";
import { apiError, parseJson } from "../lib/http";
import { notifyAdmins, runtimeFor, snippet } from "../notify";
import { addToSearch, checkinSearchText, removeFromSearch } from "../search";
import type { AppEnv } from "../types";

export const checkins = new Hono<AppEnv>();

/** Today's check-ins in the team's time zone, who still has to post, and the blocked ones you may clear. */
checkins.get("/today", async (c) => {
  const auth = c.var.auth;
  const { member, team } = auth;
  const db = getDb(c.env);
  const day = zonedDay(Date.now(), team.timezone);
  const yesterday = addDays(day, -1);
  const [actor, allowed] = await Promise.all([actorFor(auth), auth.allowedProjectIds()]);
  // Someone who can't resolve anything (members, guests, leads with no branch) has nothing flagged, and costs no query.
  const mayResolveSome = can(actor, "resolve_blocked", {
    projectId: actor.ownBranchIds[0] ?? null,
  });

  const [rows, people, blocked] = await Promise.all([
    selectCheckins(db, team.id, eq(checkinsTable.day, day)).orderBy(
      asc(checkinsTable.createdAt),
      asc(checkinsTable.id),
    ),
    loadExpectedPeople(db, team.id, member, allowed),
    mayResolveSome
      ? selectCheckins(
          db,
          team.id,
          and(inArray(checkinsTable.day, [day, yesterday]), eq(checkinsTable.isBlocked, true)),
        ).orderBy(asc(checkinsTable.createdAt), asc(checkinsTable.id))
      : Promise.resolve([]),
  ]);

  const visible = new Set(allowed);
  const postedIds = new Set(rows.map((row) => row.memberId));
  const mine = rows.find((row) => row.memberId === member.id);
  return c.json<TodayResponse>({
    day,
    timeZone: team.timezone,
    expected: people.length,
    posted: people.filter((person) => postedIds.has(person.id)).length,
    mine: mine ? withCanResolve(actor, mine) : null,
    // Words about a project stay with those who can see that project.
    feed: rows.filter((row) => visible.has(row.projectId)).map((row) => withCanResolve(actor, row)),
    missing: people.filter((person) => !postedIds.has(person.id)),
    flagged: blocked
      .filter((row) => visible.has(row.projectId))
      .map((row) => withCanResolve(actor, row))
      .filter((row) => row.canResolve),
  });
});

checkins.post("/", async (c) => {
  const auth = c.var.auth;
  const { member, team } = auth;
  const body = await parseJson(c, checkinRequestSchema);
  if (!(await auth.allowedProjectIds()).includes(body.projectId)) throw apiError(404, "not_found");
  await ensure(auth, "comment");

  // The server's clock decides the team day, so nobody can post for yesterday. Posting again the same day edits it.
  const now = Date.now();
  const day = zonedDay(now, team.timezone);
  const fields = {
    projectId: body.projectId,
    done: body.done || null,
    blocked: body.blocked || null,
    next: body.next || null,
  };
  const db = getDb(c.env);
  const [previous] = await db
    .select({
      id: checkinsTable.id,
      blocked: checkinsTable.blocked,
      isBlocked: checkinsTable.isBlocked,
    })
    .from(checkinsTable)
    .where(
      and(
        eq(checkinsTable.memberId, member.id),
        eq(checkinsTable.day, day),
        eq(checkinsTable.teamId, team.id),
      ),
    );
  // Saving again without changing what blocks them keeps a resolved flag resolved; new words raise it again.
  const sameBlocker = previous !== undefined && previous.blocked === fields.blocked;
  const flag =
    fields.blocked === null
      ? { isBlocked: false, resolvedBy: null, resolvedAt: null }
      : sameBlocker && !previous.isBlocked
        ? {}
        : { isBlocked: true, resolvedBy: null, resolvedAt: null };

  // Posting again keeps the row, so it keeps its id.
  const checkinId = previous?.id ?? ulid(now);
  await db.batch([
    removeFromSearch(db, checkinId),
    addToSearch(db, {
      kind: "checkin",
      refId: checkinId,
      teamId: team.id,
      projectId: fields.projectId,
      text: checkinSearchText(fields),
    }),
    db
      .insert(checkinsTable)
      .values({
        id: checkinId,
        teamId: team.id,
        memberId: member.id,
        day,
        createdAt: now,
        ...fields,
        isBlocked: fields.blocked !== null,
      })
      .onConflictDoUpdate({
        target: [checkinsTable.memberId, checkinsTable.day],
        set: { ...fields, ...flag, updatedAt: now },
      }),
    // An unblocked check-in clears their earlier flags: they've said they're moving again.
    ...(fields.blocked === null
      ? [
          db
            .update(checkinsTable)
            .set({ isBlocked: false })
            .where(
              and(
                eq(checkinsTable.teamId, team.id),
                eq(checkinsTable.memberId, member.id),
                eq(checkinsTable.isBlocked, true),
                lt(checkinsTable.day, day),
              ),
            ),
        ]
      : []),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
  ]);

  // Editing the same check-in shouldn't repeat the alert unless the reason changed.
  if (fields.blocked !== null && !sameBlocker) {
    const [[project], leads] = await Promise.all([
      db
        .select({ name: projects.name })
        .from(projects)
        .where(and(eq(projects.id, fields.projectId), eq(projects.teamId, team.id))),
      loadBranchLeads(db, team.id, fields.projectId),
    ]);
    await notifyAdmins(
      runtimeFor(c),
      { teamId: team.id, actorId: member.id, also: leads },
      {
        kind: "blocked",
        title: member.name,
        body: `is blocked on ${project?.name ?? "a project"}: ${snippet(fields.blocked)}`,
        pushBody: `is blocked on ${project?.name ?? "a project"}`,
        link: "/checkin",
      },
      now,
    );
  }
  return c.json<PostCheckinResponse>({ id: checkinId, day }, 201);
});

/** Owners, admins and the branch lead mark a blocked check-in resolved. Doing it twice changes nothing. */
checkins.post("/:id/resolve", async (c) => {
  const auth = c.var.auth;
  const { team } = auth;
  const db = getDb(c.env);
  const [row] = await db
    .select({
      id: checkinsTable.id,
      projectId: checkinsTable.projectId,
      isBlocked: checkinsTable.isBlocked,
      blocked: checkinsTable.blocked,
    })
    .from(checkinsTable)
    .where(and(eq(checkinsTable.id, c.req.param("id")), eq(checkinsTable.teamId, team.id)));
  // Words on a project they can't see are the same 404 as a check-in that doesn't exist.
  if (!row || !(await auth.allowedProjectIds()).includes(row.projectId)) {
    throw apiError(404, "not_found");
  }
  await ensure(auth, "resolve_blocked", { projectId: row.projectId });
  if (row.blocked === null) throw apiError(409, "not_blocked");
  if (!row.isBlocked) return c.json<ResolveCheckinResponse>({ id: row.id, isBlocked: false });

  const now = Date.now();
  await db.batch([
    db
      .update(checkinsTable)
      .set({ isBlocked: false, resolvedBy: auth.member.id, resolvedAt: now })
      .where(
        and(
          eq(checkinsTable.id, row.id),
          eq(checkinsTable.teamId, team.id),
          eq(checkinsTable.isBlocked, true),
        ),
      ),
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: team.id,
      actorId: auth.member.id,
      action: "checkin.resolved",
      targetKind: "checkin",
      targetId: row.id,
      at: now,
    }),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
  ]);
  return c.json<ResolveCheckinResponse>({ id: row.id, isBlocked: false });
});
