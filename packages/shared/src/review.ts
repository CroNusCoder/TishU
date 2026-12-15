import { z } from "zod";
import type { TaskStatus } from "./tasks";

/** Step 1.13: the work is handed in, the reviewer approves it or asks for changes. */

export const MAX_SUBMISSION_LINKS = 10;
export const SUBMISSION_NOTE_MAX = 10_000;
export const REVIEW_NOTE_MAX = 10_000;

/**
 * A link to the work. Only https, so a link can't run script (`javascript:`) or point at a file on the reader's
 * machine. The server stores it as text and never fetches it.
 */
export const submissionLinkSchema = z
  .string()
  .trim()
  .max(2000)
  // A host (no user name or password before it), then an optional path. No spaces or control characters anywhere.
  .regex(/^https:\/\/[^\s\p{Cc}/?#@\\]+(?:[/?#][^\s\p{Cc}\\]*)?$/iu);

export const MAX_SUBMISSION_FILES = 10;

export const submitTaskRequestSchema = z
  .object({
    note: z.string().trim().max(SUBMISSION_NOTE_MAX).default(""),
    links: z.array(submissionLinkSchema).max(MAX_SUBMISSION_LINKS).default([]),
    /** Files the assignee already uploaded to the task and hasn't handed in before (step 2.06). */
    fileIds: z.array(z.string().min(1).max(64)).max(MAX_SUBMISSION_FILES).default([]),
  })
  .strict()
  // Something has to be handed in: a note, a link, a file, or any mix.
  .refine((body) => body.note.length > 0 || body.links.length > 0 || body.fileIds.length > 0)
  .refine((body) => new Set(body.fileIds).size === body.fileIds.length);
export type SubmitTaskRequest = z.input<typeof submitTaskRequestSchema>;

export const submitTaskResponseSchema = z.object({
  round: z.number(),
  /** Checklist items still unticked. A warning only: handing in with these open is allowed. */
  uncheckedItems: z.number(),
});
export type SubmitTaskResponse = z.infer<typeof submitTaskResponseSchema>;

export const REVIEW_DECISIONS = ["approved", "changes_requested"] as const;
export const reviewDecisionSchema = z.enum(REVIEW_DECISIONS);
export type ReviewDecision = z.infer<typeof reviewDecisionSchema>;

export const reviewTaskRequestSchema = z
  .object({
    decision: reviewDecisionSchema,
    note: z.string().trim().max(REVIEW_NOTE_MAX).default(""),
  })
  .strict()
  // Asking for changes without saying which leaves the member guessing.
  .refine((body) => body.decision === "approved" || body.note.length > 0);
export type ReviewTaskRequest = z.input<typeof reviewTaskRequestSchema>;

export const reviewTaskResponseSchema = z.object({
  status: z.enum(["done", "changes_requested"]),
  acceptedFirstTime: z.boolean(),
});

const reviewSchema = z.object({
  id: z.string(),
  reviewerId: z.string(),
  reviewerName: z.string(),
  decision: reviewDecisionSchema,
  note: z.string(),
  createdAt: z.number(),
});

export const submissionSchema = z.object({
  id: z.string(),
  round: z.number(),
  memberId: z.string(),
  memberName: z.string(),
  /** Step 5.12: handed in by an applicant on a trial task. memberId is then the applicant's id. */
  fromApplicant: z.boolean().optional(),
  note: z.string(),
  links: z.array(z.string()),
  createdAt: z.number(),
  review: reviewSchema.nullable(),
});
export type Submission = z.infer<typeof submissionSchema>;

/** The review part of a task's detail. */
export const taskReviewSchema = z.object({
  /** False when the task has no reviewer: then whoever works on it marks it done. */
  needed: z.boolean(),
  /** Submissions oldest first, each with its review once there is one. */
  history: z.array(submissionSchema),
  acceptedFirstTime: z.boolean().nullable(),
  canSubmit: z.boolean(),
  canReview: z.boolean(),
});
export type TaskReview = z.infer<typeof taskReviewSchema>;

/** Who is asking to move a task, as far as the status rules care. */
export interface StatusMover {
  /** May tick status on this task (`can("edit_task", part "status")`). */
  works: boolean;
  /** May review it (`can("review_submission")`). */
  reviews: boolean;
  /** The task has a reviewer, so handing in goes through review. */
  needsReview: boolean;
}

/**
 * Whether a plain status change (not Submit, not a review) is allowed. Handing in and asking for changes have their
 * own requests, because they carry a note.
 */
export function canMoveStatus(from: TaskStatus, to: TaskStatus, who: StatusMover): boolean {
  if (from === to) return true;
  if (to === "submitted" || to === "changes_requested") return false;
  // Without a reviewer, the loop isn't used: whoever works on it moves it freely.
  if (!who.needsReview) return who.works || who.reviews;
  // A reviewer may set done straight away, and reopen done work.
  if (who.reviews) return true;
  if (!who.works) return false;
  // Waiting on the reviewer, or already accepted: the member can't move it on their own.
  if (from === "submitted" || from === "done") return false;
  if (to === "done") return false;
  // todo, doing and changes_requested among themselves.
  return true;
}

/** The statuses a member can hand in from. */
export const SUBMITTABLE_STATUSES: readonly TaskStatus[] = ["todo", "doing", "changes_requested"];

/** Handed in or finished: the assignee's part is over, so no more deadline reminders or overdue counts. */
export const HANDED_IN_STATUSES = ["submitted", "done"] as const satisfies readonly TaskStatus[];
export const isHandedIn = (status: string) =>
  (HANDED_IN_STATUSES as readonly string[]).includes(status);
