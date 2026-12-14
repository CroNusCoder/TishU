import { checkinRequestSchema, istDay, type TodayResponse } from "@tishu/shared";
import { and, asc, eq, notInArray } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { getDb } from "../db/client";
import { checkins as checkinsTable, members, projects, teams } from "../db/schema";
import { ensure } from "../auth/permissions";
import { apiError, parseJson } from "../lib/http";
import { notifyAdmins, runtimeFor, snippet } from "../notify";
import { addToSearch, checkinSearchText, removeFromSearch } from "../search";
import type { AppEnv } from "../types";

export const checkins = new Hono<AppEnv>();

checkins.get("/today", async (c) => {
  const { member, team, allowedProjectIds } = c.var.auth;
  const db = getDb(c.env);
  const day = istDay(Date.now());

  const [rows, people, allowed] = await Promise.all([
    db
      .select({
        memberId: checkinsTable.memberId,
        memberName: members.name,
        projectId: checkinsTable.projectId,
        projectName: projects.name,
        done: checkinsTable.done,
        blocked: checkinsTable.blocked,
        next: checkinsTable.next,
        createdAt: checkinsTable.createdAt,
      })
      .from(checkinsTable)
      .innerJoin(members, eq(members.id, checkinsTable.memberId))
      .innerJoin(projects, eq(projects.id, checkinsTable.projectId))
      .where(and(eq(checkinsTable.teamId, team.id), eq(checkinsTable.day, day)))
      .orderBy(asc(checkinsTable.createdAt), asc(checkinsTable.id)),
    db
      .select({ id: members.id, name: members.name })
      .from(members)
      .where(
        and(
          eq(members.teamId, team.id),
          eq(members.status, "active"),
          notInArray(members.role, ["owner", "admin"]),
        ),
      ),
    allowedProjectIds(),
  ]);
  // Sorted here: D1 counts rows SQLite sorts as rows read, and Home asks for this on every change.
  people.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  const postedIds = new Set(rows.map((row) => row.memberId));
  return c.json<TodayResponse>({
    day,
    expected: people.length,
    posted: people.filter((person) => postedIds.has(person.id)).length,
    mine: rows.find((row) => row.memberId === member.id) ?? null,
    // Words about a project stay with those who can see that project.
    feed: rows.filter((row) => allowed.includes(row.projectId)),
    missing: people.filter((person) => !postedIds.has(person.id)),
  });
});

checkins.post("/", async (c) => {
  const { member, team, allowedProjectIds } = c.var.auth;
  const body = await parseJson(c, checkinRequestSchema);
  if (!(await allowedProjectIds()).includes(body.projectId)) throw apiError(404, "not_found");
  await ensure(c.var.auth, "comment");

  // The server's clock decides the IST day, so nobody can post for yesterday. Posting again the same day edits it.
  const now = Date.now();
  const day = istDay(now);
  const fields = {
    projectId: body.projectId,
    done: body.done || null,
    blocked: body.blocked || null,
    next: body.next || null,
  };
  const db = getDb(c.env);
  const [previous] = await db
    .select({ id: checkinsTable.id, blocked: checkinsTable.blocked })
    .from(checkinsTable)
    .where(
      and(
        eq(checkinsTable.memberId, member.id),
        eq(checkinsTable.day, day),
        eq(checkinsTable.teamId, team.id),
      ),
    );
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
      })
      .onConflictDoUpdate({ target: [checkinsTable.memberId, checkinsTable.day], set: fields }),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
  ]);

  // Editing the same check-in shouldn't repeat the alert unless the reason changed.
  if (fields.blocked && fields.blocked !== previous?.blocked) {
    const [project] = await db
      .select({ name: projects.name })
      .from(projects)
      .where(and(eq(projects.id, fields.projectId), eq(projects.teamId, team.id)));
    await notifyAdmins(
      runtimeFor(c),
      { teamId: team.id, actorId: member.id },
      {
        kind: "blocked",
        title: member.name,
        body: `is blocked on ${project?.name ?? "a project"}: ${snippet(fields.blocked)}`,
        link: "/checkin",
      },
      now,
    );
  }
  return c.json({ day }, 201);
});
