import { z } from "zod";
import { addDays, weekdayOf } from "./timezone";

/**
 * Step 3.05: the team's working week, check-in streaks and the shipped wall.
 *
 * Weekdays are numbered as `weekdayOf` numbers them: Sunday is 0, Saturday is 6.
 */

export const DEFAULT_WORKING_DAYS = [1, 2, 3, 4, 5] as const;
/** How far back a streak is counted, so the Team screen stays inside the Workers CPU limit. */
export const STREAK_LOOKBACK_DAYS = 400;
/** A streak ends after this many days in a row with no check-in, even if all were days off or away. */
export const STREAK_MAX_GAP_DAYS = 31;
/** Below this the Team screen shows nothing beside a name, so no one sees a zero against them. */
export const TEAM_STREAK_MIN = 2;
export const MAX_SHIPPED_LISTED = 100;
export const SHIPPED_NOTE_MAX = 140;

export const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
/** The order the settings show the days in: Monday first. */
export const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

const weekdaySchema = z.number().int().min(0).max(6);

export const teamRhythmSchema = z.object({
  /** The weekdays people are expected to check in. */
  workingDays: z.array(weekdaySchema),
  /** Whether check-in streaks show at all. */
  streaksOn: z.boolean(),
});
export type TeamRhythm = z.infer<typeof teamRhythmSchema>;

/** A set of working days: at least one, each once, kept in order. */
export const workingDaysSchema = z
  .array(weekdaySchema)
  .min(1, { message: "Pick at least one working day" })
  .max(7)
  .refine((days) => new Set(days).size === days.length, { message: "Each day once" })
  .transform((days) => [...days].sort((a, b) => a - b));

export const updateRhythmRequestSchema = z
  .object({ workingDays: workingDaysSchema.optional(), streaksOn: z.boolean().optional() })
  .strict()
  .refine((body) => Object.keys(body).length > 0, { message: "Nothing to change" });
export type UpdateRhythmRequest = z.input<typeof updateRhythmRequestSchema>;

/** A stored list read back: anything unexpected falls back to Monday to Friday rather than breaking a screen. */
export function readWorkingDays(stored: unknown): number[] {
  const parsed = workingDaysSchema.safeParse(stored);
  return parsed.success ? parsed.data : [...DEFAULT_WORKING_DAYS];
}

export const streakSchema = z.object({
  /** Working days in a row with a check-in. */
  days: z.number().int().min(0),
  /** It reached the lookback edge, so it may be longer. */
  capped: z.boolean(),
});
export type Streak = z.infer<typeof streakSchema>;

type DayRange = { fromDay: string; toDay: string };

/**
 * Step 5.09: a streak worked out before, kept so the next count can stop there instead of reading a year of check-ins.
 * `day` is a day with a check-in, and `days`/`capped` are the streak as it stood on that day.
 */
export const streakAnchorSchema = streakSchema.extend({ day: z.string() });
export type StreakAnchor = z.infer<typeof streakAnchorSchema>;

/**
 * A person's check-in streak on `today`, a team day as `YYYY-MM-DD`. Counting back from today:
 * - a working day they weren't away: a check-in adds one, a missing one ends the streak;
 * - today without a check-in yet ends nothing, because the day isn't over;
 * - a day off (not a working weekday) or an away day is skipped: it neither breaks nor extends, even with a check-in;
 * - it stops after `STREAK_LOOKBACK_DAYS` days, and then says it was capped. Days before someone joined have no
 *   check-ins, so the streak ends there by itself.
 */
