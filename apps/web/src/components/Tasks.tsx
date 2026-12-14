import {
  dueBucketIn,
  listTasksResponseSchema,
  queryKeys,
  TASK_STATUSES,
  type TaskStatus,
  type TaskSummary,
} from "@tishu/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { CalendarIcon, ClockIcon, SearchIcon } from "@/components/icons";
import { ListSkeleton } from "@/components/Skeleton";
import {
  aboveStretch,
  Avatar,
  NewTaskButton,
  NewTaskFab,
  PromptChip,
  stretchedLink,
} from "@/components/TaskBits";
import { api } from "@/lib/api";
import { useMe, useTeamTimeZone } from "@/lib/me";
import {
  canWork,
  DUE_CHIP,
  dueText,
  dueTone,
  filterOptions,
  filterTasks,
  NOBODY,
  STATUS_LABELS,
  useSetTaskStatus,
} from "@/lib/tasks";
import { cn } from "@/lib/utils";

type Scope = "everyone" | "mine";

const NEXT_STATUS: Record<TaskStatus, { label: string; status: TaskStatus }> = {
  todo: { label: "Start", status: "doing" },
  doing: { label: "Mark done", status: "done" },
  done: { label: "Reopen", status: "todo" },
};

const scopeSelect =
  "min-h-11 cursor-pointer rounded-md border border-border bg-card px-3 text-sm font-semibold text-foreground md:rounded-lg md:text-base";

