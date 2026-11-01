import { istDay, type TaskSummary } from "@tishu/shared";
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
// to count days, so the device's own time zone can't shift anything. Deadlines become IST days through `istDay`.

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

/** Tasks by the IST day they're due. A task due 23:30 IST is on that day, though it's 18:00 UTC. */
export function tasksByDay(tasks: TaskSummary[]) {
  const days = new Map<string, TaskSummary[]>();
  for (const task of tasks) {
    if (task.dueAt === null) continue;
    const day = istDay(task.dueAt);
    days.set(day, [...(days.get(day) ?? []), task]);
  }
  for (const list of days.values()) list.sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0));
  return days;
}