export function checkinStreak({
  today,
  workingDays,
  checkinDays,
  away,
  lookback = STREAK_LOOKBACK_DAYS,
  anchor,
}: {
  today: string;
  workingDays: readonly number[];
  checkinDays: ReadonlySet<string>;
  away: readonly DayRange[];
  /** How many days back the check-ins given go. Reaching it returns `capped`. */
  lookback?: number;
  /** Reaching this day (with its check-in) adds the streak that stood there, and stops. */
  anchor?: StreakAnchor | null;
}): Streak {
  const working = new Set(workingDays);
  let days = 0;
  let day = today;
  let sinceLast = 0;
  for (let looked = 0; looked < lookback; looked += 1) {
    if (anchor && day === anchor.day && day !== today && checkinDays.has(day)) {
      return { days: days + anchor.days, capped: anchor.capped };
    }
    const counts =
      working.has(weekdayOf(day)) && !away.some((r) => r.fromDay <= day && day <= r.toDay);
    if (checkinDays.has(day)) sinceLast = 0;
    else sinceLast += 1;
    // A month and more with no check-in at all ends it, even when every day was off or away.
    if (sinceLast > STREAK_MAX_GAP_DAYS) return { days, capped: false };
    if (counts) {
      if (checkinDays.has(day)) days += 1;
      else if (day !== today) return { days, capped: false };
    }
    day = addDays(day, -1);
  }
  return { days, capped: true };
}

/** "5 days in a row", "400+ days in a row". */
export function formatStreak(streak: Streak) {
  const count = streak.capped ? `${streak.days}+` : String(streak.days);
  return `${count} ${streak.days === 1 && !streak.capped ? "day" : "days"} in a row`;
}

/** "Mon to Fri", "Sun to Thu", "Sat and Sun", "Mon, Wed and Fri". */
export function formatWorkingDays(workingDays: readonly number[]) {
  const working = new Set(workingDays);
  if (working.size >= 7) return "Every day";
  const list = (days: number[]) => {
    const labels = days.map((day) => WEEKDAY_LABELS[day]);
    return labels.length <= 1
      ? labels.join("")
      : `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
  };
  // A run of days in a row, wrapping round the week: it starts on a working day whose day before is off.
  const start = WEEKDAY_ORDER.find((day) => working.has(day) && !working.has((day + 6) % 7));
  if (start !== undefined) {
    const run: number[] = [];
    for (let day = start; working.has(day) && run.length < 7; day = (day + 1) % 7) run.push(day);
    if (run.length === working.size) {
      return run.length > 2
        ? `${WEEKDAY_LABELS[run[0] ?? 1]} to ${WEEKDAY_LABELS[run[run.length - 1] ?? 5]}`
        : list(run);
    }
  }
  return list(WEEKDAY_ORDER.filter((day) => working.has(day)));
}

/**
 * One plain line from a submission's Markdown note: the first line with words in it, without Markdown marks, links
 * reduced to their text, and cut to `SHIPPED_NOTE_MAX` characters. Null when there's nothing to show.
 */
export function shippedNoteLine(noteMd: string) {
  for (const raw of noteMd.split(/\r?\n/)) {
    const line = raw
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/^\s*(?:[#>]+|[-*+]|\d+[.)])\s+/, "")
      .replace(/[*_`~]+/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (line.length === 0) continue;
    return line.length > SHIPPED_NOTE_MAX
      ? `${line.slice(0, SHIPPED_NOTE_MAX - 1).trimEnd()}…`
      : line;
  }
  return null;
}

export const shippedItemSchema = z.object({
  /** The approval's id. Reactions hang off it. */
  id: z.string(),
  task: z.object({ id: z.string(), key: z.string(), title: z.string() }),
  person: z.object({ id: z.string(), name: z.string() }),
  project: z.object({ id: z.string(), name: z.string() }),
  note: z.string().nullable(),
  approvedAt: z.number(),
  reactions: z.number().int().min(0),
  /** Whether the person asking has reacted. */
  reacted: z.boolean(),
});
export type ShippedItem = z.infer<typeof shippedItemSchema>;

export const shippedResponseSchema = z.object({
  /** The team week shown, Monday to Sunday, as `YYYY-MM-DD`. */
  weekStart: z.string(),
  weekEnd: z.string(),
  items: z.array(shippedItemSchema),
});
export type ShippedResponse = z.infer<typeof shippedResponseSchema>;

export const shippedReactionResponseSchema = z.object({
  reactions: z.number().int().min(0),
  reacted: z.boolean(),
});
export type ShippedReactionResponse = z.infer<typeof shippedReactionResponseSchema>;
