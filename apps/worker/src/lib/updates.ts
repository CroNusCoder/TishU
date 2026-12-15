import {
  addMonths,
  formatMonth,
  formatQuarter,
  formatWeekRange,
  GOAL_STATUS_LABELS,
  monthDays,
  quarterOfDay,
  taskKey,
  type UpdateFact,
  type WeeklyReviewDetail,
  zonedDay,
  zonedDaySpan,
} from "@tishu/shared";
import { and, asc, desc, eq, gte, isNull, lte, ne, or, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { decisions, goals, projects, tasks } from "../db/schema";
import { goalProgress } from "./goals";

// Step 4.08: the facts a drafted update may use. Queries only; each fact says what it counts and where to check it.
// No person is named in a fact: an update can go outside the team, and the draft never needs a name to say what
// shipped.

const DAY_MS = 24 * 60 * 60 * 1000;
/** Titles listed per kind of fact, at most. Enough for an update; more is a report. */
const LIST_MAX = 5;
const TITLE_MAX = 120;

type Team = { id: string; timezone: string; taskPrefix: string | null };

/** Numbers the facts as they're added: f1, f2… */
class FactList {
  readonly facts: UpdateFact[] = [];
  add(label: string, value: number | null, source: UpdateFact["source"]) {
    this.facts.push({ id: `f${this.facts.length + 1}`, label, value, source });
  }
}

const quoted = (title: string) => `"${title.replace(/\s+/g, " ").trim().slice(0, TITLE_MAX)}"`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function monthSpan(month: string, timeZone: string) {
  const { first, last } = monthDays(month);
  return {
    first,
    last,
    start: zonedDaySpan(first, timeZone).start,
    end: zonedDaySpan(last, timeZone).end,
  };
}

/** A month's facts for its update: what was approved, goals, what slipped, decisions and what's due next. */
export async function monthFacts(db: Db, team: Team, month: string, now: number) {
  const list = new FactList();
  const span = monthSpan(month, team.timezone);
  const name = formatMonth(month);
  const key = (number: number | null) =>
    number === null ? "A task" : taskKey(team.taskPrefix, number);
  const live = and(eq(tasks.teamId, team.id), isNull(tasks.archivedAt));

  const approvedInMonth = and(
    live,
    eq(tasks.status, "done"),
    gte(tasks.doneAt, span.start),
    lte(tasks.doneAt, span.end),
  );
  const [approved] = await db
    .select({
      total: sql<number>`count(*)`,
      firstTime: sql<number>`coalesce(sum(CASE WHEN ${tasks.acceptedFirstTime} = 1 THEN 1 ELSE 0 END), 0)`,
    })
    .from(tasks)
    .where(approvedInMonth);
  const total = approved?.total ?? 0;
  list.add(`Tasks approved in ${name}`, total, { label: "Shipped", path: "/shipped" });
  if (total > 0) {
    list.add(
      `Per cent of tasks approved in ${name} that passed on the first hand-in`,
      Math.round(((approved?.firstTime ?? 0) / total) * 100),
      { label: "Shipped", path: "/shipped" },
    );
    const byProject = await db
      .select({ name: projects.name, count: sql<number>`count(*)` })
      .from(tasks)
      .innerJoin(projects, and(eq(projects.id, tasks.projectId), eq(projects.teamId, team.id)))
      .where(approvedInMonth)
      .groupBy(projects.id, projects.name)
      .orderBy(desc(sql`count(*)`), asc(projects.name))
      .limit(LIST_MAX);
    for (const row of byProject) {
      list.add(`Tasks approved in ${name} in the project ${quoted(row.name)}`, row.count, {
        label: "Map",
        path: "/map",
      });
    }
  }

  // Goals of the quarter the month ends in (step 3.03).
  const quarter = quarterOfDay(span.last);
  const goalRows = await db
    .select({
      id: goals.id,
      title: goals.title,
      status: goals.status,
      quarter: goals.quarter,
      progressMode: goals.progressMode,
      manualPercent: goals.manualPercent,
    })
    .from(goals)
    .where(and(eq(goals.teamId, team.id), eq(goals.quarter, quarter), isNull(goals.archivedAt)))
    .orderBy(asc(goals.title))
    .limit(10);
  const progress = await goalProgress(db, team.id, goalRows, team.timezone);
  for (const goal of goalRows) {
    list.add(
      `Per cent progress on the goal ${quoted(goal.title)} (${GOAL_STATUS_LABELS[goal.status]}) for ${formatQuarter(quarter)}`,
      progress.get(goal.id)?.percent ?? null,
      { label: "Goals", path: "/goals" },
    );
  }

  // Due in the month and either still open or approved after the deadline.
  const slippedWhere = and(
    live,
    gte(tasks.dueAt, span.start),
    lte(tasks.dueAt, span.end),
    or(ne(tasks.status, "done"), sql`${tasks.doneAt} > ${tasks.dueAt}`),
  );
  const [slipped] = await db
    .select({ n: sql<number>`count(*)` })
    .from(tasks)
    .where(slippedWhere);
  list.add(`Tasks due in ${name} that missed their deadline`, slipped?.n ?? 0, {
    label: "Tasks",
    path: "/tasks",
  });
  const slippedRows = await db
    .select({
      id: tasks.id,
      number: tasks.number,
      title: tasks.title,
      status: tasks.status,
      dueAt: tasks.dueAt,
      doneAt: tasks.doneAt,
    })
    .from(tasks)
    .where(slippedWhere)
    .orderBy(asc(tasks.dueAt), asc(tasks.id))
    .limit(LIST_MAX);
  for (const row of slippedRows) {
    const due = row.dueAt ?? span.end;
    const late = Math.max(1, Math.ceil(((row.doneAt ?? now) - due) / DAY_MS));
    const how =
      row.status === "done"
        ? `approved ${plural(late, "day", "days")} after its deadline`
        : `still open, ${plural(late, "day", "days")} past its deadline`;
    list.add(`${key(row.number)} ${quoted(row.title)}: ${how}`, null, {
      label: key(row.number),
      path: `/tasks/${row.id}`,
    });
  }

  const decisionWhere = and(
    eq(decisions.teamId, team.id),
    gte(decisions.decidedOn, span.first),
    lte(decisions.decidedOn, span.last),
  );
  const [decided] = await db
    .select({ n: sql<number>`count(*)` })
    .from(decisions)
    .where(decisionWhere);
  list.add(`Decisions recorded in ${name}`, decided?.n ?? 0, {
    label: "Decisions",
    path: "/decisions",
  });
  const decisionRows = await db
    .select({ id: decisions.id, title: decisions.title })
    .from(decisions)
    .where(decisionWhere)
    .orderBy(desc(decisions.decidedOn), desc(decisions.id))
    .limit(LIST_MAX);
  for (const row of decisionRows) {
    list.add(`Decision: ${quoted(row.title)}`, null, {
      label: "Decision",
      path: `/decisions/${row.id}`,
    });
  }

  // What's next: open work due the month after.
  const next = monthSpan(addMonths(month, 1), team.timezone);
  const nextName = formatMonth(addMonths(month, 1));
  const nextWhere = and(
    live,
    ne(tasks.status, "done"),
    gte(tasks.dueAt, next.start),
    lte(tasks.dueAt, next.end),
  );
  const [dueNext] = await db
    .select({ n: sql<number>`count(*)` })
    .from(tasks)
    .where(nextWhere);
  list.add(`Open tasks due in ${nextName}`, dueNext?.n ?? 0, { label: "Tasks", path: "/tasks" });
  const nextRows = await db
    .select({ id: tasks.id, number: tasks.number, title: tasks.title, dueAt: tasks.dueAt })
    .from(tasks)
    .where(nextWhere)
    .orderBy(
      sql`CASE ${tasks.priority} WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END`,
      asc(tasks.dueAt),
    )
    .limit(LIST_MAX);
  for (const row of nextRows) {
    list.add(
      `${key(row.number)} ${quoted(row.title)}: due ${zonedDay(row.dueAt ?? next.start, team.timezone)}`,
      null,
      { label: key(row.number), path: `/tasks/${row.id}` },
    );
  }
  return list.facts;
}

/**
 * A weekly review's facts for its summary, from the review as its owner sees it. Counts and titles only: who was
 * blocked or posted no check-in stays on the review itself.
 */
export function reviewDraftFacts(review: WeeklyReviewDetail) {
  const list = new FactList();
  const week = formatWeekRange(review.weekStart, review.weekEnd);
  const source = { label: "This review", path: `/review/${review.id}` };
  list.add(`Tasks approved in the week ${week}`, review.approvedTotal, source);
  if (review.firstTimeRate !== null) {
    list.add(
      "Per cent of the week's approved tasks that passed on the first hand-in",
      Math.round(review.firstTimeRate * 100),
      source,
    );
  }
  const byProject = new Map<string, number>();
  for (const row of review.approved) {
    byProject.set(row.project.name, (byProject.get(row.project.name) ?? 0) + row.count);
  }
  for (const [name, count] of [...byProject].sort((a, b) => b[1] - a[1]).slice(0, LIST_MAX)) {
    list.add(`Tasks approved in the project ${quoted(name)}`, count, source);
  }
  list.add(
    review.slippedCut
      ? "Tasks due in the week and still open, at least"
      : "Tasks due in the week and still open",
    review.slipped.length,
    source,
  );
  for (const task of review.slipped.slice(0, LIST_MAX)) {
    list.add(
      `${task.key || "A task"} ${quoted(task.title)} in ${quoted(task.project.name)}: slipped`,
      null,
      {
        label: task.key || "Task",
        path: `/tasks/${task.id}`,
      },
    );
  }
  for (const row of review.red) {
    list.add(
      `The project ${quoted(row.project.name)} turned red: ${plural(row.longOverdue, "task", "tasks")} more than 48 hours late, ${plural(row.blocked, "person", "people")} blocked`,
      null,
      { label: "Map", path: "/map" },
    );
  }
  if (review.blocked !== null) {
    list.add("Times someone was blocked during the week", review.blocked.length, source);
  }
  if (review.noCheckins !== null) {
    list.add("People who posted no check-in all week", review.noCheckins.length, source);
  }
  for (const goal of review.goals) {
    const change =
      goal.change === null
        ? ""
        : `, ${goal.change >= 0 ? "up" : "down"} ${Math.abs(goal.change)} points since last week`;
    list.add(
      `Per cent progress on the goal ${quoted(goal.title)} (${GOAL_STATUS_LABELS[goal.status]})${change}`,
      goal.percent,
      { label: "Goals", path: "/goals" },
    );
  }
  return list.facts;
}
