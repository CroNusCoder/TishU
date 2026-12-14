import {
  can,
  rankSuggestions,
  type SkillMapResponse,
  type SkillRecordResponse,
  type SkillsResponse,
  type SuggestAssigneesResponse,
  suggestAssigneesQuerySchema,
  TOP_SKILLS,
  zonedDay,
} from "@tishu/shared";
import { and, asc, eq, gte, inArray, ne, sql } from "drizzle-orm";
import { Hono } from "hono";
import { inIds, loadPeopleWhoCanSee } from "../auth/access";
import { actorFor, ensure, requireCan } from "../auth/permissions";
import { getDb } from "../db/client";
import { members, skills, tasks, unavailableDays } from "../db/schema";
import { apiError, parseQuery } from "../lib/http";
import { byPerson, countSkills } from "../lib/skills";
import type { AppEnv } from "../types";

// Skill map (step 2.10). Guests get 404 for all of it: they're outside the team's day-to-day.

export const skillRoutes = new Hono<AppEnv>();
const guarded = requireCan("tag_skills");

const LIVE = ["invited", "active"] as const;

/** The team's skills for the picker, with how many tasks the viewer can see use each one. */
skillRoutes.get("/", guarded, async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const projectIds = await auth.allowedProjectIds();
  const rows = await db.all<{ id: string; name: string; tasks: number }>(sql`
    SELECT s.id AS id, s.name AS name, count(t.id) AS tasks
    FROM skills s
    LEFT JOIN task_skills ts ON ts.skill_id = s.id AND ts.team_id = ${auth.team.id}
    LEFT JOIN tasks t ON t.id = ts.task_id AND t.team_id = ${auth.team.id} AND t.archived_at IS NULL
      AND t.project_id IN (SELECT value FROM json_each(${JSON.stringify(projectIds)}))
    WHERE s.team_id = ${auth.team.id}
    GROUP BY s.id
    ORDER BY count(t.id) DESC, s.name_key ASC
  `);
  return c.json<SkillsResponse>({
    skills: rows.map((row) => ({ ...row, tasks: Number(row.tasks) })),
  });
});

/** The Team screen: everyone's top skills, with counts where the viewer may see them, and the grid for leads up. */
skillRoutes.get("/map", guarded, async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const actor = await actorFor(auth);
  const people = await db
    .select({ id: members.id, name: members.name })
    .from(members)
    .where(
      and(
        eq(members.teamId, auth.team.id),
        inArray(members.status, LIVE),
        ne(members.role, "guest"),
      ),
    )
    .orderBy(asc(members.createdAt), asc(members.id));
  const rows = await countSkills(db, auth.team.id, await auth.allowedProjectIds(), {
    memberIds: people.map((p) => p.id),
  });
  const records = byPerson(rows);

  const showGrid = can(actor, "see_skill_grid");
  const totals = new Map<string, { name: string; approved: number }>();
  for (const row of rows) {
    const total = totals.get(row.skillId);
    totals.set(row.skillId, { name: row.name, approved: (total?.approved ?? 0) + row.approved });
  }

  return c.json<SkillMapResponse>({
    people: people.map((person) => {
      const counts = can(actor, "see_skill_counts", { memberId: person.id });
      return {
        memberId: person.id,
        name: person.name,
        counts,
        top: (records.get(person.id) ?? []).slice(0, TOP_SKILLS).map((row) => ({
          skillId: row.skillId,
          name: row.name,
          approved: counts ? row.approved : null,
          firstTime: counts ? row.firstTime : null,
        })),
      };
    }),
    grid: showGrid
      ? {
          skills: [...totals.entries()]
            .toSorted(([, a], [, b]) => b.approved - a.approved || a.name.localeCompare(b.name))
            .map(([id, { name }]) => ({ id, name })),
          cells: rows.map(({ memberId, skillId, approved, firstTime }) => ({
            memberId,
            skillId,
            approved,
            firstTime,
          })),
        }
      : null,
  });
});

