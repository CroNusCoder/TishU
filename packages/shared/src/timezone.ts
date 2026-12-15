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

/** This calendar month in `timeZone`, from the first instant of the 1st to the last of the month's last day. */
export function thisMonthIn(timeZone: string, now: number): Span {
  const today = dayParts(zonedDay(now, timeZone));
  const date = new Date(today);
  const first = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  const next = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  return { start: startOfWallDay(first, timeZone), end: startOfWallDay(next, timeZone) - 1 };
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

/** The weekday of a calendar day, wherever it is. Sunday is 0. */
export function weekdayOf(day: string) {
  return new Date(dayParts(day)).getUTCDay();
}

/** The next time this weekday comes round after `day`, never `day` itself. Sunday is 0. */
export function nextWeekday(day: string, weekday: number) {
  return addDays(day, (weekday - weekdayOf(day) + 7) % 7 || 7);
}

/**
 * A form's date and time read as wall-clock time in `timeZone`, whatever the device's own zone is. `time` is `HH:mm`.
 * A time that clocks skip over (a spring-forward gap) lands just after the jump.
 */
export function zonedDateTime(day: string, time: string, timeZone: string) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!match) throw new Error(`Not a time: ${time}`);
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  const wall = dayParts(day) + minutes * 60_000;
  const start = startOfWallDay(dayParts(day), timeZone);
  // Try the offset at the start of the day, then the offset that applies once there.
  let guess = wall - offsetAt(start, timeZone);
  guess = wall - offsetAt(guess, timeZone);
  if (guess + offsetAt(guess, timeZone) === wall) return guess;
  // In a gap: no instant reads that way. Read it with the offset from before the jump, as JavaScript dates do,
  // so 02:30 on a night that skips 02:00 to 03:00 becomes 03:30.
  return wall - offsetAt(guess - 3 * 60 * 60 * 1000, timeZone);
}

/**
 * The next time a weekday and wall-clock time come round in `timeZone`, strictly after `now`. Sunday is 0. Each week is
 * worked out from the calendar, so a repeat stays at 18:00 local time when the clocks change.
 */
export function nextWeeklyIn(now: number, weekday: number, time: string, timeZone: string) {
  const today = zonedDay(now, timeZone);
  const day = addDays(today, (weekday - weekdayOf(today) + 7) % 7);
  const thisWeek = zonedDateTime(day, time, timeZone);
  return thisWeek > now ? thisWeek : zonedDateTime(addDays(day, 7), time, timeZone);
}

/** The form values for an instant in `timeZone`: the reverse of `zonedDateTime`. */
export function zonedInputValues(ms: number, timeZone: string) {
  const iso = new Date(wallClock(ms, timeZone)).toISOString();
  return { day: iso.slice(0, 10), time: iso.slice(11, 16) };
}

const displayFormats = new Map<string, Intl.DateTimeFormat>();

function displayParts(ms: number, timeZone: string) {
  let format = displayFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    });
    displayFormats.set(timeZone, format);
  }
  return Object.fromEntries(format.formatToParts(ms).map((p) => [p.type, p.value]));
}

const dayFormats = new Map<string, Intl.DateTimeFormat>();

/** `31 Jan 2027` in `timeZone`. */
export function formatZonedDay(ms: number, timeZone: string) {
  let format = dayFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      day: "numeric",
      month: "short",
      year: "numeric",
    });
    dayFormats.set(timeZone, format);
  }
  return format.format(ms);
}

/** `Mon 2 Nov` in `timeZone`. */
export function formatZonedWeekdayDay(ms: number, timeZone: string) {
  const parts = displayParts(ms, timeZone);
  return `${parts.weekday} ${parts.day} ${parts.month}`;
}

/** `4:06 PM` in `timeZone`, or with `short`, `4 PM` on the hour. */
export function formatZonedTime(ms: number, timeZone: string, { short = false } = {}) {
  const parts = displayParts(ms, timeZone);
  const minutes = short && parts.minute === "00" ? "" : `:${parts.minute}`;
  return `${parts.hour}${minutes} ${(parts.dayPeriod ?? "").toUpperCase()}`;
}

/** `Mon 2 Nov, 4:06 PM` in `timeZone`. */
export function formatZonedDateTime(ms: number, timeZone: string) {
  return `${formatZonedWeekdayDay(ms, timeZone)}, ${formatZonedTime(ms, timeZone)}`;
}

/** A deadline in words, in `timeZone`: `Today, 9:00 PM`, `Yesterday, 6:00 PM`, `Mon 2 Nov, 11:00 AM`. */
export function formatDueIn(
  dueAt: number,
  now: number,
  timeZone: string,
  options: { short?: boolean } = {},
) {
  const day = zonedDay(dueAt, timeZone);
  const today = zonedDay(now, timeZone);
  const time = formatZonedTime(dueAt, timeZone, options);
  if (day === today) return `Today, ${time}`;
  if (day === addDays(today, -1)) return `Yesterday, ${time}`;
  if (day === addDays(today, 1)) return `Tomorrow, ${time}`;
  return `${formatZonedWeekdayDay(dueAt, timeZone)}, ${time}`;
}

/** An overdue deadline, in `timeZone`. The weekday alone is enough for the last 6 days. */
export function formatOverdueIn(
  dueAt: number,
  now: number,
  timeZone: string,
  options: { short?: boolean } = {},
) {
  const days = (dayParts(zonedDay(now, timeZone)) - dayParts(zonedDay(dueAt, timeZone))) / DAY_MS;
  const when =
    days < 7
      ? `${displayParts(dueAt, timeZone).weekday} ${formatZonedTime(dueAt, timeZone, options)}`
      : formatZonedWeekdayDay(dueAt, timeZone);
  return `Overdue · ${when}`;
}

/** A short name for a zone, for a label: `IST`, `EST`, `GMT+4`. */
export function zoneLabel(timeZone: string, ms: number) {
  if (timeZone === "Asia/Kolkata") return "IST";
  const part = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" })
    .formatToParts(ms)
    .find((p) => p.type === "timeZoneName");
  return part?.value ?? timeZone;
}

export const DEFAULT_QUIET_HOURS = { start: "22:00", end: "07:00" };

type QuietHours = { start: string; end: string } | null | undefined;

const minutesOf = (time: string) => {
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  return hours * 60 + minutes;
};

/**
 * Whether an instant falls in someone's quiet hours, read on the team's clock (step 2.02). The hours can cross midnight,
 * and by default they do.
 */
export function isQuietHour(now: number, quietHours: QuietHours, timeZone: string) {
  const { start, end } = quietHours ?? DEFAULT_QUIET_HOURS;
  const current = minutesOf(zonedInputValues(now, timeZone).time);
  const from = minutesOf(start);
  const until = minutesOf(end);
  return from <= until ? current >= from && current < until : current >= from || current < until;
}

/** When someone's current quiet hours end, on the team's clock. */
export function quietHoursEnd(now: number, quietHours: QuietHours, timeZone: string) {
  const { end } = quietHours ?? DEFAULT_QUIET_HOURS;
  const { day } = zonedInputValues(now, timeZone);
  const later = zonedDateTime(day, end, timeZone);
  return later > now ? later : zonedDateTime(addDays(day, 1), end, timeZone);
}
