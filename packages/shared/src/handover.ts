import { z } from "zod";
import { idSchema, memberStatusSchema, memberSummarySchema } from "./members";
import { taskStatusSchema } from "./tasks";

/**
 * Step 2.12: handing work over when someone leaves. Seven days before their end date they and their lead see a
 * "Wrap up" card. When an owner or admin ends or revokes someone, a wizard asks who takes each open task, each
 * submission waiting on their review and each branch they own. Nothing moves without a choice; whatever is left goes
 * to the branch owner after the end date.
 */

/** Days before the end date that the Wrap up card shows. */
export const WRAP_UP_DAYS = 7;
export const WRAP_UP_MS = WRAP_UP_DAYS * 24 * 60 * 60 * 1000;
export const MAX_HANDOVER_NOTE = 8000;
/** Items one handover may move. A person with more hands the rest over in a second pass, or to the fallback. */
export const MAX_HANDOVER_ITEMS = 100;

export const handoverPersonSchema = z.object({ id: z.string(), name: z.string() });
export type HandoverPerson = z.infer<typeof handoverPersonSchema>;

export const handoverTaskSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: taskStatusSchema,
  dueAt: z.number().nullable(),
  projectId: z.string(),
  projectName: z.string(),
});
export type HandoverTask = z.infer<typeof handoverTaskSchema>;

export const handoverBranchSchema = z.object({ id: z.string(), name: z.string() });
export type HandoverBranch = z.infer<typeof handoverBranchSchema>;

export const handoverNoteSchema = z.object({
  md: z.string(),
  updatedAt: z.number(),
});
export type HandoverNote = z.infer<typeof handoverNoteSchema>;

/** What someone leaving still holds: the Wrap up card and the top of the wizard. */
export const handoverWorkSchema = z.object({
  member: z.object({
    id: z.string(),
    name: z.string(),
    endsOn: z.number().nullable(),
    status: memberStatusSchema,
  }),
  openTasks: z.array(handoverTaskSchema),
  waitingReview: z.array(handoverTaskSchema),
  branches: z.array(handoverBranchSchema),
  note: handoverNoteSchema.nullable(),
  canEditNote: z.boolean(),
});
export type HandoverWork = z.infer<typeof handoverWorkSchema>;

export const wrapUpResponseSchema = z.object({
  cards: z.array(handoverWorkSchema.extend({ isYou: z.boolean() })),
});
export type WrapUpResponse = z.infer<typeof wrapUpResponseSchema>;

/** The wizard's view: the work, plus who may take each piece. */
export const handoverPlanResponseSchema = handoverWorkSchema.extend({
  taskCandidates: z.record(z.string(), z.array(handoverPersonSchema)),
  branchCandidates: z.array(handoverPersonSchema),
});
export type HandoverPlanResponse = z.infer<typeof handoverPlanResponseSchema>;

export const saveHandoverNoteRequestSchema = z
  .object({ md: z.string().trim().max(MAX_HANDOVER_NOTE) })
  .strict();

const taskMoveSchema = z.object({ taskId: idSchema, toId: idSchema }).strict();
const branchMoveSchema = z.object({ projectId: idSchema, toId: idSchema }).strict();

export const handOverRequestSchema = z
  .object({
    /** What happens to them after the work moves. */
    action: z.enum(["end", "revoke"]),
    tasks: z.array(taskMoveSchema).max(MAX_HANDOVER_ITEMS).default([]),
    reviews: z.array(taskMoveSchema).max(MAX_HANDOVER_ITEMS).default([]),
    branches: z.array(branchMoveSchema).max(MAX_HANDOVER_ITEMS).default([]),
  })
  .strict()
  .refine((body) => unique(body.tasks.map((t) => t.taskId)), { path: ["tasks"] })
  .refine((body) => unique(body.reviews.map((t) => t.taskId)), { path: ["reviews"] })
  .refine((body) => unique(body.branches.map((b) => b.projectId)), { path: ["branches"] });
export type HandOverRequest = z.input<typeof handOverRequestSchema>;

const unique = (ids: string[]) => new Set(ids).size === ids.length;

export const handOverResponseSchema = z.object({
  member: memberSummarySchema,
  moved: z.number(),
  left: z.number(),
});
export type HandOverResponse = z.infer<typeof handOverResponseSchema>;

/** Whether the Wrap up card shows for someone ending at `endsOn`. */
export const inWrapUpWindow = (endsOn: number | null, now: number) =>
  endsOn !== null && endsOn > now && endsOn - now <= WRAP_UP_MS;

/**
 * People who may take every piece in `lists` at once: the "one person for all" choice. Ordered as the first list.
 */
export function peopleForAll(lists: readonly (readonly HandoverPerson[])[]): HandoverPerson[] {
  const [first, ...rest] = lists;
  if (!first) return [];
  return first.filter((person) => rest.every((list) => list.some((p) => p.id === person.id)));
}
