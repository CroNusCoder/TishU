import { viaSchema } from "./via";
import { z } from "zod";
import { awaySpanSchema } from "./availability";
import { attachmentSchema } from "./files";
import { MAX_TASK_GUIDES, resolvedGuideSchema } from "./guides";
import { skillRefsSchema, skillSchema } from "./skills";
import { idSchema } from "./members";
import { taskReviewSchema } from "./review";
import { streakSchema } from "./rhythm";

/** "doing" is In progress. Submitted and changes_requested are the review loop (step 1.13). */
export const TASK_STATUSES = ["todo", "doing", "submitted", "changes_requested", "done"] as const;
/**
 * Step 5.09: every status but done. The worker asks for open work as `status IN (these)`, which SQLite can seek on, rather
 * than `status <> 'done'`, which makes it walk every done task too.
 */
export const OPEN_TASK_STATUSES = ["todo", "doing", "submitted", "changes_requested"] as const;
export const taskStatusSchema = z.enum(TASK_STATUSES);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

export const TASK_PRIORITIES = ["low", "normal", "high"] as const;
export const taskPrioritySchema = z.enum(TASK_PRIORITIES);
export type TaskPriority = z.infer<typeof taskPrioritySchema>;

const titleSchema = z.string().trim().min(1).max(200);
const detailsSchema = z.string().trim().max(10_000).nullable();
const dueAtSchema = z.number().int().positive().nullable();
const labelSchema = z.string().trim().min(1).max(200);

/** A task's short name, its team's prefix and its number, as in KOV-42 (step 1.10). */
export const taskKey = (prefix: string | null, number: number) => `${prefix ?? "TSK"}-${number}`;

/** KOV-42 in a path: 2 to 4 capitals, a dash, a number. Lower case is accepted and read as capitals. */
export const taskKeySchema = z
  .string()
  .regex(/^[A-Za-z]{2,4}-[1-9][0-9]{0,8}$/)
  .transform((value) => {
    const [prefix = "", number = "0"] = value.toUpperCase().split("-");
    return { prefix, number: Number(number) };
  });

export const createTaskRequestSchema = z.object({
  projectId: idSchema,
  title: titleSchema,
  details: detailsSchema.optional(),
  /** Markdown: what the finished work looks like. */
  doneExample: detailsSchema.optional(),
  assigneeId: idSchema.nullable().optional(),
  /** Who checks the work. Left out, it's the person creating the task. */
  reviewerId: idSchema.nullable().optional(),
  priority: taskPrioritySchema.optional(),
  dueAt: dueAtSchema.optional(),
  promptVersionId: idSchema.nullable().optional(),
  checklist: z.array(labelSchema).max(100).optional(),
  /** Guides picked for the task (step 1.12). */
  guideIds: z.array(idSchema).max(MAX_TASK_GUIDES).optional(),
  /** Skills picked or typed in (step 2.10). */
  skills: skillRefsSchema.optional(),
  notifyAssignee: z.boolean().optional(),
  remindBefore: z.boolean().optional(),
  remindAtDeadline: z.boolean().optional(),
  /** A draft from the member's Captured list (step 3.09): its files move to the new task and the draft is gone. */
  captureId: idSchema.optional(),
});
export type CreateTaskRequest = z.input<typeof createTaskRequestSchema>;

