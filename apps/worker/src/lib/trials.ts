import { APPLICANT_RETENTION_MS, type Submission } from "@tishu/shared";
import { and, asc, desc, eq, inArray, isNull, lt, ne } from "drizzle-orm";
import type { Db } from "../db/client";
import { applicants, members, tasks, trialSubmissions } from "../db/schema";

/**
 * Step 5.12: trial tasks. The task is an ordinary task in the opening's project, with no assignee and the person who
 * sent the trial as reviewer. The applicant's hand-ins live in `trial_submissions`, because the applicant isn't a
 * member and `submissions` belongs to members. The reviewer answers on the task's usual review screen.
 */

/** The applicant whose trial this task is, while they're on trial. */
export async function trialApplicantOf(db: Db, teamId: string, taskId: string) {
  const [row] = await db
    .select({ id: applicants.id, name: applicants.name, email: applicants.email })
    .from(applicants)
    .where(
      and(
        eq(applicants.teamId, teamId),
        eq(applicants.trialTaskId, taskId),
        eq(applicants.status, "trial"),
      ),
    );
  return row ?? null;
}

/** A trial task's rounds in the shape of the review screen's history, oldest first. */
export async function trialHistory(db: Db, teamId: string, taskId: string): Promise<Submission[]> {
  const rows = await db
    .select({
      id: trialSubmissions.id,
      round: trialSubmissions.round,
      applicantId: applicants.id,
      applicantName: applicants.name,
      note: trialSubmissions.noteMd,
      links: trialSubmissions.links,
      createdAt: trialSubmissions.createdAt,
      decision: trialSubmissions.decision,
      reviewNote: trialSubmissions.reviewNoteMd,
      reviewerId: trialSubmissions.reviewerId,
      reviewerName: members.name,
      reviewedAt: trialSubmissions.reviewedAt,
    })
    .from(trialSubmissions)
    .innerJoin(applicants, eq(applicants.id, trialSubmissions.applicantId))
    .leftJoin(members, eq(members.id, trialSubmissions.reviewerId))
    .where(and(eq(trialSubmissions.teamId, teamId), eq(trialSubmissions.taskId, taskId)))
    .orderBy(asc(trialSubmissions.round));
  return rows.map((row) => ({
    id: row.id,
    round: row.round,
    memberId: row.applicantId,
    memberName: row.applicantName,
    fromApplicant: true,
    note: row.note,
    links: Array.isArray(row.links) ? row.links : [],
    createdAt: row.createdAt,
    review:
      row.decision && row.reviewedAt !== null
        ? {
            id: row.id,
            reviewerId: row.reviewerId ?? "",
            reviewerName: row.reviewerName ?? "",
            decision: row.decision,
            note: row.reviewNote ?? "",
            createdAt: row.reviewedAt,
          }
        : null,
  }));
}

/** The latest hand-in of a trial, for the review. */
export async function latestTrialRound(db: Db, teamId: string, applicantId: string) {
  const [row] = await db
    .select({
      id: trialSubmissions.id,
      round: trialSubmissions.round,
      decision: trialSubmissions.decision,
    })
    .from(trialSubmissions)
    .where(and(eq(trialSubmissions.teamId, teamId), eq(trialSubmissions.applicantId, applicantId)))
    .orderBy(desc(trialSubmissions.round))
    .limit(1);
  return row ?? null;
}

/**
 * Deletes applicants and their hand-ins. Their trial tasks are archived, not deleted: tasks are never deleted, and a
 * trial task holds only the template's words, nothing of the applicant.
 */
export async function deleteApplicants(
  db: Db,
  rows: readonly { id: string; teamId: string; trialTaskId: string | null }[],
  now: number,
) {
  if (rows.length === 0) return 0;
  const taskIds = rows.flatMap((row) => (row.trialTaskId ? [row.trialTaskId] : []));
  await db.batch([
    db.delete(applicants).where(
      inArray(
        applicants.id,
        rows.map((row) => row.id),
      ),
    ),
    ...(taskIds.length > 0
      ? [
          db
            .update(tasks)
            .set({ archivedAt: now, updatedAt: now })
            .where(and(inArray(tasks.id, taskIds), isNull(tasks.archivedAt))),
        ]
      : []),
  ]);
  return rows.length;
}

/** The cron's part: applicants who didn't join, past the retention period. A batch at a time. */
export async function deleteExpiredApplicants(db: Db, now: number, limit = 50) {
  const expired = await db
    .select({ id: applicants.id, teamId: applicants.teamId, trialTaskId: applicants.trialTaskId })
    .from(applicants)
    .where(
      and(
        lt(applicants.createdAt, now - APPLICANT_RETENTION_MS),
        ne(applicants.status, "accepted"),
      ),
    )
    .limit(limit);
  return deleteApplicants(db, expired, now);
}
