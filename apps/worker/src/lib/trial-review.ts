import type { ReviewTaskRequest } from "@tishu/shared";
import { and, eq, isNull } from "drizzle-orm";
import type { Context } from "hono";
import { ulid } from "ulid";
import { getDb } from "../db/client";
import { auditLog, tasks, teams, trialSubmissions } from "../db/schema";
import { trialFeedbackEmail } from "../email/messages";
import { mailerFor, sendEmail } from "../email/send";
import { apiError } from "./http";
import { latestTrialRound, trialApplicantOf } from "./trials";
import type { AppEnv, AuthContext } from "../types";

export { trialApplicantOf };

/**
 * Step 5.12: the reviewer answers an applicant's hand-in on the usual review screen. The answer is kept on the hand-in,
 * and the applicant gets an email asking them to sign in and read it. It never counts toward the team's review stats.
 */
export async function reviewTrial(
  c: Context<AppEnv>,
  auth: AuthContext,
  task: { id: string },
  applicant: { id: string; email: string },
  body: Required<ReviewTaskRequest>,
  now: number,
) {
  const db = getDb(c.env);
  const latest = await latestTrialRound(db, auth.team.id, applicant.id);
  if (!latest || latest.decision !== null) throw apiError(409, "status_not_allowed");
  const approved = body.decision === "approved";
  const status = approved ? "done" : "changes_requested";

  const [answered] = await db.batch([
    // Only an unanswered hand-in: a second reviewer answering at the same time changes nothing.
    db
      .update(trialSubmissions)
      .set({
        decision: body.decision,
        reviewNoteMd: body.note,
        reviewerId: auth.member.id,
        reviewedAt: now,
      })
      .where(and(eq(trialSubmissions.id, latest.id), isNull(trialSubmissions.decision)))
      .returning({ id: trialSubmissions.id }),
    db
      .update(tasks)
      .set({ status, doneAt: approved ? now : null, updatedAt: now })
      .where(
        and(eq(tasks.id, task.id), eq(tasks.teamId, auth.team.id), eq(tasks.status, "submitted")),
      ),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, auth.team.id)),
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: auth.team.id,
      actorId: auth.member.id,
      action: "task.reviewed",
      targetKind: "task",
      targetId: task.id,
      detail: { decision: body.decision, round: latest.round, trial: true },
      at: now,
    }),
  ]);
  if (answered.length === 0) throw apiError(409, "already_reviewed");

  const mailer = mailerFor(c.env);
  if (mailer) {
    await sendEmail(
      db,
      mailer.config,
      mailer.sender,
      {
        teamId: auth.team.id,
        memberId: null,
        to: applicant.email,
        kind: "trial_feedback",
        message: trialFeedbackEmail({
          teamName: auth.team.name,
          appOrigin: mailer.config.appOrigin,
          email: applicant.email,
        }),
      },
      now,
    );
  }
  return { status, acceptedFirstTime: false };
}
