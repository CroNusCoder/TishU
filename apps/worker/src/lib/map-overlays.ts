import {
  addDays,
  ENDING_SOON_DAYS,
  guidesMissing,
  heavyBranches,
  type MapOverlaysResponse,
  quarterOf,
  thisWeekIn,
  zonedDay,
  zonedDaySpan,
} from "@tishu/shared";
import { sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { OPEN_SQL, TASKS_BY_OPEN_STATUS } from "./open-tasks";

type ProjectRow = { id: string; parent_id: string | null; name: string };
type CountRow = { project_id: string; assignee_id: string | null; open: number; due_week: number };
type MemberRow = { id: string; name: string; status: string; ends_on: number | null };
type GoalRow = {
  id: string;
  title: string;
  status: MapOverlaysResponse["goals"][number]["status"];
};
type LinkRow = { goal_id: string; project_id: string };

/**
 * Step 3.06: the four map overlays for one member, from one call. Six reads, each over the team's rows once (goals only
 * this quarter's); everything is then cut down to the projects this member can see. Work in projects they can't see
 * counts nowhere, not even in a person's total.
 */
export async function loadMapOverlays(
  db: Db,
  team: { id: string; timezone: string },
  visibleIds: readonly string[],
  now: number,
): Promise<MapOverlaysResponse> {
  const week = thisWeekIn(team.timezone, now);
  const quarter = quarterOf(now, team.timezone);
  const [projects, counts, people, guided, goals, links] = await Promise.all([
    db.all<ProjectRow>(sql`
      SELECT id, parent_id, name FROM projects
      WHERE team_id = ${team.id} AND archived_at IS NULL
      ORDER BY sort, name`),
    db.all<CountRow>(sql`
      SELECT
        project_id,
        assignee_id,
        COUNT(*) AS open,
        COUNT(*) FILTER (WHERE due_at BETWEEN ${week.start} AND ${week.end}) AS due_week
      FROM ${TASKS_BY_OPEN_STATUS}
      WHERE team_id = ${team.id} AND ${OPEN_SQL} AND archived_at IS NULL
      GROUP BY project_id, assignee_id`),
    db.all<MemberRow>(sql`
      SELECT id, name, status, ends_on FROM members WHERE team_id = ${team.id}`),
    db.all<{ project_id: string }>(sql`
      SELECT DISTINCT project_id FROM guides
      WHERE team_id = ${team.id} AND archived_at IS NULL AND project_id IS NOT NULL`),
    db.all<GoalRow>(sql`
      SELECT id, title, status FROM goals
      WHERE team_id = ${team.id} AND quarter = ${quarter} AND archived_at IS NULL AND status <> 'dropped'
      ORDER BY created_at, id`),
    db.all<LinkRow>(sql`
      SELECT goal_id, project_id FROM goal_projects WHERE team_id = ${team.id}`),
  ]);

  const visible = new Set(visibleIds);
  const shown = projects.filter((row) => visible.has(row.id));
  const overlayProjects = projects.map((row) => ({
    id: row.id,
    parentId: row.parent_id,
    name: row.name,
  }));
  const nameOf = new Map(projects.map((row) => [row.id, row.name]));
  const active = new Map(
    people.filter((person) => person.status === "active").map((person) => [person.id, person]),
  );
  const seenCounts = counts.filter((row) => visible.has(row.project_id) && row.open > 0);

  const openByProject = new Map<string, number>();
  for (const row of seenCounts) {
    openByProject.set(row.project_id, (openByProject.get(row.project_id) ?? 0) + row.open);
  }

  // Ending soon: active people whose last day is within 14 team days, on the projects where they hold open tasks.
  const endingBy = zonedDaySpan(
    addDays(zonedDay(now, team.timezone), ENDING_SOON_DAYS),
    team.timezone,
  ).end;
  const endingProjects = new Map<string, { id: string; name: string; open: number }[]>();
  for (const row of seenCounts) {
    const person = row.assignee_id ? active.get(row.assignee_id) : undefined;
    if (!person || person.ends_on === null || person.ends_on < now || person.ends_on > endingBy) {
      continue;
    }
    endingProjects.set(person.id, [
      ...(endingProjects.get(person.id) ?? []),
      { id: row.project_id, name: nameOf.get(row.project_id) ?? "", open: row.open },
    ]);
  }
  const ending = [...endingProjects]
    .map(([memberId, list]) => {
      const person = active.get(memberId);
      return {
        memberId,
        name: person?.name ?? "",
        endsOn: person?.ends_on ?? 0,
        projects: inMapOrder(list, shown),
      };
    })
    .sort((a, b) => a.endsOn - b.endsOn || a.name.localeCompare(b.name));

  // Workload: each active person's open tasks and those due this team week, in the projects this member sees.
  const load = new Map<string, { open: number; dueThisWeek: number }>();
  for (const row of seenCounts) {
    if (!row.assignee_id || !active.has(row.assignee_id)) continue;
    const was = load.get(row.assignee_id) ?? { open: 0, dueThisWeek: 0 };
    load.set(row.assignee_id, {
      open: was.open + row.open,
      dueThisWeek: was.dueThisWeek + row.due_week,
    });
  }
  const workloadPeople = [...load]
    .map(([id, sums]) => ({ id, name: active.get(id)?.name ?? "", ...sums }))
    .sort((a, b) => b.open - a.open || a.name.localeCompare(b.name));
  const names = new Map([...active.values()].map((person) => [person.id, person.name]));
  const heavy = heavyBranches({
    projects: overlayProjects,
    visible,
    names,
    counts: seenCounts.map((row) => ({
      projectId: row.project_id,
      memberId: row.assignee_id && active.has(row.assignee_id) ? row.assignee_id : null,
      open: row.open,
    })),
  });

  const goalLinks = new Map<string, string[]>();
  for (const link of links) {
    if (!visible.has(link.project_id)) continue;
    goalLinks.set(link.goal_id, [...(goalLinks.get(link.goal_id) ?? []), link.project_id]);
  }

  return {
    guides: {
      missing: guidesMissing({
        projects: overlayProjects,
        visible,
        withGuide: new Set(guided.map((row) => row.project_id)),
        openByProject,
      }),
    },
    ending,
    workload: { people: workloadPeople, heavy },
    goals: goals
      .map((goal) => ({
        id: goal.id,
        title: goal.title,
        status: goal.status,
        projects: inMapOrder(
          (goalLinks.get(goal.id) ?? []).map((id) => ({ id, name: nameOf.get(id) ?? "" })),
          shown,
        ),
      }))
      .filter((goal) => goal.projects.length > 0),
  };
}

/** The map's own order (sort, then name), so lists read the same way as the map. */
function inMapOrder<T extends { id: string }>(list: T[], order: { id: string }[]) {
  const at = new Map(order.map((row, index) => [row.id, index]));
  return [...list].sort((a, b) => (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0));
}