export const updateTaskRequestSchema = z
  .object({
    status: taskStatusSchema.optional(),
    projectId: idSchema.optional(),
    title: titleSchema.optional(),
    details: detailsSchema.optional(),
    doneExample: detailsSchema.optional(),
    assigneeId: idSchema.nullable().optional(),
    reviewerId: idSchema.nullable().optional(),
    priority: taskPrioritySchema.optional(),
    dueAt: dueAtSchema.optional(),
    promptVersionId: idSchema.nullable().optional(),
    remindBefore: z.boolean().optional(),
    remindAtDeadline: z.boolean().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0);
export type UpdateTaskRequest = z.input<typeof updateTaskRequestSchema>;

export const createTaskResponseSchema = z.object({
  id: z.string(),
  key: z.string(),
  assigneeId: z.string().nullable(),
});

export const listTasksQuerySchema = z
  .object({
    scope: z.enum(["mine", "everyone"]).default("everyone"),
    status: taskStatusSchema.optional(),
    projectId: idSchema.optional(),
    dueFrom: z.coerce.number().int().positive().optional(),
    dueBefore: z.coerce.number().int().positive().optional(),
    /** Step 3.10: only tasks tagged with this skill. */
    skillId: idSchema.optional(),
    /**
     * Step 5.09: a page of older done tasks, finished before this time, newest first. Without it the list holds the open
     * tasks and the ones done in the last `RECENT_DONE_DAYS` days, and `olderDoneBefore` says where older ones start.
     */
    doneBefore: z.coerce.number().int().positive().optional(),
    /** With `doneBefore`: also tasks finished at that very time whose id sorts before this one (the page's last). */
    doneBeforeId: idSchema.optional(),
  })
  .strict();

/** Step 5.09: how far back the task list shows done tasks before "Show older" (docs/scale.md). */
export const RECENT_DONE_DAYS = 14;
/** Step 5.09: done tasks per page of "Show older". */
export const DONE_PAGE_SIZE = 50;

export const taskSummarySchema = z.object({
  id: z.string(),
  /** Its number on the team, shown with the prefix as `key`, such as KOV-42. */
  number: z.number(),
  key: z.string(),
  title: z.string(),
  status: taskStatusSchema,
  priority: taskPrioritySchema,
  dueAt: z.number().nullable(),
  doneAt: z.number().nullable(),
  projectId: z.string(),
  projectName: z.string(),
  assigneeId: z.string().nullable(),
  assigneeName: z.string().nullable(),
  createdBy: z.string(),
  /** Who checks the work (step 1.13). Null: nobody, so the assignee marks it done. */
  reviewerId: z.string().nullable(),
  promptId: z.string().nullable(),
  promptTitle: z.string().nullable(),
});
export type TaskSummary = z.infer<typeof taskSummarySchema>;

export const listTasksResponseSchema = z.object({
  tasks: z.array(taskSummarySchema),
  /**
   * Step 5.09: when there may be older done tasks than the list holds, the time to pass as `doneBefore` to read the next
   * page of them. Null when there are none, or when the list asked for a range of deadlines (which holds them all).
   */
  olderDoneBefore: z.number().nullable().default(null),
  /** Pass as `doneBeforeId` with `olderDoneBefore`, so tasks finished at the same moment are neither skipped nor repeated. */
  olderDoneBeforeId: z.string().nullable().default(null),
});
export type ListTasksResponse = z.infer<typeof listTasksResponseSchema>;

export const homeResponseSchema = z.object({
  /** Work handed in that waits on this member as the task's reviewer, oldest first (step 1.13). */
  toReview: z.array(taskSummarySchema),
  overdue: z.array(taskSummarySchema),
  today: z.array(taskSummarySchema),
  week: z.array(taskSummarySchema),
  /** Step 3.05: your check-in streak. Null when streaks are off, or for owners, admins and guests. */
  streak: streakSchema.nullable(),
});
export type HomeResponse = z.infer<typeof homeResponseSchema>;

const personSchema = z.object({ id: z.string(), name: z.string() });

export const checklistItemSchema = z.object({
  id: z.string(),
  label: z.string(),
  done: z.boolean(),
  sort: z.number(),
});
export type ChecklistItem = z.infer<typeof checklistItemSchema>;

export const commentSchema = z.object({
  id: z.string(),
  authorId: z.string(),
  authorName: z.string(),
  body: z.string(),
  createdAt: z.number(),
  mentions: z.array(personSchema),
  /** "claude" when written through the Claude connector (step 3.01). */
  via: viaSchema,
});
export type TaskComment = z.infer<typeof commentSchema>;

export const taskDetailSchema = taskSummarySchema.extend({
  details: z.string().nullable(),
  doneExample: z.string().nullable(),
  reviewerId: z.string().nullable(),
  reviewerName: z.string().nullable(),
  /** The guide block (step 1.12): picked guides, else the project's, else the nearest project above's. */
  guides: z.array(resolvedGuideSchema),
  /** The guides picked for this task, for the edit form. Only ones they can read. */
  guideIds: z.array(z.string()),
  /** The task's skills (step 2.10). */
  skills: z.array(skillSchema),
  createdByName: z.string(),
  /** "claude" when created through the Claude connector (step 3.01). */
  via: viaSchema,
  /** Names from the top of the tree down, leaving out anything this member can't see. */
  projectPath: z.array(z.string()),
  promptVersionId: z.string().nullable(),
  promptVersion: z.number().nullable(),
  remindBefore: z.boolean(),
  remindAtDeadline: z.boolean(),
  checklist: z.array(checklistItemSchema),
  /** Handing in and review (step 1.13). */
  review: taskReviewSchema,
  checklistDone: z.number(),
  checklistTotal: z.number(),
  comments: z.array(commentSchema),
  files: z.array(attachmentSchema),
  /** Who can see this task's project, so who can be assigned or mentioned. */
  people: z.array(personSchema),
  /** From `can()`: change what it is, tick status and checklist, change who does it, comment. */
  can: z.object({
    edit: z.boolean(),
    work: z.boolean(),
    assign: z.boolean(),
    comment: z.boolean(),
  }),
});
export type TaskDetail = z.infer<typeof taskDetailSchema>;

export const addChecklistItemRequestSchema = z.object({ label: labelSchema });
export const updateChecklistItemRequestSchema = z
  .object({ label: labelSchema.optional(), done: z.boolean().optional() })
  .strict()
  .refine((body) => Object.keys(body).length > 0);

export const changesQuerySchema = z
  .object({ since: z.coerce.number().int().nonnegative().optional() })
  .strict();
export const changesResponseSchema = z.object({ changed: z.boolean(), now: z.number() });
export type ChangesResponse = z.infer<typeof changesResponseSchema>;

export const idResponseSchema = z.object({ id: z.string() });

export const createCommentRequestSchema = z.object({ body: z.string().trim().min(1).max(5000) });
export const createCommentResponseSchema = z.object({
  id: z.string(),
  mentions: z.array(z.string()),
});

export const projectPeopleResponseSchema = z.object({
  people: z.array(
    personSchema.extend({
      /** Their away days from today on, in the team's timezone (step 2.08). Empty for a guest asking. */
      away: z.array(awaySpanSchema).default([]),
    }),
  ),
});
