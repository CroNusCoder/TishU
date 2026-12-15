import {
  addDays,
  DEFAULT_WORKING_DAYS,
  type GoalFact,
  HEALTH_RULES,
  MAX_SLIPPED,
  thisWeekIn,
  quarterOfDay,
  type WeeklyReviewFacts,
  readWorkingDays,
  weekdayOf,
  weeklyReviewFactsSchema,
  zonedDay,
  zonedDaySpan,
} from "@tishu/shared";
import { and, asc, eq, gt, gte, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { ulid } from "ulid";
import type { Db } from "../db/client";
import {
  checkins,
  goals,
  members,
  reviews,
  submissions,
  tasks,
  teams,
  unavailableDays,
  weeklyReviews,
} from "../db/schema";
import { EXPECTED_ROLES } from "./checkins";
import { goalProgress } from "./goals";

// Step 3.02: compiling last week's facts. Queries only, so a cron run stays inside its CPU budget.

/** Last week on the team's clock: Monday's date, Sunday's date, and the instants they start and end. */
export function lastWeekOf(now: number, timeZone: string) {
  const thisWeek = thisWeekIn(timeZone, now);
  const weekStart = zonedDay(thisWeek.start - 1, timeZone);
  const monday = addDays(weekStart, -((new Date(`${weekStart}T00:00:00Z`).getUTCDay() + 6) % 7));
  const sunday = addDays(monday, 6);
  return {
    weekStart: monday,
    weekEnd: sunday,
    start: zonedDaySpan(monday, timeZone).start,
    end: zonedDaySpan(sunday, timeZone).end,
  };
}

type Week = ReturnType<typeof lastWeekOf>;

/** Blocked spells looked at start this long before the week, so one that began earlier still counts. */
const SPELL_LOOKBACK_DAYS = 14;

async function approvedFacts(db: Db, teamId: string, week: Week) {
  const rows = await db
    .select({
      projectId: tasks.projectId,
      memberId: submissions.memberId,
      count: sql<number>`count(*)`,
      firstTime: sql<number>`sum(case when ${submissions.round} = 1 then 1 else 0 end)`,
    })
    .from(reviews)
    .innerJoin(submissions, eq(submissions.id, reviews.submissionId))
    .innerJoin(tasks, eq(tasks.id, submissions.taskId))
    .where(
      and(
        eq(reviews.teamId, teamId),
        eq(reviews.decision, "approved"),
        gte(reviews.createdAt, week.start),
        lte(reviews.createdAt, week.end),
      ),
    )
    .groupBy(tasks.projectId, submissions.memberId)
    .orderBy(asc(tasks.projectId), asc(submissions.memberId));
  return rows.map((row) => ({
    ...row,
    count: Number(row.count),
    firstTime: Number(row.firstTime),
  }));
}

async function slippedFacts(db: Db, teamId: string, week: Week) {
  const rows = await db
    .select({
      taskId: tasks.id,
      number: tasks.number,
      title: tasks.title,
      projectId: tasks.projectId,
      assigneeId: tasks.assigneeId,
      dueAt: tasks.dueAt,
    })
    .from(tasks)
    .where(
      and(
        eq(tasks.teamId, teamId),
        isNull(tasks.archivedAt),
        ne(tasks.status, "done"),
        gte(tasks.dueAt, week.start),
        lte(tasks.dueAt, week.end),
      ),
    )
    .orderBy(asc(tasks.dueAt), asc(tasks.id))
    .limit(MAX_SLIPPED + 1);
  return {
    slipped: rows.slice(0, MAX_SLIPPED).map((row) => ({ ...row, dueAt: row.dueAt ?? week.start })),
    slippedCut: rows.length > MAX_SLIPPED,
  };
}

/** The map's red rules (step 1.15), over the whole week instead of one moment. */
async function redFacts(db: Db, teamId: string, week: Week) {
  const late = HEALTH_RULES.longOverdueMs;
  // A task is red from 48 hours past its due time until it's done: that window has to touch the week.
  const longOverdue = await db
    .select({ projectId: tasks.projectId, count: sql<number>`count(*)` })
    .from(tasks)
    .where(
      and(
        eq(tasks.teamId, teamId),
        isNotNull(tasks.dueAt),
        sql`${tasks.dueAt} + ${late} <= ${week.end}`,
        or(
          isNull(tasks.doneAt),
          and(gt(tasks.doneAt, week.start), sql`${tasks.doneAt} > ${tasks.dueAt} + ${late}`),
        ),
        or(
          isNull(tasks.archivedAt),
          and(
            gt(tasks.archivedAt, week.start),
            sql`${tasks.archivedAt} > ${tasks.dueAt} + ${late}`,
          ),
        ),
        or(ne(tasks.status, "done"), isNotNull(tasks.doneAt)),
      ),
    )
    .groupBy(tasks.projectId);
  const blocked = await db
    .select({
      projectId: checkins.projectId,
      count: sql<number>`count(distinct ${checkins.memberId})`,
    })
    .from(checkins)
    .where(
      and(
        eq(checkins.teamId, teamId),
        gte(checkins.day, week.weekStart),
        lte(checkins.day, week.weekEnd),
        isNotNull(checkins.blocked),
      ),
    )
    .groupBy(checkins.projectId);

  const byProject = new Map<string, { projectId: string; longOverdue: number; blocked: number }>();
  const entry = (projectId: string) => {
    let found = byProject.get(projectId);
    if (!found) {
      found = { projectId, longOverdue: 0, blocked: 0 };
      byProject.set(projectId, found);
    }
    return found;
  };
  for (const row of longOverdue) entry(row.projectId).longOverdue = Number(row.count);
  for (const row of blocked) entry(row.projectId).blocked = Number(row.count);
  return [...byProject.values()].sort((a, b) => a.projectId.localeCompare(b.projectId));
}

type SpellRow = {
  memberId: string;
  projectId: string;
  day: string;
  blocked: string | null;
  createdAt: number;
  resolvedAt: number | null;
};

/**
 * Stretches of being blocked. One runs over a person's check-ins that say they're blocked, day after day, and ends
 * when someone resolves it or they post a check-in that isn't blocked. Exported for the tests.
 */
export function blockedSpells(rows: readonly SpellRow[], week: Week) {
  const byMember = new Map<string, SpellRow[]>();
  for (const row of rows) {
    const list = byMember.get(row.memberId) ?? [];
    list.push(row);
    byMember.set(row.memberId, list);
  }
  const spells: WeeklyReviewFacts["blocked"] = [];
  for (const [memberId, list] of byMember) {
    list.sort((a, b) => a.day.localeCompare(b.day));
    let open: WeeklyReviewFacts["blocked"][number] | null = null;
    const close = (until: number | null) => {
      if (open) {
        open.until = until;
        spells.push(open);
      }
      open = null;
    };
    for (const row of list) {
      if (row.blocked === null) {
        close(row.createdAt);
        continue;
      }
      open ??= {
        memberId,
        projectId: row.projectId,
        fromDay: row.day,
        from: row.createdAt,
        until: null,
      };
      if (row.resolvedAt !== null) close(row.resolvedAt);
    }
    close(null);
  }
  return spells
    .filter(
      (spell) =>
        spell.fromDay <= week.weekEnd && (spell.until === null || spell.until >= week.start),
    )
    .sort((a, b) => a.from - b.from || a.memberId.localeCompare(b.memberId));
}

async function blockedFacts(db: Db, teamId: string, week: Week) {
  const who = await db
    .selectDistinct({ memberId: checkins.memberId })
    .from(checkins)
    .where(
      and(
        eq(checkins.teamId, teamId),
        gte(checkins.day, addDays(week.weekStart, -SPELL_LOOKBACK_DAYS)),
        lte(checkins.day, week.weekEnd),
        isNotNull(checkins.blocked),
      ),
    );
  if (who.length === 0) return [];
  const rows = await db
    .select({
      memberId: checkins.memberId,
      projectId: checkins.projectId,
      day: checkins.day,
      blocked: checkins.blocked,
      createdAt: checkins.createdAt,
      resolvedAt: checkins.resolvedAt,
    })
    .from(checkins)
    .where(
      and(
        eq(checkins.teamId, teamId),
        inArray(
          checkins.memberId,
          who.map((row) => row.memberId),
        ),
        gte(checkins.day, addDays(week.weekStart, -SPELL_LOOKBACK_DAYS)),
      ),
    );
  return blockedSpells(rows, week);
}

/** The team's working days in the week (step 3.05), from Monday to Sunday. */
const workingDaysOf = (week: Week, workingDays: number[]) =>
  [0, 1, 2, 3, 4, 5, 6]
    .map((offset) => addDays(week.weekStart, offset))
    .filter((day) => workingDays.includes(weekdayOf(day)));

async function noCheckinFacts(db: Db, teamId: string, week: Week, workingDays: number[]) {
  const people = await db
    .select({ id: members.id })
    .from(members)
    .where(
      and(
        eq(members.teamId, teamId),
        eq(members.status, "active"),
        inArray(members.role, EXPECTED_ROLES),
        lte(members.createdAt, week.end),
      ),
    )
    .orderBy(asc(members.id));
  if (people.length === 0) return [];
  const [posted, away] = await Promise.all([
    db
      .selectDistinct({ memberId: checkins.memberId })
      .from(checkins)
      .where(
        and(
          eq(checkins.teamId, teamId),
          gte(checkins.day, week.weekStart),
          lte(checkins.day, week.weekEnd),
        ),
      ),
    db
      .select({
        memberId: unavailableDays.memberId,
        fromDay: unavailableDays.fromDay,
        toDay: unavailableDays.toDay,
      })
      .from(unavailableDays)
      .where(
        and(
          eq(unavailableDays.teamId, teamId),
          lte(unavailableDays.fromDay, week.weekEnd),
          gte(unavailableDays.toDay, week.weekStart),
        ),
      ),
  ]);
  const postedIds = new Set(posted.map((row) => row.memberId));
  const weekdays = workingDaysOf(week, workingDays);
  const awayAllWeek = (memberId: string) =>
    weekdays.every((day) =>
      away.some(
        (range) => range.memberId === memberId && range.fromDay <= day && day <= range.toDay,
      ),
    );
  return people.map((person) => person.id).filter((id) => !postedIds.has(id) && !awayAllWeek(id));
}

/**
 * Step 3.03: the goals of the quarter the week ends in, with progress now and in last week's review. Progress counts
 * tasks up to the moment of compiling, so "change since last week" compares one Monday's figure with the last.
 */
async function goalFacts(db: Db, teamId: string, week: Week, timeZone: string) {
  const quarter = quarterOfDay(week.weekEnd);
  const [rows, [lastReview]] = await Promise.all([
    db
      .select()
      .from(goals)
      .where(and(eq(goals.teamId, teamId), eq(goals.quarter, quarter), isNull(goals.archivedAt)))
      .orderBy(asc(goals.createdAt))
      .limit(50),
    db
      .select({ facts: weeklyReviews.facts })
      .from(weeklyReviews)
      .where(
        and(
          eq(weeklyReviews.teamId, teamId),
          eq(weeklyReviews.weekStart, addDays(week.weekStart, -7)),
        ),
      ),
  ]);
  if (rows.length === 0) return [];
  const progress = await goalProgress(db, teamId, rows, timeZone);
  const before = lastReview ? weeklyReviewFactsSchema.safeParse(lastReview.facts) : null;
  const previous = new Map(
    (before?.success ? before.data.goals : []).map((goal) => [goal.goalId, goal.percent]),
  );
  return rows.map((row): GoalFact => ({
    goalId: row.id,
    title: row.title,
    status: row.status,
    percent: progress.get(row.id)?.percent ?? null,
    previous: previous.get(row.id) ?? null,
  }));
}

/** Last week's facts for one team. */
export async function compileFacts(
  db: Db,
  teamId: string,
  week: Week,
  timeZone: string,
  workingDays: number[] = [...DEFAULT_WORKING_DAYS],
) {
  const [approved, slipped, red, blocked, noCheckins, goalRows] = await Promise.all([
    approvedFacts(db, teamId, week),
    slippedFacts(db, teamId, week),
    redFacts(db, teamId, week),
    blockedFacts(db, teamId, week),
    noCheckinFacts(db, teamId, week, workingDays),
    goalFacts(db, teamId, week, timeZone),
  ]);
  const facts: WeeklyReviewFacts = {
    version: 1,
    approved,
    slipped: slipped.slipped,
    slippedCut: slipped.slippedCut,
    red,
    blocked,
    noCheckins,
    goals: goalRows,
  };
  return facts;
}

/**
 * Compiles last week's review for one team, once. Nothing happens if it exists already, or if the team was made after
 * the week ended. Returns the new draft's id, or null when none was made.
 */
export async function compileWeeklyReview(
  db: Db,
  /** `workingDays` as stored (step 3.05); Monday to Friday when left out. */
  team: { id: string; timezone: string; workingDays?: unknown },
  now: number,
) {
  const week = lastWeekOf(now, team.timezone);
  const [existing] = await db
    .select({ id: weeklyReviews.id })
    .from(weeklyReviews)
    .where(and(eq(weeklyReviews.teamId, team.id), eq(weeklyReviews.weekStart, week.weekStart)));
  if (existing) return null;
  const [row] = await db
    .select({ createdAt: teams.createdAt })
    .from(teams)
    .where(eq(teams.id, team.id));
  if (!row || row.createdAt > week.end) return null;
  const facts = await compileFacts(
    db,
    team.id,
    week,
    team.timezone,
    readWorkingDays(team.workingDays),
  );
  const inserted = await db
    .insert(weeklyReviews)
    .values({
      id: ulid(now),
      teamId: team.id,
      weekStart: week.weekStart,
      facts,
      compiledAt: now,
    })
    .onConflictDoNothing()
    .returning({ id: weeklyReviews.id });
  return inserted[0]?.id ?? null;
}
