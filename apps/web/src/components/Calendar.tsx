import {
  endOfIstDay,
  formatIstTime,
  istDay,
  listTasksResponseSchema,
  queryKeys,
  startOfIstDay,
  type TaskSummary,
} from "@tishu/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { BackIcon, ChevronRightIcon } from "@/components/icons";
import { ListSkeleton } from "@/components/Skeleton";
import { api } from "@/lib/api";
import { dayTitle, monthGrid, monthOf, monthTitle, shiftMonth, tasksByDay } from "@/lib/calendar";
import { dueTone, type DueTone } from "@/lib/tasks";
import { cn } from "@/lib/utils";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const TONE_BG: Record<DueTone, string> = {
  overdue: "bg-danger",
  today: "bg-warn",
  plain: "bg-muted-foreground",
  done: "bg-ok",
};
const monthButton =
  "flex size-11 cursor-pointer items-center justify-center rounded-md border border-border bg-card text-foreground";

function timeLine(task: TaskSummary, tone: DueTone) {
  if (tone === "done") return "Done";
  const time = formatIstTime(task.dueAt ?? 0);
  return tone === "overdue" ? `${time} · overdue` : time;
}

export function Calendar() {
  // When the screen opened, so the outlined day doesn't move while it's open.
  const [openedAt] = useState(() => Date.now());
  const today = istDay(openedAt);
  const [month, setMonth] = useState(monthOf(today));
  const [picked, setPicked] = useState(today);

  const cells = monthGrid(month);
  const from = startOfIstDay(cells[0]?.day ?? today);
  const until = endOfIstDay(cells.at(-1)?.day ?? today) + 1;
  const list = useQuery({
    queryKey: queryKeys.calendar(month),
    queryFn: () =>
      api.get(
        listTasksResponseSchema,
        `/api/tasks?scope=everyone&dueFrom=${from}&dueBefore=${until}`,
      ),
  });
  const now = list.dataUpdatedAt || openedAt;
  const days = tasksByDay(list.data?.tasks ?? []);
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
            return (
              <button
                key={cell.day}
                type="button"
                aria-pressed={selected}
                aria-current={isToday ? "date" : undefined}
                aria-label={`${cell.label}${tasks.length > 0 ? `, ${tasks.length} due` : ""}`}
                onClick={() => setPicked(cell.day)}
                className={cn(
                  "flex h-[50px] cursor-pointer flex-col items-center justify-start gap-1 rounded-md border-[1.5px] py-1 text-base",
                  isToday ? "border-danger" : "border-transparent",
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

      <section className="mt-3 flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto border-t border-border bg-background px-4 pt-3.5 pb-5">
        <h2 className="text-md font-semibold">
          {picked === today ? "Today · " : ""}
          {dayTitle(picked)}
        </h2>
        {list.isPending && <ListSkeleton rows={2} />}
        {list.isError && (
          <p role="alert" className="text-sm text-danger">
            Couldn&apos;t load this month. Reload to try again.
          </p>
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
                  {task.assigneeName ?? "Nobody yet"} · {timeLine(task, tone)}
                </span>
              </span>
            </Link>
          );
        })}
        {list.data && shown.length === 0 && (
          <div className="text-base text-muted-foreground">Nothing due this day.</div>
        )}
      </section>
    </div>
  );
}