function PhoneCard({
  task,
  now,
  timeZone,
  onAction,
  showAction,
}: {
  task: TaskSummary;
  now: number;
  timeZone: string;
  onAction: () => void;
  showAction: boolean;
}) {
  const next = NEXT_STATUS[task.status];
  const done = task.status === "done";
  return (
    <div
      data-testid="task-card"
      data-card
      className="relative flex flex-col gap-2.5 rounded-lg border border-border bg-card p-3.5"
    >
      <Link
        to="/tasks/$id"
        params={{ id: task.id }}
        data-stretched
        className={cn(
          stretchedLink,
          "text-md leading-[1.35] font-semibold no-underline",
          done
            ? "text-muted-foreground line-through hover:text-muted-foreground"
            : "text-foreground hover:text-foreground",
        )}
      >
        {task.title}
      </Link>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted-foreground">
        {task.assigneeName && (
          <span className="inline-flex items-center gap-1.5">
            <Avatar name={task.assigneeName} />
            {task.assigneeName}
          </span>
        )}
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-xs px-1.5 py-0.5 font-semibold",
            DUE_CHIP[dueTone(task, now, timeZone)],
          )}
        >
          <ClockIcon size={14} />
          {dueText(task, now, { timeZone })}
        </span>
      </div>
      {(task.promptTitle || showAction) && (
        <div className="flex items-center justify-between gap-2.5">
          {task.promptTitle ? <PromptChip title={task.promptTitle} id={task.promptId} /> : <span />}
          {showAction && (
            <button
              type="button"
              onClick={onAction}
              className={cn(
                aboveStretch,
                "min-h-11 flex-none cursor-pointer rounded-lg border border-border bg-card px-3 text-sm font-semibold text-foreground",
              )}
            >
              {next.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function BoardCard({ task, now, timeZone }: { task: TaskSummary; now: number; timeZone: string }) {
  const done = task.status === "done";
  return (
    <article
      data-card
      className="relative flex flex-col gap-2.5 rounded-md border border-border bg-card p-3"
    >
      <Link
        to="/tasks/$id"
        params={{ id: task.id }}
        data-stretched
        className={cn(
          stretchedLink,
          "text-base leading-[1.4] font-semibold no-underline",
          done
            ? "text-muted-foreground hover:text-muted-foreground"
            : "text-foreground hover:text-foreground",
        )}
      >
        {task.title}
      </Link>
      {task.promptTitle && <PromptChip title={task.promptTitle} id={task.promptId} />}
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground">
          {task.assigneeName && (
            <>
              <Avatar name={task.assigneeName} size={22} />
              {task.assigneeName}
            </>
          )}
        </span>
        <span
          className={cn(
            "flex-none rounded-xs px-1.5 py-0.5 font-semibold",
            DUE_CHIP[dueTone(task, now, timeZone)],
          )}
        >
          {dueText(task, now, { short: true, plainDone: true, timeZone })}
        </span>
      </div>
    </article>
  );
}

function summaryLine(tasks: TaskSummary[], now: number, timeZone: string) {
  const open = tasks.filter((t) => t.status !== "done");
  const buckets = open.map((t) =>
    t.dueAt === null ? "later" : dueBucketIn(t.dueAt, now, timeZone),
  );
  const overdue = buckets.filter((b) => b === "overdue").length;
  const today = buckets.filter((b) => b === "today").length;
  return `${open.length} open · ${overdue} overdue · ${today} due today`;
}

export function Tasks() {
  const me = useMe();
  const [scope, setScope] = useState<Scope>("everyone");
  const [tab, setTab] = useState<TaskStatus>("todo");
  const [filter, setFilter] = useState("");
  const [projectId, setProjectId] = useState("");
  const [personId, setPersonId] = useState("");
  const timeZone = useTeamTimeZone();
  const list = useQuery({
    queryKey: queryKeys.tasks(scope),
    queryFn: () => api.get(listTasksResponseSchema, `/api/tasks?scope=${scope}`),
  });
  const setStatus = useSetTaskStatus();
  const now = list.dataUpdatedAt;

  const all = list.data?.tasks ?? [];
  const options = filterOptions(all);
  // A filter for a project or person no longer in the list would hide everything, so it's dropped.
  const project = options.projects.some((p) => p.id === projectId) ? projectId : "";
  const person =
    personId === NOBODY || options.people.some((p) => p.id === personId) ? personId : "";
  const words = filter.trim();
  const filtered = Boolean(words || project || person);
  const tasks = filterTasks(all, { words, projectId: project, personId: person });
  const inStatus = (status: TaskStatus) => tasks.filter((t) => t.status === status);

  const scopePicker = (
    <select
      aria-label="Whose tasks"
      value={scope}
      onChange={(e) => setScope(e.target.value === "mine" ? "mine" : "everyone")}
      className={scopeSelect}
    >
      <option value="everyone">Everyone</option>
      <option value="mine">Just me</option>
    </select>
  );

  const filters = (
    <>
      <select
        aria-label="Project"
        value={project}
        onChange={(e) => setProjectId(e.target.value)}
        className={cn(scopeSelect, "min-w-0")}
      >
        <option value="">All projects</option>
        {options.projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <select
        aria-label="Person"
        value={person}
        onChange={(e) => setPersonId(e.target.value)}
        className={cn(scopeSelect, "min-w-0")}
      >
        <option value="">Anyone</option>
        {options.people.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
        <option value={NOBODY}>Nobody yet</option>
      </select>
    </>
  );

  const calendarLink = (
    <Link
      to="/tasks/calendar"
      aria-label="Calendar view"
      className="flex size-11 flex-none items-center justify-center rounded-sm border border-border bg-card text-foreground hover:text-foreground md:rounded-lg"
    >
      <CalendarIcon size={18} />
    </Link>
  );

  return (
    <>
      {/* Phone */}
      <div className="flex flex-col md:hidden">
        <header className="flex flex-col gap-3.5 px-5 pt-6 pb-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex flex-col gap-0.5">
              {me && (
                <div className="text-sm font-semibold text-muted-foreground">
                  {me.team.name} team
                </div>
              )}
              <h1 className="text-title font-bold tracking-[-0.02em]">Tasks</h1>
            </div>
            <div className="flex gap-2">
              {calendarLink}
              {scopePicker}
            </div>
          </div>
          <div
            role="tablist"
            aria-label="Task status"
            className="grid grid-cols-3 gap-1 rounded-md border border-border bg-card p-1"
          >
            {TASK_STATUSES.map((status) => (
              <button
                key={status}
                type="button"
                role="tab"
                aria-selected={tab === status}
                onClick={() => setTab(status)}
                className={cn(
                  "min-h-11 cursor-pointer rounded-sm text-sm font-semibold",
                  tab === status ? "bg-accent text-foreground" : "text-muted-foreground",
                )}
              >
                {STATUS_LABELS[status]}
                {list.data ? ` · ${inStatus(status).length}` : ""}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2">{filters}</div>
        </header>
        <div className="flex flex-col gap-2.5 px-5 pt-1 pb-[120px]">
          {list.isError && (
            <p role="alert" className="text-sm text-danger">
              Couldn&apos;t load tasks. Reload to try again.
            </p>
          )}
          {setStatus.isError && (
            <p role="alert" className="text-sm text-danger">
              Couldn&apos;t save that. Try again.
            </p>
          )}
          {list.isPending && <ListSkeleton />}
          {list.data && inStatus(tab).length === 0 && (
            <p className="text-base text-muted-foreground">
              {filtered
                ? "No tasks match that."
                : tab === "done"
                  ? "Nothing finished yet."
                  : tab === "doing"
                    ? "Nothing in progress. Start something from To do."
                    : "Nothing to do. Add a task when something comes up."}
            </p>
          )}
          {inStatus(tab).map((task) => (
            <PhoneCard
              key={task.id}
              task={task}
              now={now}
              timeZone={timeZone}
              showAction={canWork(me, task)}
              onAction={() => setStatus.mutate({ id: task.id, status: NEXT_STATUS[tab].status })}
            />
          ))}
        </div>
        <NewTaskFab />
      </div>

      {/* Laptop */}
      <div className="hidden flex-col gap-[22px] px-8 pt-7 pb-10 md:flex">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-col gap-0.5">
            <h1 className="text-title font-bold tracking-[-0.02em]">Tasks</h1>
            {list.data && (
              <div className="text-base text-muted-foreground">
                {summaryLine(tasks, now, timeZone)}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <label className="focus-box flex min-h-11 items-center gap-2 rounded-lg border border-border bg-card px-3 text-muted-foreground">
              <SearchIcon size={16} />
              <span className="sr-only">Search tasks</span>
              <input
                type="search"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Search tasks"
                className="w-[180px] bg-transparent text-base text-foreground outline-none"
              />
            </label>
            {filters}
            {calendarLink}
            {scopePicker}
            <NewTaskButton />
          </div>
        </div>
        {list.isError && (
          <p role="alert" className="text-sm text-danger">
            Couldn&apos;t load tasks. Reload to try again.
          </p>
        )}
        <div className="grid grid-cols-[repeat(auto-fit,minmax(260px,1fr))] items-start gap-4">
          {TASK_STATUSES.map((status) => (
            <section
              key={status}
              aria-label={STATUS_LABELS[status]}
              className="flex flex-col gap-2.5 rounded-lg bg-muted p-3"
            >
              <h2 className="flex items-center gap-2 px-1.5 py-1 text-base font-bold">
                {STATUS_LABELS[status]}
                <span className="rounded-lg bg-card px-2 py-px text-xs font-semibold text-muted-foreground">
                  {inStatus(status).length}
                </span>
              </h2>
              {list.isPending && <ListSkeleton rows={2} />}
              {list.data && inStatus(status).length === 0 && (
                <p className="px-1.5 pb-1 text-sm text-secondary-foreground">
                  {filtered ? "No tasks match that." : "Nothing here yet."}
                </p>
              )}
              {inStatus(status).map((task) => (
                <BoardCard key={task.id} task={task} now={now} timeZone={timeZone} />
              ))}
            </section>
          ))}
        </div>
      </div>
    </>
  );
}
