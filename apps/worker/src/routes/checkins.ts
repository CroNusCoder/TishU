import { checkinRequestSchema, istDay } from "@tishu/shared";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { getDb } from "../db/client";
import { checkins as checkinsTable, members, projects, teams } from "../db/schema";
import { apiError, parseJson } from "../lib/http";
import { notify, runtimeFor, snippet } from "../notify";
import type { AppEnv } from "../types";

export const checkins = new Hono<AppEnv>();

// A thin API for now, so permissions can be enforced and tested. Step 19 adds the rest.

checkins.post("/", async (c) => {
  const { member, team, allowedProjectIds } = c.var.auth;
  const body = await parseJson(c, checkinRequestSchema);
  if (!(await allowedProjectIds()).includes(body.projectId)) throw apiError(404, "not_found");

  const now = Date.now();
  const day = istDay(now);
  const fields = {
    projectId: body.projectId,
    done: body.done ?? null,
    blocked: body.blocked ?? null,
    next: body.next ?? null,
  };
  const db = getDb(c.env);
  const [previous] = await db
    .select({ blocked: checkinsTable.blocked })
    .from(checkinsTable)
    .where(
      and(
        eq(checkinsTable.memberId, member.id),
        eq(checkinsTable.day, day),
        eq(checkinsTable.teamId, team.id),
      ),
    );
  await db.batch([
    db
      .insert(checkinsTable)
      .values({
        id: ulid(now),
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
    const admins = await db
      .select({ id: members.id })
      .from(members)
      .where(
        and(eq(members.teamId, team.id), eq(members.role, "admin"), eq(members.status, "active")),
      );
    await notify(
      runtimeFor(c),
      { teamId: team.id, actorId: member.id, memberIds: admins.map((admin) => admin.id) },
      {
        kind: "blocked",
        title: member.name,
        body: `is blocked on ${project?.name ?? "a project"}: ${snippet(fields.blocked)}`,
        link: "/",
      },
      now,
    );
  }
  return c.json({ day }, 201);
});
