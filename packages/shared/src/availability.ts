import { z } from "zod";
import { isIsoDay } from "./dates";
import { idSchema } from "./members";
import { addDays } from "./timezone";

// Away days (step 2.08). Days are calendar days (`YYYY-MM-DD`) in the team's timezone, both ends included. The reason
// is one of three labels and never free text, so nothing private is written down.

export const AWAY_REASONS = ["exams", "leave", "other"] as const;
export type AwayReason = (typeof AWAY_REASONS)[number];
export const AWAY_REASON_LABELS: Record<AwayReason, string> = {
  exams: "Exams",
  leave: "Leave",
  other: "Other",
};

/** The longest stretch one entry can cover. Longer absences are a status change, not away days. */
export const MAX_AWAY_DAYS = 120;
/** The widest window one list request can cover: a month view with its leading and trailing weeks fits easily. */
export const MAX_AWAY_WINDOW_DAYS = 62;

const daySchema = z.string().refine(isIsoDay, { message: "Use a date like 2026-12-31" });

/** Days from `from` to `to`, both included; 0 if `to` is before `from`. */
export function daysBetween(from: string, to: string) {
  return (
    Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
  );
}

export const setAwayRequestSchema = z
  .object({
    memberId: idSchema,
    fromDay: daySchema,
    toDay: daySchema,
    reason: z.enum(AWAY_REASONS),
  })
  .strict()
  .refine((body) => body.fromDay <= body.toDay, {
    message: "The last day can't be before the first",
    path: ["toDay"],
  })
  .refine((body) => daysBetween(body.fromDay, body.toDay) <= MAX_AWAY_DAYS, {
    message: `Away days can cover up to ${MAX_AWAY_DAYS} days at a time`,
    path: ["toDay"],
  });
export type SetAwayRequest = z.input<typeof setAwayRequestSchema>;

export const listAwayQuerySchema = z
  .object({ from: daySchema, to: daySchema, memberId: idSchema.optional() })
  .strict()
  .refine(
    (q) => q.from <= q.to && daysBetween(q.from, q.to) <= MAX_AWAY_WINDOW_DAYS,
    "Ask for up to two months at a time",
  );

export const awayRangeSchema = z.object({
  id: z.string(),
  memberId: z.string(),
  memberName: z.string(),
  fromDay: z.string(),
  toDay: z.string(),
  reason: z.enum(AWAY_REASONS),
  /** Whether the person asking may remove it. */
  canRemove: z.boolean(),
});
export type AwayRange = z.infer<typeof awayRangeSchema>;

export const listAwayResponseSchema = z.object({ away: z.array(awayRangeSchema) });
export const setAwayResponseSchema = z.object({ id: z.string() });

/** Just the days, as the task form and assignee picker get them. */
export const awaySpanSchema = z.object({ fromDay: z.string(), toDay: z.string() });
export type AwaySpan = z.infer<typeof awaySpanSchema>;

/** The stretch that covers `day`, if any. */
export function awayOn<T extends AwaySpan>(spans: readonly T[], day: string): T | undefined {
  return spans.find((span) => span.fromDay <= day && day <= span.toDay);
}

/**
 * The last day of the absence that covers `day`, joining stretches that touch or overlap ("exams" then "leave"), or
 * `null` when they aren't away that day. "Away until" means they are back the day after.
 */
export function awayUntil(spans: readonly AwaySpan[], day: string): string | null {
  if (!awayOn(spans, day)) return null;
  const sorted = [...spans].sort((a, b) => a.fromDay.localeCompare(b.fromDay));
  let until = day;
  for (const span of sorted) {
    if (span.toDay < until) continue;
    if (span.fromDay > addDays(until, 1)) break;
    until = span.toDay;
  }
  return until;
}

/** Each day from `from` to `to` that falls inside one of the stretches, for shading a calendar. */
export function awayDays(spans: readonly AwaySpan[], from: string, to: string): Set<string> {
  const days = new Set<string>();
  for (const span of spans) {
    let day = span.fromDay < from ? from : span.fromDay;
    const last = span.toDay > to ? to : span.toDay;
    while (day <= last) {
      days.add(day);
      day = addDays(day, 1);
    }
  }
  return days;
}
