import { z } from "zod";
import { isIsoDay } from "./dates";
import { GOAL_STATUSES } from "./goals";
import { idSchema } from "./members";

/**
 * Step 3.02: last week on one page. The facts are compiled once, on the team's Monday, with queries only, and kept as
 * JSON. Each fact names its project or person, so a reader sees only what they may see.
 */

const daySchema = z.string().refine(isIsoDay, { message: "Use a date like 2026-12-31" });
const count = z.number().int().min(0);

/** Tasks approved last week, for one project and the person who handed them in. */
const approvedFactSchema = z.object({
  projectId: z.string(),
  memberId: z.string(),
  count: count,
  /** How many of them were approved on the first hand-in. */
  firstTime: count,
});

/** A task that was due last week and was still open when the review was compiled. Its title as it was then. */
const slippedFactSchema = z.object({
  taskId: z.string(),
  number: z.number().int().nullable(),
  title: z.string(),
  projectId: z.string(),
  assigneeId: z.string().nullable(),
  dueAt: z.number(),
});

/** A project that was red at some point last week, by the map's rules (step 1.15), and why. */
const redFactSchema = z.object({
  projectId: z.string(),
  /** Tasks that were more than 48 hours overdue during the week. */
  longOverdue: count,
  /** People whose check-in that week said they were blocked. */
  blocked: count,
});

/** One stretch of someone being blocked that overlapped last week. */
const blockedFactSchema = z.object({
  memberId: z.string(),
  projectId: z.string(),
  fromDay: daySchema,
  /** When it started: the first blocked check-in's time. */
  from: z.number(),
  /** When it was resolved, or they posted a check-in that wasn't blocked. Null: still blocked when compiled. */
  until: z.number().nullable(),
});

/** A goal of the quarter the week ends in (step 3.03), as it stood when compiled. */
const goalFactSchema = z.object({
  goalId: z.string(),
  title: z.string(),
  status: z.enum(GOAL_STATUSES),
  percent: z.number().int().min(0).max(100).nullable(),
  /** The same goal's percent in last week's review. Null when last week had no review or no figure for it. */
  previous: z.number().int().min(0).max(100).nullable(),
});
export type GoalFact = z.infer<typeof goalFactSchema>;

export const weeklyReviewFactsSchema = z.object({
  version: z.literal(1),
  approved: z.array(approvedFactSchema),
  slipped: z.array(slippedFactSchema),
  /** True when more tasks slipped than `MAX_SLIPPED`. */
  slippedCut: z.boolean(),
  red: z.array(redFactSchema),
  blocked: z.array(blockedFactSchema),
  /** Active leads and members who posted no check-in all week and weren't away on every weekday. */
  noCheckins: z.array(z.string()),
  /** Step 3.03. Reviews compiled before goals existed have none. */
  goals: z.array(goalFactSchema).default([]),
});
export type WeeklyReviewFacts = z.infer<typeof weeklyReviewFactsSchema>;
export type ApprovedFact = z.infer<typeof approvedFactSchema>;

/** Slipped tasks kept per review, oldest due first. More than this and the review says how many it left out. */
export const MAX_SLIPPED = 100;

export const reviewNotesSchema = z.string().trim().max(10_000);

const named = z.object({ id: z.string(), name: z.string() });

export const weeklyReviewSummarySchema = z.object({
  id: z.string(),
  weekStart: daySchema,
  weekEnd: daySchema,
  publishedAt: z.number().nullable(),
});
export type WeeklyReviewSummary = z.infer<typeof weeklyReviewSummarySchema>;

export const weeklyReviewsResponseSchema = z.object({
  reviews: z.array(weeklyReviewSummarySchema),
  canManage: z.boolean(),
});
export type WeeklyReviewsResponse = z.infer<typeof weeklyReviewsResponseSchema>;

export const weeklyReviewDetailSchema = weeklyReviewSummarySchema.extend({
  compiledAt: z.number(),
  publishedBy: z.string().nullable(),
  notesMd: z.string(),
  canManage: z.boolean(),
  approved: z.array(z.object({ project: named, person: named, count: count, firstTime: count })),
  approvedTotal: count,
  /** Share of the approvals shown that passed first time, 0 to 1. Null when nothing was approved. */
  firstTimeRate: z.number().min(0).max(1).nullable(),
  slipped: z.array(
    z.object({
      id: z.string(),
      key: z.string(),
      title: z.string(),
      project: named,
      assignee: named.nullable(),
      dueAt: z.number(),
    }),
  ),
  /** True when more tasks slipped than the review keeps. */
  slippedCut: z.boolean(),
  red: z.array(z.object({ project: named, longOverdue: count, blocked: count })),
  /** Null when this person doesn't see blocked flags anywhere. */
  blocked: z
    .array(
      z.object({
        person: named,
        project: named,
        fromDay: daySchema,
        hours: z.number().int().min(0),
        stillBlocked: z.boolean(),
      }),
    )
    .nullable(),
  /** Null unless they manage the review. */
  noCheckins: z.array(named).nullable(),
  goals: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      status: z.enum(GOAL_STATUSES),
      percent: z.number().int().min(0).max(100).nullable(),
      /** Points since last week's review; null when there is nothing to compare with. */
      change: z.number().int().nullable(),
    }),
  ),
});
export type WeeklyReviewDetail = z.infer<typeof weeklyReviewDetailSchema>;

export const saveReviewNotesRequestSchema = z.object({ notesMd: reviewNotesSchema }).strict();
export type SaveReviewNotesRequest = z.infer<typeof saveReviewNotesRequestSchema>;

export const reviewWeekQuerySchema = z.object({ week: daySchema.optional() }).strict();

export { idSchema as weeklyReviewIdSchema };

/** Share of approvals that passed first time, from the rows a person may see. */
export function approvalFirstTimeRate(rows: readonly Pick<ApprovedFact, "count" | "firstTime">[]) {
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  if (total === 0) return null;
  return rows.reduce((sum, row) => sum + row.firstTime, 0) / total;
}

/** "2 days" or "5 hours": how long a blocked spell lasted, for people. */
export function formatBlockedFor(hours: number) {
  if (hours < 1) return "under an hour";
  if (hours < 48) return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  const days = Math.round(hours / 24);
  return `${days} days`;
}

const dayLabel = (day: string, withYear: boolean) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    ...(withYear ? { year: "numeric" } : {}),
    // A calendar day has no zone: read it as written.
    timeZone: "UTC",
  });

/** "30 Nov – 6 Dec 2026": the week a review covers. */
export function formatWeekRange(weekStart: string, weekEnd: string) {
  return `${dayLabel(weekStart, weekStart.slice(0, 4) !== weekEnd.slice(0, 4))} – ${dayLabel(weekEnd, true)}`;
}
