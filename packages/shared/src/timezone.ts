// Days and weeks in a team's own timezone (an IANA name), using Intl only. Times are UTC epoch milliseconds.
// Unlike IST, most zones have daylight saving, so a day can be 23 or 25 hours and midnight can be skipped.

export const DEFAULT_TIME_ZONE = "Asia/Kolkata";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A stretch of time from its first millisecond to its last, both included. */
export type Span = { start: number; end: number };

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string) {
  let format = formatters.get(timeZone);
  if (!format) {
    // Throws a RangeError for a name that isn't a timezone.
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(timeZone, format);
  }
  return format;
}

export function isTimeZone(value: string) {
  try {
    formatter(value);
    return true;
  } catch {
    return false;
  }
}

/** The wall-clock reading in `timeZone` at an instant, written as if it were UTC. */
function wallClock(ms: number, timeZone: string) {
  const parts: Record<string, number> = {};
  for (const part of formatter(timeZone).formatToParts(ms)) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return Date.UTC(
    parts.year ?? 0,
    (parts.month ?? 1) - 1,
    parts.day ?? 1,
    parts.hour ?? 0,
    parts.minute ?? 0,
    parts.second ?? 0,
  );
}

/** How far `timeZone` is ahead of UTC at an instant. */
function offsetAt(ms: number, timeZone: string) {
  const wholeSecond = Math.floor(ms / 1000) * 1000;
  return wallClock(wholeSecond, timeZone) - wholeSecond;
}

/** The calendar day an instant falls on in `timeZone`, as `YYYY-MM-DD`. */
export function zonedDay(ms: number, timeZone: string) {
  return new Date(wallClock(ms, timeZone)).toISOString().slice(0, 10);
}

/** The first instant of a calendar day in `timeZone`. `midnight` is that day's 00:00 written as if it were UTC. */
function startOfWallDay(midnight: number, timeZone: string) {
  // No zone changes its offset twice within two days, so midnight used one of these two offsets.
  const before = midnight - offsetAt(midnight - DAY_MS, timeZone);
  const after = midnight - offsetAt(midnight + DAY_MS, timeZone);
  const valid = [before, after].filter((t) => t + offsetAt(t, timeZone) === midnight);
  if (valid.length > 0) return Math.min(...valid);
  // Clocks jumped forward over midnight, so the day starts at the jump. Find it to the second.
  let low = Math.min(before, after);
  let high = Math.max(before, after);
  while (high - low > 1000) {
    const middle = low + Math.floor((high - low) / 2000) * 1000;
    if (middle + offsetAt(middle, timeZone) < midnight) low = middle;
    else high = middle;
  }
  return high;
}

function dayParts(day: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const midnight = match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : NaN;
  if (Number.isNaN(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day) {
    throw new Error(`Not a date: ${day}`);
  }
  return midnight;
}

/** A calendar day in `timeZone`, from its first millisecond to its last. */
export function zonedDaySpan(day: string, timeZone: string): Span {
  const midnight = dayParts(day);
  return {
    start: startOfWallDay(midnight, timeZone),
    end: startOfWallDay(midnight + DAY_MS, timeZone) - 1,
  };
}

/** Today in `timeZone`. */
export function todayIn(timeZone: string, now: number): Span {
  return zonedDaySpan(zonedDay(now, timeZone), timeZone);
}

/** This week in `timeZone`, Monday to Sunday. */
export function thisWeekIn(timeZone: string, now: number): Span {
  const today = dayParts(zonedDay(now, timeZone));
  const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * DAY_MS;
  return {
    start: startOfWallDay(monday, timeZone),
    end: startOfWallDay(monday + 7 * DAY_MS, timeZone) - 1,
  };
}

/** The calendar day `count` days after `day` (or before, when negative). */
export function addDays(day: string, count: number) {
  return new Date(dayParts(day) + count * DAY_MS).toISOString().slice(0, 10);
}

/** The last millisecond Home looks at: the end of the 7th day after today in `timeZone`. */
export function homeWeekEnd(now: number, timeZone: string) {
  return zonedDaySpan(addDays(zonedDay(now, timeZone), 7), timeZone).end;
}

/**
 * Where a deadline falls on Home, in the team's timezone: overdue, today, the 7 days after today, or later. A task due
 * 23:30 team time belongs to that day, whatever the date is in UTC.
 */
export function dueBucketIn(
  dueAt: number,
  now: number,
  timeZone: string,
): "overdue" | "today" | "week" | "later" {
  if (dueAt < now) return "overdue";
  if (dueAt <= todayIn(timeZone, now).end) return "today";
  return dueAt <= homeWeekEnd(now, timeZone) ? "week" : "later";
}
