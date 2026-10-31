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

/** `Mon 2 Nov, 4:06 PM` */
export function formatIstDateTime(ms: number) {
  const parts = Object.fromEntries(dateTimeFormat.formatToParts(ms).map((p) => [p.type, p.value]));
  const dayPeriod = (parts.dayPeriod ?? "").toUpperCase();
  return `${parts.weekday} ${parts.day} ${parts.month}, ${parts.hour}:${parts.minute} ${dayPeriod}`;
}