/** One person's record. Their whole list with counts for them and for leads up; only the top skills for others. */
skillRoutes.get("/people/:memberId", guarded, async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const memberId = c.req.param("memberId");
  const [person] = await db
    .select({ id: members.id })
    .from(members)
    .where(
      and(
        eq(members.id, memberId),
        eq(members.teamId, auth.team.id),
        inArray(members.status, LIVE),
        ne(members.role, "guest"),
      ),
    );
  if (!person) throw apiError(404, "not_found");
  const counts = can(await actorFor(auth), "see_skill_counts", { memberId });
  const rows = byPerson(
    await countSkills(db, auth.team.id, await auth.allowedProjectIds(), { memberIds: [memberId] }),
  ).get(memberId);
  const list = counts ? (rows ?? []) : (rows ?? []).slice(0, TOP_SKILLS);
  return c.json<SkillRecordResponse>({
    memberId,
    counts,
    skills: list.map((row) => ({
      skillId: row.skillId,
      name: row.name,
      approved: counts ? row.approved : null,
      firstTime: counts ? row.firstTime : null,
    })),
  });
});

/**
 * Up to three people to give a task to, for whoever may create tasks for others in that project. A suggestion only:
 * the form still lets them pick anyone.
 */
skillRoutes.get("/suggest", guarded, async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const query = parseQuery(c, suggestAssigneesQuerySchema);
  const projectIds = await auth.allowedProjectIds();
  if (!projectIds.includes(query.projectId)) throw apiError(404, "not_found");
  await ensure(auth, "create_task", { projectId: query.projectId, assigneeId: null }, 404);
  const actor = await actorFor(auth);

  const skillIds = [...new Set(query.skillIds)];
  const known = await db
    .select({ id: skills.id })
    .from(skills)
    .where(and(eq(skills.teamId, auth.team.id), inIds(skills.id, skillIds)));
  if (known.length !== skillIds.length) throw apiError(400, "bad_request");

  const canSee = await loadPeopleWhoCanSee(db, auth.team.id, query.projectId);
  const people =
    canSee.length === 0
      ? []
      : await db
          .select({ id: members.id, name: members.name })
          .from(members)
          .where(
            and(
              eq(members.teamId, auth.team.id),
              inIds(
                members.id,
                canSee.map((p) => p.id),
              ),
              inArray(members.status, LIVE),
              ne(members.role, "guest"),
            ),
          );
  const memberIds = people.map((p) => p.id);
  if (memberIds.length === 0) return c.json<SuggestAssigneesResponse>({ suggestions: [] });

  const [counts, open] = await Promise.all([
    countSkills(db, auth.team.id, projectIds, { memberIds, skillIds }),
    db
      .select({ memberId: tasks.assigneeId, n: sql<number>`count(*)`.mapWith(Number) })
      .from(tasks)
      .where(
        and(
          eq(tasks.teamId, auth.team.id),
          ne(tasks.status, "done"),
          sql`${tasks.archivedAt} IS NULL`,
          inIds(tasks.assigneeId, memberIds),
          inIds(tasks.projectId, projectIds),
        ),
      )
      .groupBy(tasks.assigneeId),
  ]);
  const approvedBy = new Map<string, number>();
  for (const row of counts)
    approvedBy.set(row.memberId, (approvedBy.get(row.memberId) ?? 0) + row.approved);
  const openBy = new Map(open.map((row) => [row.memberId, row.n]));

  const ranked = rankSuggestions(
    people.map((person) => ({
      memberId: person.id,
      name: person.name,
      approved: approvedBy.get(person.id) ?? 0,
      openTasks: openBy.get(person.id) ?? 0,
    })),
  );

  // Away today, or on the day it's due, in the team's timezone.
  const days = [zonedDay(Date.now(), auth.team.timezone)];
  if (query.dueAt) days.push(zonedDay(query.dueAt, auth.team.timezone));
  const awayRows = ranked.length
    ? await db
        .select({
          memberId: unavailableDays.memberId,
          fromDay: unavailableDays.fromDay,
          toDay: unavailableDays.toDay,
        })
        .from(unavailableDays)
        .where(
          and(
            eq(unavailableDays.teamId, auth.team.id),
            gte(unavailableDays.toDay, days[0] ?? ""),
            inArray(
              unavailableDays.memberId,
              ranked.map((r) => r.memberId),
            ),
          ),
        )
    : [];
  const isAway = (memberId: string) =>
    awayRows.some(
      (row) =>
        row.memberId === memberId && days.some((day) => row.fromDay <= day && day <= row.toDay),
    );

  return c.json<SuggestAssigneesResponse>({
    suggestions: ranked.map((person) => {
      const counts = can(actor, "see_skill_counts", { memberId: person.memberId });
      return {
        memberId: person.memberId,
        name: person.name,
        approved: counts ? person.approved : null,
        openTasks: counts ? person.openTasks : null,
        away: isAway(person.memberId),
      };
    }),
  });
});
