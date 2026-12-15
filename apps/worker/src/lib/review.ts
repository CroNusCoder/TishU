import {
  type Actor,
  can,
  type StatusMover,
  type Submission,
  SUBMITTABLE_STATUSES,
  type TaskReview,
  type TaskStatus,
} from "@tishu/shared";
import { and, asc, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { members, reviews, submissions } from "../db/schema";
import { trialHistory } from "./trials";

/** How many rounds the detail shows. A task going round more often than this has a different problem. */
const MAX_ROUNDS = 100;

interface ReviewedTask {
  projectId: string;
  createdBy: string;
  assigneeId: string | null;
  reviewerId: string | null;
  status: TaskStatus;
  acceptedFirstTime: boolean | null;
}

/** What the status rules need to know about who is asking (step 1.13). */
export function moverFor(actor: Actor, task: ReviewedTask): StatusMover {
  return {
    works: can(actor, "edit_task", {
      projectId: task.projectId,
      createdBy: task.createdBy,
      assigneeId: task.assigneeId,
      part: "status",
    }),
    reviews: mayReview(actor, task),
    needsReview: task.reviewerId !== null,
  };
}

export const mayReview = (actor: Actor, task: { projectId: string; reviewerId: string | null }) =>
  can(actor, "review_submission", { projectId: task.projectId, reviewerId: task.reviewerId });

/** Only the person doing the task hands it in, and only when someone will check it. */
export const maySubmit = (actor: Actor, task: ReviewedTask) =>
  task.assigneeId === actor.id &&
  task.reviewerId !== null &&
  SUBMITTABLE_STATUSES.includes(task.status) &&
  can(actor, "submit_work");

/** Every round for a task, oldest first, each with its review once there is one. */
export async function loadReviewHistory(db: Db, teamId: string, taskId: string) {
  const [submissionRows, reviewRows] = await db.batch([
    db
      .select({
        id: submissions.id,
        round: submissions.round,
        memberId: submissions.memberId,
        memberName: members.name,
        note: submissions.noteMd,
        links: submissions.links,
        createdAt: submissions.createdAt,
      })
      .from(submissions)
      .innerJoin(members, eq(members.id, submissions.memberId))
      .where(and(eq(submissions.taskId, taskId), eq(submissions.teamId, teamId)))
      .orderBy(asc(submissions.round))
      .limit(MAX_ROUNDS),
    db
      .select({
        id: reviews.id,
        submissionId: reviews.submissionId,
        reviewerId: reviews.reviewerId,
        reviewerName: members.name,
        decision: reviews.decision,
        note: reviews.noteMd,
        createdAt: reviews.createdAt,
      })
      .from(reviews)
      .innerJoin(submissions, eq(submissions.id, reviews.submissionId))
      .innerJoin(members, eq(members.id, reviews.reviewerId))
      .where(and(eq(submissions.taskId, taskId), eq(reviews.teamId, teamId))),
  ]);
  return submissionRows.map((row): Submission => {
    const review = reviewRows.find((r) => r.submissionId === row.id);
    return {
      ...row,
      links: Array.isArray(row.links) ? row.links : [],
      review: review
        ? {
            id: review.id,
            reviewerId: review.reviewerId,
            reviewerName: review.reviewerName,
            decision: review.decision,
            note: review.note,
            createdAt: review.createdAt,
          }
        : null,
    };
  });
}

export async function loadTaskReview(
  db: Db,
  teamId: string,
  actor: Actor,
  task: ReviewedTask & { id: string },
): Promise<TaskReview> {
  return {
    needed: task.reviewerId !== null,
    // Step 5.12: a trial task's rounds were handed in by an applicant, and live apart from members' hand-ins.
    history: [
      ...(await loadReviewHistory(db, teamId, task.id)),
      ...(await trialHistory(db, teamId, task.id)),
    ],
    acceptedFirstTime: task.acceptedFirstTime,
    canSubmit: maySubmit(actor, task),
    canReview: task.status === "submitted" && mayReview(actor, task),
  };
}
