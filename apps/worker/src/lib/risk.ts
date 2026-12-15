import {
  addDays,
  type AtRiskTask,
  awayWorkingDays,
  compareRisk,
  lateLookbackStart,
  readWorkingDays,
  RISK_RULES,
  type RiskFacts,
  type RiskResponse,
  riskOf,
  riskWindowEnd,
  zonedDay,
} from "@tishu/shared";
import { and, eq, gte, isNotNull, isNull, lte, ne, sql } from "drizzle-orm";
import { inIds } from "../auth/access";
import type { Db } from "../db/client";
import {
  checklistItems,
  checkins,
  comments,
  members,
  projects,
  reviews,
  submissions,
  tasks,
  teams,
  unavailableDays,
} from "../db/schema";
import type { AuthContext } from "../types";

// Step 4.07: the risk radar. Rules only, from a handful of grouped queries; the scoring itself is `riskOf` in
// packages/shared, so the web, the connector and the tests all read the same numbers.

/** Open tasks looked at, at most. A micro startup has far fewer due in a week; this keeps a request's CPU bounded. */
const MAX_CANDIDATES = 300;

type Team = Pick<AuthContext["team"], "id" | "timezone" | "workingDays">;

/** Every open task in these projects due within the window or already overdue, scored, strongest first. */
export async function scoreRisks(db: Db, team: Team, projectIds: string[], now: number) {
  if (projectIds.length === 0) return [];
  const candidates = await db
    .select({
      id: tasks.id,
      key: sql<string>`coalesce(${teams.taskPrefix}, 'TSK') || '-' || coalesce(${tasks.number}, 0)`,
      title: tasks.title,
      status: tasks.status,
      dueAt: tasks.dueAt,
      createdAt: tasks.createdAt,
      updatedAt: tasks.updatedAt,
      projectId: tasks.projectId,
      projectName: projects.name,
      assigneeId: tasks.assigneeId,
      assigneeName: members.name,
    })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .innerJoin(teams, eq(teams.id, tasks.teamId))
    .leftJoin(members, eq(members.id, tasks.assigneeId))
    .where(
      and(
        eq(tasks.teamId, team.id),
        isNull(tasks.archivedAt),
        isNull(projects.archivedAt),
        inIds(tasks.projectId, projectIds),
        ne(tasks.status, "done"),
        isNotNull(tasks.dueAt),
        lte(tasks.dueAt, riskWindowEnd(now)),
      ),
    )
    .orderBy(tasks.dueAt, tasks.id)
    .limit(MAX_CANDIDATES);
  if (candidates.length === 0) return [];

  const taskIds = candidates.map((t) => t.id);
  const assigneeIds = [...new Set(candidates.flatMap((t) => (t.assigneeId ? [t.assigneeId] : [])))];
  const candidateProjects = [...new Set(candidates.map((t) => t.projectId))];
  const today = zonedDay(now, team.timezone);
  const yesterday = addDays(today, -1);

  const [checklist, commented, handedIn, sentBack, away, history, blocked] = await Promise.all([
    db
      .select({
        taskId: checklistItems.taskId,
        total: sql<number>`count(*)`.mapWith(Number),
        done: sql<number>`sum(case when ${checklistItems.done} then 1 else 0 end)`.mapWith(Number),
      })
      .from(checklistItems)
      .where(and(eq(checklistItems.teamId, team.id), inIds(checklistItems.taskId, taskIds)))
      .groupBy(checklistItems.taskId),
    db
      .select({
        taskId: comments.taskId,
        last: sql<number>`max(${comments.createdAt})`.mapWith(Number),
      })
      .from(comments)
      .where(and(eq(comments.teamId, team.id), inIds(comments.taskId, taskIds)))
      .groupBy(comments.taskId),
    db
      .select({
        taskId: submissions.taskId,
        last: sql<number>`max(${submissions.createdAt})`.mapWith(Number),
      })
      .from(submissions)
      .where(and(eq(submissions.teamId, team.id), inIds(submissions.taskId, taskIds)))
      .groupBy(submissions.taskId),
    db
      .select({ taskId: submissions.taskId, rounds: sql<number>`count(*)`.mapWith(Number) })
      .from(reviews)
      .innerJoin(submissions, eq(submissions.id, reviews.submissionId))
      .where(
        and(
          eq(reviews.teamId, team.id),
          eq(reviews.decision, "changes_requested"),
          inIds(submissions.taskId, taskIds),
        ),
      )
      .groupBy(submissions.taskId),
    assigneeIds.length === 0
      ? Promise.resolve([])
      : db
          .select({
            memberId: unavailableDays.memberId,
            fromDay: unavailableDays.fromDay,
            toDay: unavailableDays.toDay,
          })
          .from(unavailableDays)
          .where(
            and(
              eq(unavailableDays.teamId, team.id),
              gte(unavailableDays.toDay, today),
              inIds(unavailableDays.memberId, assigneeIds),
            ),
          ),
    // Only tasks that were finished count: an open overdue task is already scored on its own.
    assigneeIds.length === 0
      ? Promise.resolve([])
      : db
          .select({
            memberId: tasks.assigneeId,
            finished: sql<number>`count(*)`.mapWith(Number),
            late: sql<number>`sum(case when ${tasks.doneAt} > ${tasks.dueAt} then 1 else 0 end)`.mapWith(
              Number,
            ),
          })
          .from(tasks)
          .where(
            and(
              eq(tasks.teamId, team.id),
              eq(tasks.status, "done"),
              isNotNull(tasks.dueAt),
              gte(tasks.doneAt, lateLookbackStart(now)),
              inIds(tasks.assigneeId, assigneeIds),
            ),
          )
          .groupBy(tasks.assigneeId),
    // Blocked as the map has it (step 1.15): a flagged check-in from today or yesterday that nobody has cleared.
    db
      .select({ projectId: checkins.projectId, count: sql<number>`count(*)`.mapWith(Number) })
      .from(checkins)
      .where(
        and(
          eq(checkins.teamId, team.id),
          eq(checkins.isBlocked, true),
          gte(checkins.day, yesterday),
          inIds(checkins.projectId, candidateProjects),
        ),
      )
      .groupBy(checkins.projectId),
  ]);

  const byTask = <T extends { taskId: string }>(rows: T[]) =>
    new Map(rows.map((r) => [r.taskId, r]));
  const checklistOf = byTask(checklist);
  const commentOf = byTask(commented);
  const handInOf = byTask(handedIn);
  const sentBackOf = byTask(sentBack);
  const historyOf = new Map(history.map((h) => [h.memberId, h]));
  const blockedOf = new Map(blocked.map((b) => [b.projectId, b.count]));
  const awayOf = new Map<string, { fromDay: string; toDay: string }[]>();
  for (const span of away) awayOf.set(span.memberId, [...(awayOf.get(span.memberId) ?? []), span]);
  const workingDays = readWorkingDays(team.workingDays);

  return candidates
    .map((task) => {
      const dueAt = task.dueAt ?? now;
      const status = task.status === "done" ? "submitted" : task.status;
      const list = checklistOf.get(task.id);
      const past = task.assigneeId ? historyOf.get(task.assigneeId) : undefined;
      const facts: RiskFacts = {
        status,
        createdAt: task.createdAt,
        dueAt,
        checklistDone: list?.done ?? 0,
        checklistTotal: list?.total ?? 0,
        lastActivityAt: Math.max(
          task.updatedAt,
          commentOf.get(task.id)?.last ?? 0,
          handInOf.get(task.id)?.last ?? 0,
        ),
        awayDays: task.assigneeId
          ? awayWorkingDays(
              awayOf.get(task.assigneeId) ?? [],
              today,
              zonedDay(dueAt, team.timezone),
              workingDays,
            )
          : 0,
        history: task.assigneeId ? { finished: past?.finished ?? 0, late: past?.late ?? 0 } : null,
        blocked: blockedOf.get(task.projectId) ?? 0,
        sentBack: sentBackOf.get(task.id)?.rounds ?? 0,
      };
      return { task: { ...task, dueAt, status }, ...riskOf(facts, now) };
    })
    .sort((a, b) =>
      compareRisk(
        { score: a.score, dueAt: a.task.dueAt, id: a.task.id },
        { score: b.score, dueAt: b.task.dueAt, id: b.task.id },
      ),
    );
}

/** The radar as the API returns it: the top of the list, and a count per project for the map. */
export async function riskRadar(db: Db, team: Team, projectIds: string[], now: number) {
  const scored = (await scoreRisks(db, team, projectIds, now)).filter(
    (s) => s.score >= RISK_RULES.threshold,
  );
  const counts = new Map<string, number>();
  for (const s of scored) counts.set(s.task.projectId, (counts.get(s.task.projectId) ?? 0) + 1);
  const body: RiskResponse = {
    tasks: scored.slice(0, RISK_RULES.listMax).map((s): AtRiskTask => ({
      id: s.task.id,
      key: s.task.key,
      title: s.task.title,
      status: s.task.status,
      dueAt: s.task.dueAt,
      projectId: s.task.projectId,
      projectName: s.task.projectName,
      assigneeId: s.task.assigneeId,
      assigneeName: s.task.assigneeName,
      score: s.score,
      reasons: s.reasons.slice(0, 2),
    })),
    projects: [...counts].map(([projectId, count]) => ({ projectId, count })),
    total: scored.length,
  };
  return body;
}
