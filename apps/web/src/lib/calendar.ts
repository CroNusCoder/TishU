import {
  AWAY_REASON_LABELS,
  type AwayReason,
  DEFAULT_TIME_ZONE,
  type TaskSummary,
  zonedDay,
} from "@tishu/shared";
import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  parseISO,
  startOfMonth,
  startOfWeek,
} from "date-fns";

// A calendar is dates, not moments, so these work on `YYYY-MM-DD` strings. date-fns only ever sees a date at local midnight, and only
// to count days, so the device's own time zone can't shift anything. Deadlines become the team's days through `zonedDay`.

export type MonthCell = { day: string; date: number; inMonth: boolean; label: string };

/** The weeks covering a month, Monday first. `month` is `YYYY-MM`. */
export function monthGrid(month: string): MonthCell[] {
  const first = parseISO(`${month}-01`);
  const days = eachDayOfInterval({
    start: startOfWeek(startOfMonth(first), { weekStartsOn: 1 }),
    end: endOfWeek(endOfMonth(first), { weekStartsOn: 1 }),
  });
  return days.map((date) => ({
    day: format(date, "yyyy-MM-dd"),
    date: date.getDate(),
    inMonth: format(date, "yyyy-MM") === month,
    label: format(date, "EEE d MMM"),
  }));
}

export const monthOf = (day: string) => day.slice(0, 7);

export const shiftMonth = (month: string, by: number) =>
  format(addMonths(parseISO(`${month}-01`), by), "yyyy-MM");

export const monthTitle = (month: string) => format(parseISO(`${month}-01`), "MMMM yyyy");

/** `Sun, 1 Nov` */
export const dayTitle = (day: string) => format(parseISO(day), "EEE, d MMM");

/**
 * Tasks by the day they're due in the team's timezone. A task due 23:30 in Kolkata is on that day, though it's 18:00
 * UTC; the same moment is still the afternoon before in New York.
 */
export function tasksByDay(tasks: TaskSummary[], timeZone = DEFAULT_TIME_ZONE) {
  const days = new Map<string, TaskSummary[]>();
  for (const task of tasks) {
    if (task.dueAt === null) continue;
    const day = zonedDay(task.dueAt, timeZone);
    days.set(day, [...(days.get(day) ?? []), task]);
  }
  for (const list of days.values()) list.sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0));
  return days;
}

/** `10 Dec`, or `10–12 Dec`, or `30 Dec – 2 Jan`, with the reason's label in front: `Exams · 10–12 Dec`. */
export function awayLine({
  fromDay,
  toDay,
  reason,
}: {
  fromDay: string;
  toDay: string;
  reason: AwayReason;
}) {
  const from = parseISO(fromDay);
  const to = parseISO(toDay);
  const days =
    fromDay === toDay
      ? format(from, "d MMM")
      : format(from, "MMM") === format(to, "MMM") && format(from, "yyyy") === format(to, "yyyy")
        ? `${format(from, "d")}–${format(to, "d MMM")}`
        : `${format(from, "d MMM")} – ${format(to, "d MMM")}`;
  return `${AWAY_REASON_LABELS[reason]} · ${days}`;
}

/** `Away until Fri 12 Dec`: the last away day, so they're back the day after. */
export const awayUntilLine = (day: string) => `Away until ${format(parseISO(day), "EEE d MMM")}`;
