import {
  addDays,
  AWAY_REASON_LABELS,
  awayDays,
  MAX_AWAY_WINDOW_DAYS,
  formatZonedTime,
  listAwayResponseSchema,
  listTasksResponseSchema,
  queryKeys,
  type TaskSummary,
  zonedDay,
  zonedDaySpan,
} from "@tishu/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { AwayDays } from "@/components/AwayDays";
import { BackIcon, ChevronRightIcon } from "@/components/icons";
import { ListSkeleton } from "@/components/Skeleton";
import { api } from "@/lib/api";
import { dayTitle, monthGrid, monthOf, monthTitle, shiftMonth, tasksByDay } from "@/lib/calendar";
import { useMe, useTeamTimeZone } from "@/lib/me";
import { dueTone, type DueTone } from "@/lib/tasks";
import { cn } from "@/lib/utils";
import { ErrorNote } from "@/components/ErrorNote";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const TONE_BG: Record<DueTone, string> = {
  overdue: "bg-danger",
  today: "bg-warn",
  plain: "bg-muted-foreground",
  done: "bg-ok",
};
const monthButton =
  "flex size-11 cursor-pointer items-center justify-center rounded-md border border-border bg-card text-foreground";

function timeLine(task: TaskSummary, tone: DueTone, timeZone: string) {
  if (tone === "done") return "Done";
  const time = formatZonedTime(task.dueAt ?? 0, timeZone);
  return tone === "overdue" ? `${time} · overdue` : time;
}

