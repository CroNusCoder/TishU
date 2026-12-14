import {
  MAX_TEAM_SKILLS,
  type Skill,
  type SkillRef,
  skillNameKey,
  sortSkillCounts,
  tidySkillName,
} from "@tishu/shared";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { ulid } from "ulid";
import { inIds } from "../auth/access";
import type { Db } from "../db/client";
import { skills, taskSkills } from "../db/schema";
import { apiError } from "./http";

// Skill map (step 2.10).
//
// - Skills are a team-wide list of names. Picking a skill by id needs it to be on the team's list; typing a name finds
//   the skill with that name (any case) or adds it.
// - A person's record is counted from tasks given to them that are done (approved, or finished where no one reviews),
//   with first-time approvals from `accepted_first_time`. Only tasks in projects the viewer can see are counted, so
//   the numbers never tell anyone about work they can't open.

/**
 * Turns picked and typed skills into skill ids, adding new names to the team's list. The new names are written
 * straight away, before the change they're for: a name nobody ends up using is harmless, and two people typing the
 * same new name at once end up with one skill.
 */
export async function resolveSkillRefs(
  db: Db,
  team: { teamId: string; memberId: string },
  refs: readonly SkillRef[],
  now: number,
): Promise<string[]> {
  const [ids = []] = await resolveSkillRefGroups(db, team, [refs], now);
  return ids;
}

/** `resolveSkillRefs` for several lists at once, such as a template's steps: one lookup, one insert. */
export async function resolveSkillRefGroups(
  db: Db,
  team: { teamId: string; memberId: string },
  groups: readonly (readonly SkillRef[])[],
  now: number,
): Promise<string[][]> {
  const refs = groups.flat();
  if (refs.length === 0) return groups.map(() => []);
  const pickedIds = [...new Set(refs.flatMap((ref) => ("id" in ref ? [ref.id] : [])))];
  const names = new Map<string, string>();
  for (const ref of refs) {
    // The first spelling typed wins.
    if ("name" in ref && !names.has(skillNameKey(ref.name)))
      names.set(skillNameKey(ref.name), tidySkillName(ref.name));
  }

  const [picked, named] = await Promise.all([
    pickedIds.length
      ? db
          .select({ id: skills.id })
          .from(skills)
          .where(and(eq(skills.teamId, team.teamId), inArray(skills.id, pickedIds)))
      : Promise.resolve<{ id: string }[]>([]),
    names.size
      ? db
          .select({ id: skills.id, nameKey: skills.nameKey })
          .from(skills)
          .where(and(eq(skills.teamId, team.teamId), inArray(skills.nameKey, [...names.keys()])))
      : Promise.resolve<{ id: string; nameKey: string }[]>([]),
  ]);
  if (picked.length !== pickedIds.length) throw apiError(400, "bad_request");

  const keyToId = new Map(named.map((row) => [row.nameKey, row.id]));
  const missing = [...names.entries()].filter(([key]) => !keyToId.has(key));
  if (missing.length > 0) {
    const [count] = await db
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(skills)
      .where(eq(skills.teamId, team.teamId));
    if ((count?.n ?? 0) + missing.length > MAX_TEAM_SKILLS) throw apiError(400, "too_many_skills");
    await db
      .insert(skills)
      .values(
        missing.map(([nameKey, name]) => ({
          id: ulid(now),
          teamId: team.teamId,
          name,
          nameKey,
          createdBy: team.memberId,
          createdAt: now,
        })),
      )
      .onConflictDoNothing();
    // Read back by name, so a skill someone else added a moment ago is the one used.
    const added = await db
      .select({ id: skills.id, nameKey: skills.nameKey })
      .from(skills)
      .where(
        and(
          eq(skills.teamId, team.teamId),
          inArray(
            skills.nameKey,
            missing.map(([key]) => key),
          ),
        ),
      );
    for (const row of added) keyToId.set(row.nameKey, row.id);
  }

  // Keep the order they were given in, without repeats.
  return groups.map((group) => {
    const ids = group.map((ref) => ("id" in ref ? ref.id : keyToId.get(skillNameKey(ref.name))));
    return [...new Set(ids.flatMap((id) => (id ? [id] : [])))];
  });
}

