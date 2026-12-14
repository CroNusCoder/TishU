import {
  addDays,
  formatZonedTime,
  formatZonedWeekdayDay,
  type NotificationItem,
  queryKeys,
  unreadResponseSchema,
  zonedDay,
} from "@tishu/shared";
import { api } from "@/lib/api";

export const unreadQuery = {
  queryKey: queryKeys.unread,
  queryFn: () => api.get(unreadResponseSchema, "/api/notifications/unread"),
};

/** When it came, in the team's timezone: the time today, weekday and time yesterday, the date before that. */
export function timeLabel(item: NotificationItem, now: number, timeZone: string) {
  const day = zonedDay(item.createdAt, timeZone);
  const today = zonedDay(now, timeZone);
  const time = formatZonedTime(item.createdAt, timeZone);
  const date = formatZonedWeekdayDay(item.createdAt, timeZone);
  const when =
    day === today ? time : day === addDays(today, -1) ? `${date.split(" ")[0]} ${time}` : date;
  return item.kind === "summary" ? `${when} · daily summary` : when;
}
