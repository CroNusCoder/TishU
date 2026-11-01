// The database holds UTC epoch milliseconds; people see Asia/Kolkata. IST has no daylight saving, so a fixed offset is exact.

export const IST_TIME_ZONE = "Asia/Kolkata";
export const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** `YYYY-MM-DD` read as a calendar date. Returns `null` for impossible dates such as 31 Feb. */
function parseIsoDay(day: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const utc = Date.UTC(year, month - 1, date);
  const check = new Date(utc);
  return check.getUTCMonth() === month - 1 && check.getUTCDate() === date ? utc : null;
}

export function isIsoDay(day: string) {
  return parseIsoDay(day) !== null;
}

/** The last millisecond of an IST calendar day, as UTC epoch ms. */
export function endOfIstDay(day: string) {
  const utc = parseIsoDay(day);
  if (utc === null) throw new Error(`Not a date: ${day}`);
  return utc + DAY_MS - IST_OFFSET_MS - 1;
}

/** The first millisecond of an IST calendar day, as UTC epoch ms. */
export function startOfIstDay(day: string) {
  return endOfIstDay(day) - DAY_MS + 1;
}

/** The IST calendar day an instant falls on, as `YYYY-MM-DD`. */
export function istDay(ms: number) {
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** The calendar day `count` days after (or before) `day`. */
export function addIstDays(day: string, count: number) {
  return istDay(startOfIstDay(day) + count * DAY_MS);
}

export type DueBucket = "overdue" | "today" | "week" | "later";

/** Where a deadline falls for Home. "This week" means the 7 IST days after today, not "until Sunday". */
export function dueBucket(dueAt: number, now: number): DueBucket {
  if (dueAt < now) return "overdue";
  const today = istDay(now);
  if (dueAt <= endOfIstDay(today)) return "today";
  return dueAt <= endOfIstDay(addIstDays(today, 7)) ? "week" : "later";
}

const dayFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: IST_TIME_ZONE,
  day: "numeric",
  month: "short",
  year: "numeric",
});

/** `31 Jan 2027` */
export function formatIstDay(ms: number) {
  return dayFormat.format(ms);
}

const dateTimeFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: IST_TIME_ZONE,
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

const partsOf = (ms: number) =>
  Object.fromEntries(dateTimeFormat.formatToParts(ms).map((p) => [p.type, p.value]));

/** `Mon 2 Nov` */
export function formatIstWeekdayDay(ms: number) {
  const parts = partsOf(ms);
  return `${parts.weekday} ${parts.day} ${parts.month}`;
}

/** `4:06 PM`, or with `short`, `4 PM` on the hour. */
export function formatIstTime(ms: number, { short = false } = {}) {
  const parts = partsOf(ms);
  const minutes = short && parts.minute === "00" ? "" : `:${parts.minute}`;
  return `${parts.hour}${minutes} ${(parts.dayPeriod ?? "").toUpperCase()}`;
}

/** `Mon 2 Nov, 4:06 PM` */
export function formatIstDateTime(ms: number) {
  return `${formatIstWeekdayDay(ms)}, ${formatIstTime(ms)}`;
}

/** A deadline in words: `Today, 9:00 PM`, `Yesterday, 6:00 PM`, `Mon 2 Nov, 11:00 AM`. */
export function formatDue(dueAt: number, now: number, options: { short?: boolean } = {}) {
  const day = istDay(dueAt);
  const today = istDay(now);
  const time = formatIstTime(dueAt, options);
  if (day === today) return `Today, ${time}`;
  if (day === addIstDays(today, -1)) return `Yesterday, ${time}`;
  if (day === addIstDays(today, 1)) return `Tomorrow, ${time}`;
  return `${formatIstWeekdayDay(dueAt)}, ${time}`;
}

/** The weekday alone is enough for the last 6 days: `Fri 6:00 PM`. Earlier than that needs the date. */
export function formatOverdue(dueAt: number, now: number, options: { short?: boolean } = {}) {
  const days = (startOfIstDay(istDay(now)) - startOfIstDay(istDay(dueAt))) / DAY_MS;
  const when =
    days < 7
      ? `${partsOf(dueAt).weekday} ${formatIstTime(dueAt, options)}`
      : formatIstWeekdayDay(dueAt);
  return `Overdue · ${when}`;
}

/** `just now`, `3 hours ago`, `2 days ago`, `1 week ago`. Past a month it gives the date. */
export function formatTimeAgo(ms: number, now: number) {
  const minutes = Math.floor((now - ms) / 60_000);
  const plural = (count: number, unit: string) => `${count} ${unit}${count === 1 ? "" : "s"} ago`;
  if (minutes < 1) return "just now";
  if (minutes < 60) return plural(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return plural(hours, "hour");
  const days = Math.floor(hours / 24);
  if (days < 7) return plural(days, "day");
  return days < 30 ? plural(Math.floor(days / 7), "week") : formatIstDay(ms);
}

export const DEFAULT_QUIET_HOURS = { start: "22:00", end: "07:00" };

/** Whether an instant falls in someone's quiet hours, read in IST. The hours can cross midnight, and by default they do. */
export function isQuietHour(
  now: number,
  quietHours: { start: string; end: string } | null | undefined,
) {
  const { start, end } = quietHours ?? DEFAULT_QUIET_HOURS;
  const minutesOf = (time: string) => {
    const [hours = 0, minutes = 0] = time.split(":").map(Number);
    return hours * 60 + minutes;
  };
  const { time } = istInputValues(now);
  const current = minutesOf(time);
  const from = minutesOf(start);
  const until = minutesOf(end);
  return from <= until ? current >= from && current < until : current >= from || current < until;
}

/** When someone's current quiet hours end. */
export function quietHoursEnd(
  now: number,
  quietHours: { start: string; end: string } | null | undefined,
) {
  const { end } = quietHours ?? DEFAULT_QUIET_HOURS;
  const today = istDay(now);
  const later = istDateTime(today, end);
  return later > now ? later : istDateTime(addIstDays(today, 1), end);
}

/** The next time a weekday and time come round in IST, strictly after `now`. Sunday is 0. */
export function nextWeeklyAt(now: number, weekday: number, time: string) {
  const today = istDay(now);
  const current = new Date(startOfIstDay(today) + IST_OFFSET_MS).getUTCDay();
  const thisWeek = istDateTime(addIstDays(today, (weekday - current + 7) % 7), time);
  return thisWeek > now ? thisWeek : thisWeek + 7 * DAY_MS;
}

/** A form's date and time, read as IST whatever the device's own time zone is. `time` is `HH:mm`. */
export function istDateTime(day: string, time: string) {
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  return startOfIstDay(day) + (hours * 60 + minutes) * 60_000;
}

/** The form values for an instant: the reverse of `istDateTime`. */
export function istInputValues(ms: number) {
  const iso = new Date(ms + IST_OFFSET_MS).toISOString();
  return { day: iso.slice(0, 10), time: iso.slice(11, 16) };
}

/** The next time this weekday comes round, never today. Sunday is 0. */
export function nextIstWeekday(day: string, weekday: number) {
  const current = new Date(startOfIstDay(day) + IST_OFFSET_MS).getUTCDay();
  return addIstDays(day, (weekday - current + 7) % 7 || 7);
}