export function Calendar() {
  // When the screen opened, so the outlined day doesn't move while it's open.
  const [openedAt] = useState(() => Date.now());
  const timeZone = useTeamTimeZone();
  const myId = useMe()?.member.id ?? "";
  const today = zonedDay(openedAt, timeZone);
  const [month, setMonth] = useState(monthOf(today));
  const [picked, setPicked] = useState(today);

  const cells = monthGrid(month);
  const firstDay = cells[0]?.day ?? today;
  const lastDay = cells.at(-1)?.day ?? today;
  const from = zonedDaySpan(firstDay, timeZone).start;
  const until = zonedDaySpan(lastDay, timeZone).end + 1;
  const list = useQuery({
    queryKey: queryKeys.calendar(month),
    queryFn: () =>
      api.get(
        listTasksResponseSchema,
        `/api/tasks?scope=everyone&dueFrom=${from}&dueBefore=${until}`,
      ),
  });
  // Away days from the grid's first day, as far as one request may ask: the grid's weeks and a month or so after.
  const awayFrom = firstDay;
  const awayTo = addDays(firstDay, MAX_AWAY_WINDOW_DAYS - 1);
  const awayList = useQuery({
    queryKey: queryKeys.away(awayFrom, awayTo),
    queryFn: () =>
      api.get(listAwayResponseSchema, `/api/availability?from=${awayFrom}&to=${awayTo}`),
  });
  const away = awayList.data?.away ?? [];
  // Whose away days the grid shades: you by default, or anyone away in these weeks.
  const [whose, setWhose] = useState("");
  const shownPerson = whose || myId;
  const awayPeople = [
    ...new Map(
      away.filter((row) => row.memberId !== myId).map((row) => [row.memberId, row.memberName]),
    ),
  ];
  const personAway = away.filter((row) => row.memberId === shownPerson);
  const shaded = awayDays(personAway, firstDay, lastDay);
  const pickedAway = personAway.find((row) => row.fromDay <= picked && picked <= row.toDay);

  const now = list.dataUpdatedAt || openedAt;
  const days = tasksByDay(list.data?.tasks ?? [], timeZone);
  const shown = days.get(picked) ?? [];

  const go = (by: number) => {
    const next = shiftMonth(month, by);
    setMonth(next);
    // Today if it's in that month, otherwise the 1st.
    setPicked(monthOf(today) === next ? today : `${next}-01`);
  };

  return (
    <div className="mx-auto flex h-full w-full max-w-2xl flex-col bg-card md:border-x md:border-border">
      <header className="flex flex-col gap-1.5 px-4 pt-3 pb-2">
        <Link
          to="/tasks"
          className="-ml-1 flex min-h-11 items-center gap-1 self-start px-2 text-md font-semibold no-underline"
        >
          <BackIcon size={20} />
          Tasks
        </Link>
        <div className="flex items-center justify-between px-1">
          <h1 className="text-stat font-bold tracking-[-0.02em]">{monthTitle(month)}</h1>
          <div className="flex gap-1">
            <button
              type="button"
              aria-label="Previous month"
              onClick={() => go(-1)}
              className={monthButton}
            >
              <BackIcon size={18} />
            </button>
            <button
              type="button"
              aria-label="Next month"
              onClick={() => go(1)}
              className={monthButton}
            >
              <ChevronRightIcon size={18} />
            </button>
          </div>
        </div>
        {awayPeople.length > 0 && (
          <label className="flex items-center gap-2 px-1 text-sm text-muted-foreground">
            Away days for
            <select
              value={shownPerson}
              onChange={(e) => setWhose(e.target.value)}
              className="h-11 rounded-md border border-border bg-card px-3 text-sm text-foreground"
            >
              <option value={myId}>Me</option>
              {awayPeople.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
      </header>

      <div className="px-3">
        <div
          aria-hidden="true"
          className="grid grid-cols-7 py-1.5 text-center text-xs font-semibold text-muted-foreground"
        >
          {WEEKDAYS.map((weekday) => (
            <span key={weekday}>{weekday}</span>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-0.5">
          {cells.map((cell) => {
            const tasks = days.get(cell.day) ?? [];
            const selected = cell.day === picked;
            const isToday = cell.day === today;
            const isAway = shaded.has(cell.day);
            return (
              <button
                key={cell.day}
                type="button"
                aria-pressed={selected}
                aria-current={isToday ? "date" : undefined}
                aria-label={`${cell.label}${tasks.length > 0 ? `, ${tasks.length} due` : ""}${isAway ? ", away" : ""}`}
                data-away={isAway || undefined}
                onClick={() => setPicked(cell.day)}
                className={cn(
                  "flex h-[50px] cursor-pointer flex-col items-center justify-start gap-1 rounded-md border-[1.5px] py-1 text-base",
                  isToday ? "border-danger" : "border-transparent",
                  isAway && !selected && "bg-muted",
                  selected && "bg-accent",
                  selected
                    ? "font-bold text-link"
                    : cell.inMonth
                      ? cn("text-foreground", isToday ? "font-bold" : "font-medium")
                      : "font-normal text-muted-foreground",
                )}
              >
                <span>{cell.date}</span>
                <span className="flex gap-[3px]">
                  {tasks.slice(0, 3).map((task) => (
                    <span
                      key={task.id}
                      data-testid="calendar-dot"
                      className={cn("size-1.5 rounded-full", TONE_BG[dueTone(task, now)])}
                    />
                  ))}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* It scrolls on its own, so keyboard users need to be able to reach it (axe: scrollable-region-focusable). */}
      <section
        tabIndex={0}
        aria-label="The day you picked, and away days"
        className="mt-3 flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto border-t border-border bg-background px-4 pt-3.5 pb-5"
      >
        <h2 className="text-md font-semibold">
          {picked === today ? "Today · " : ""}
          {dayTitle(picked)}
        </h2>
        {pickedAway && (
          <p data-testid="calendar-away" className="text-sm text-muted-foreground">
            {shownPerson === myId ? "You're" : `${pickedAway.memberName} is`} away (
            {AWAY_REASON_LABELS[pickedAway.reason].toLowerCase()}).
          </p>
        )}
        {list.isPending && <ListSkeleton rows={2} />}
        {list.isError && (
          <ErrorNote error={list.error} fallback="Couldn't load this month. Reload to try again." />
        )}
        {shown.map((task) => {
          const tone = dueTone(task, now);
          return (
            <Link
              key={task.id}
              to="/tasks/$id"
              params={{ id: task.id }}
              data-testid="calendar-task"
              className="flex items-center gap-2.5 rounded-md border border-border bg-card px-3 py-2.5 text-foreground no-underline hover:text-foreground"
            >
              <span className={cn("w-1 flex-none self-stretch rounded-[2px]", TONE_BG[tone])} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span
                  className={cn(
                    "text-base font-semibold",
                    tone === "done" && "text-muted-foreground line-through",
                  )}
                >
                  {task.title}
                </span>
                <span className="text-xs text-muted-foreground">
                  {task.assigneeName ?? "Nobody yet"} · {timeLine(task, tone, timeZone)}
                </span>
              </span>
            </Link>
          );
        })}
        {list.data && shown.length === 0 && (
          <div className="text-base text-muted-foreground">Nothing due this day.</div>
        )}
      </section>
      <AwayDays today={today} away={away} />
    </div>
  );
}
