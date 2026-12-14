import { z } from "zod";
import { idSchema } from "./members";
import { type Span, zonedDay, zonedDaySpan } from "./timezone";

/**
 * Step 3.03: a quarter's goals. Quarters are calendar quarters on the team's clock: Q1 is January to March. At most
 * `MAX_ACTIVE_GOALS` are on track or at risk at once, so each one matters.
 */

export const MAX_ACTIVE_GOALS = 5;
export const MAX_GOAL_PROJECTS = 20;

export const GOAL_STATUSES = ["on_track", "at_risk", "done", "dropped"] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];
/** Statuses that take one of the quarter's places. */
export const ACTIVE_GOAL_STATUSES = [
  "on_track",
  "at_risk",
] as const satisfies readonly GoalStatus[];
export const isActiveGoalStatus = (status: GoalStatus) =>
  (ACTIVE_GOAL_STATUSES as readonly GoalStatus[]).includes(status);

export const GOAL_PROGRESS_MODES = ["tasks", "manual"] as const;
export type GoalProgressMode = (typeof GOAL_PROGRESS_MODES)[number];

export const GOAL_STATUS_LABELS: Record<GoalStatus, string> = {
  on_track: "On track",
  at_risk: "At risk",
  done: "Done",
  dropped: "Dropped",
};

const QUARTER_PATTERN = /^(\d{4})-Q([1-4])$/;
export const quarterSchema = z
  .string()
  .regex(QUARTER_PATTERN, { message: "Use a quarter like 2026-Q4" })
  .refine((value) => {
    const year = Number(value.slice(0, 4));
    return year >= 2000 && year <= 2999;
  });

function parts(quarter: string) {
  const match = QUARTER_PATTERN.exec(quarter);
  if (!match) throw new Error(`Not a quarter: ${quarter}`);
  return { year: Number(match[1]), q: Number(match[2]) };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** The quarter a calendar day (`YYYY-MM-DD`) is in. */
export function quarterOfDay(day: string) {
  const month = Number(day.slice(5, 7));
  return `${day.slice(0, 4)}-Q${Math.floor((month - 1) / 3) + 1}`;
}

/** The quarter an instant falls in, on the team's clock. */
export function quarterOf(ms: number, timeZone: string) {
  return quarterOfDay(zonedDay(ms, timeZone));
}

/** First and last calendar day of a quarter. */
export function quarterDays(quarter: string) {
  const { year, q } = parts(quarter);
  const firstMonth = (q - 1) * 3 + 1;
  const lastMonth = firstMonth + 2;
  const lastDay = new Date(Date.UTC(year, lastMonth, 0)).getUTCDate();
  return {
    first: `${year}-${pad(firstMonth)}-01`,
    last: `${year}-${pad(lastMonth)}-${pad(lastDay)}`,
  };
}

/** A quarter on the team's clock, from its first millisecond to its last. */
export function quarterSpan(quarter: string, timeZone: string): Span {
  const { first, last } = quarterDays(quarter);
  return { start: zonedDaySpan(first, timeZone).start, end: zonedDaySpan(last, timeZone).end };
}

/** The quarter `count` quarters after `quarter` (or before, when negative). */
export function addQuarters(quarter: string, count: number) {
  const { year, q } = parts(quarter);
  const index = year * 4 + (q - 1) + count;
  return `${Math.floor(index / 4)}-Q${(index % 4) + 1}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Oct to Dec 2026": a quarter for people. */
export function formatQuarter(quarter: string) {
  const { year, q } = parts(quarter);
  return `${MONTHS[(q - 1) * 3]} to ${MONTHS[(q - 1) * 3 + 2]} ${year}`;
}

/** A goal's progress, 0 to 100. Null in tasks mode when its branches have no tasks this quarter. */
export function goalPercent(
  mode: GoalProgressMode,
  manualPercent: number | null,
  approved: number,
  total: number,
) {
  if (mode === "manual") return manualPercent ?? 0;
  if (total === 0) return null;
  return Math.round((approved / total) * 100);
}

export const goalTitleSchema = z.string().trim().min(1).max(200);
export const goalWhySchema = z.string().trim().max(10_000);

export const saveGoalRequestSchema = z
  .object({
    title: goalTitleSchema,
    whyMd: goalWhySchema.default(""),
    quarter: quarterSchema,
    ownerMemberId: idSchema.nullable().default(null),
    progressMode: z.enum(GOAL_PROGRESS_MODES),
    manualPercent: z.number().int().min(0).max(100).nullable().default(null),
    status: z.enum(GOAL_STATUSES).default("on_track"),
    projectIds: z.array(idSchema).max(MAX_GOAL_PROJECTS).default([]),
  })
  .strict()
  .refine((body) => body.progressMode === "tasks" || body.manualPercent !== null, {
    message: "Set how far along it is",
    path: ["manualPercent"],
  })
  .refine((body) => body.progressMode === "manual" || body.projectIds.length > 0, {
    message: "Link at least one branch, or set progress by hand",
    path: ["projectIds"],
  })
  .refine((body) => new Set(body.projectIds).size === body.projectIds.length, {
    message: "Each branch once",
    path: ["projectIds"],
  });
export type SaveGoalRequest = z.input<typeof saveGoalRequestSchema>;

export const goalsQuerySchema = z.object({ quarter: quarterSchema.optional() }).strict();

const named = z.object({ id: z.string(), name: z.string() });

export const goalSchema = z.object({
  id: z.string(),
  title: z.string(),
  whyMd: z.string(),
  quarter: z.string(),
  owner: named.nullable(),
  progressMode: z.enum(GOAL_PROGRESS_MODES),
  manualPercent: z.number().int().nullable(),
  status: z.enum(GOAL_STATUSES),
  /** 0 to 100; null when no tasks count toward it yet. */
  percent: z.number().int().min(0).max(100).nullable(),
  approved: z.number().int().min(0),
  total: z.number().int().min(0),
  /** The linked branches this reader may see. */
  projects: z.array(named),
  /** Linked branches this reader can't see: counted, never named. */
  hiddenProjects: z.number().int().min(0),
  updatedAt: z.number(),
});
export type Goal = z.infer<typeof goalSchema>;

export const goalsResponseSchema = z.object({
  quarter: z.string(),
  /** This quarter on the team's clock, for the page's "now" button. */
  currentQuarter: z.string(),
  goals: z.array(goalSchema),
  activeCount: z.number().int().min(0),
  limit: z.number().int(),
  canManage: z.boolean(),
});
export type GoalsResponse = z.infer<typeof goalsResponseSchema>;

export const goalResponseSchema = z.object({ goal: goalSchema, canManage: z.boolean() });
export type GoalResponse = z.infer<typeof goalResponseSchema>;

/** "+8 since last week", "No change since last week", or null when there is nothing to compare with. */
export function formatGoalChange(change: number | null) {
  if (change === null) return null;
  if (change === 0) return "No change since last week";
  return `${change > 0 ? "+" : "−"}${Math.abs(change)} since last week`;
}