/** The rows that give a new task its skills. Go in the batch that creates it. */
export function insertTaskSkills(db: Db, teamId: string, taskId: string, skillIds: string[]) {
  return skillIds.map((skillId) => db.insert(taskSkills).values({ teamId, taskId, skillId }));
}

/** The statements that replace a task's skills. Go in one batch with the change they belong to. */
export function replaceTaskSkills(db: Db, teamId: string, taskId: string, skillIds: string[]) {
  return [
    db.delete(taskSkills).where(and(eq(taskSkills.taskId, taskId), eq(taskSkills.teamId, teamId))),
    ...insertTaskSkills(db, teamId, taskId, skillIds),
  ] as const;
}

/** The skills on a task, by name. */
export async function loadTaskSkills(db: Db, teamId: string, taskId: string): Promise<Skill[]> {
  return db
    .select({ id: skills.id, name: skills.name })
    .from(taskSkills)
    .innerJoin(skills, eq(skills.id, taskSkills.skillId))
    .where(and(eq(taskSkills.taskId, taskId), eq(taskSkills.teamId, teamId)))
    .orderBy(asc(skills.nameKey));
}

/** Skill names by id, for showing the skills stored on template steps. */
export async function loadSkillNames(db: Db, teamId: string, ids: readonly string[]) {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map<string, string>();
  const rows = await db
    .select({ id: skills.id, name: skills.name })
    .from(skills)
    .where(and(eq(skills.teamId, teamId), inIds(skills.id, unique)));
  return new Map(rows.map((row) => [row.id, row.name]));
}

export type SkillCountRow = {
  memberId: string;
  skillId: string;
  name: string;
  approved: number;
  firstTime: number;
};

/**
 * Finished tasks per person per skill, counting only tasks in `projectIds`. Narrowed to some people or some skills
 * when given. One grouped query: a small team's whole history is a few thousand rows at most.
 */
export async function countSkills(
  db: Db,
  teamId: string,
  projectIds: string[],
  filter: { memberIds?: string[]; skillIds?: string[] } = {},
): Promise<SkillCountRow[]> {
  if (projectIds.length === 0) return [];
  const people = filter.memberIds
    ? sql`AND t.assignee_id IN (SELECT value FROM json_each(${JSON.stringify(filter.memberIds)}))`
    : sql``;
  const only = filter.skillIds
    ? sql`AND ts.skill_id IN (SELECT value FROM json_each(${JSON.stringify(filter.skillIds)}))`
    : sql``;
  const rows = await db.all<SkillCountRow>(sql`
    SELECT t.assignee_id AS memberId, ts.skill_id AS skillId, s.name AS name,
      count(*) AS approved,
      sum(CASE WHEN t.accepted_first_time = 1 THEN 1 ELSE 0 END) AS firstTime
    FROM task_skills ts
    JOIN tasks t ON t.id = ts.task_id AND t.team_id = ${teamId}
    JOIN skills s ON s.id = ts.skill_id AND s.team_id = ${teamId}
    WHERE ts.team_id = ${teamId}
      AND t.status = 'done'
      AND t.archived_at IS NULL
      AND t.assignee_id IS NOT NULL
      AND t.project_id IN (SELECT value FROM json_each(${JSON.stringify(projectIds)}))
      ${people}
      ${only}
    GROUP BY t.assignee_id, ts.skill_id
  `);
  return rows.map((row) => ({
    ...row,
    approved: Number(row.approved),
    firstTime: Number(row.firstTime),
  }));
}

/** Count rows grouped by person, each person's skills sorted most finished first. */
export function byPerson(rows: readonly SkillCountRow[]) {
  const map = new Map<string, SkillCountRow[]>();
  for (const row of rows) map.set(row.memberId, [...(map.get(row.memberId) ?? []), row]);
  for (const [id, list] of map) map.set(id, sortSkillCounts(list));
  return map;
}
