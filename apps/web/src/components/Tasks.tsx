import {
  dueBucketIn,
  listTasksResponseSchema,
  queryKeys,
  type SavedView,
  type TaskSummary,
  type ViewDue,
  type ViewStatus,
} from "@tishu/shared";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { SavedViews } from "@/components/SavedViews";
import { skillsQuery } from "@/components/Skills";
import { CalendarIcon, ClockIcon, NotesIcon, SearchIcon } from "@/components/icons";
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
import { actorOf, canCreateAnyTask, useCan, useMe, useTeamTimeZone } from "@/lib/me";
import { useAiAvailable } from "@/lib/ai";
import {
  BOARD_COLUMNS,
  type BoardColumn,
  type CardAction,
  cardAction,
  DUE_CHIP,
  dueText,
  dueTone,
  type DueFilter,
  filterOptions,
  filterTasks,
  inColumn,
  NOBODY,
  STATUS_LABELS,
  useSetTaskStatus,
} from "@/lib/tasks";
import { cn } from "@/lib/utils";
import { searchOfView, type TasksSearch } from "@/lib/views";
import { ErrorNote } from "@/components/ErrorNote";

type Scope = "everyone" | "mine";

/** A small chip for the statuses that share a column with another, so the card says which it is. */
function StatusChip({ task }: { task: TaskSummary }) {
  if (task.status !== "changes_requested") return null;
  return (
    <span className="rounded-xs bg-warn-soft px-1.5 py-0.5 text-xs font-semibold text-warn">
      {STATUS_LABELS[task.status]}
    </span>
  );
}

const scopeSelect =
  "min-h-11 cursor-pointer rounded-md border border-border bg-card px-3 text-sm font-semibold text-foreground md:rounded-lg md:text-base";

function PhoneCard({
  task,
  now,
  timeZone,
  action,
  onAction,
}: {
  task: TaskSummary;
  now: number;
  timeZone: string;
  action: CardAction | null;
  onAction: (action: CardAction) => void;
}) {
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
        <StatusChip task={task} />
      </div>
      {(task.promptTitle || action) && (
        <div className="flex items-center justify-between gap-2.5">
          {task.promptTitle ? <PromptChip title={task.promptTitle} id={task.promptId} /> : <span />}
          {action && (
            <button
              type="button"
              onClick={() => onAction(action)}
              className={cn(
                aboveStretch,
                "min-h-11 flex-none cursor-pointer rounded-lg border border-border bg-card px-3 text-sm font-semibold text-foreground",
              )}
            >
              {action.label}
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
      {task.status === "changes_requested" && (
        <div>
          <StatusChip task={task} />
        </div>
      )}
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

const DUE_LABELS: Record<ViewDue, string> = {
  overdue: "Overdue",
  today: "Due today",
  week: "Due this week",
  later: "Due later",
  none: "No due date",
};

/** One row of the list layout (step 3.10): everything a board card shows, on one line. */
function ListRow({ task, now, timeZone }: { task: TaskSummary; now: number; timeZone: string }) {
  const done = task.status === "done";
  return (
    <li
      data-card
      className="relative grid grid-cols-[minmax(0,1fr)_minmax(0,160px)_minmax(0,160px)_120px_120px] items-center gap-4 border-b border-border px-4 py-2.5 last:border-b-0"
    >
      <span className="flex min-w-0 flex-col gap-0.5">
        <Link
          to="/tasks/$id"
          params={{ id: task.id }}
          data-stretched
          className={cn(
            stretchedLink,
            "truncate text-base font-semibold no-underline",
            done
              ? "text-muted-foreground hover:text-muted-foreground"
              : "text-foreground hover:text-foreground",
          )}
        >
          {task.title}
        </Link>
        <span className="text-xs text-muted-foreground">{task.key}</span>
      </span>
      <span className="truncate text-sm text-secondary-foreground">{task.projectName}</span>
      <span className="inline-flex min-w-0 items-center gap-1.5 text-sm text-secondary-foreground">
        {task.assigneeName ? (
          <>
            <Avatar name={task.assigneeName} size={22} />
            <span className="truncate">{task.assigneeName}</span>
          </>
        ) : (
          <span className="text-muted-foreground">Nobody yet</span>
        )}
      </span>
      <span className="text-sm text-secondary-foreground">{STATUS_LABELS[task.status]}</span>
      <span
        className={cn(
          "justify-self-start rounded-xs px-1.5 py-0.5 text-xs font-semibold",
          DUE_CHIP[dueTone(task, now, timeZone)],
        )}
      >
        {dueText(task, now, { short: true, plainDone: true, timeZone })}
      </span>
    </li>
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

export function Tasks({ search }: { search: TasksSearch }) {
  const me = useMe();
  const [scope, setScope] = useState<Scope>("everyone");
  const navigate = useNavigate();
  const actor = actorOf(me);
  const [filter, setFilter] = useState("");
  const timeZone = useTeamTimeZone();
  const seesSkills = useCan("tag_skills");
  const skill = seesSkills ? search.skill : undefined;
  const list = useQuery({
    queryKey: skill ? queryKeys.tasksWithSkill(scope, skill) : queryKeys.tasks(scope),
    queryFn: () =>
      api.get(
        listTasksResponseSchema,
        `/api/tasks?scope=${scope}${skill ? `&skillId=${encodeURIComponent(skill)}` : ""}`,
      ),
  });
  // Step 5.09: the list holds open tasks and the last 14 days of done ones; older done tasks load a page at a time.
  const [showOlder, setShowOlder] = useState(false);
  const olderStart = list.data?.olderDoneBefore ?? null;
  const older = useInfiniteQuery({
    queryKey: [
      ...(skill ? queryKeys.tasksWithSkill(scope, skill) : queryKeys.tasks(scope)),
      "older",
      olderStart,
    ],
    enabled: showOlder && olderStart !== null,
    initialPageParam: { before: olderStart ?? 0, id: null as string | null },
    queryFn: ({ pageParam }) =>
      api.get(
        listTasksResponseSchema,
        `/api/tasks?scope=${scope}&doneBefore=${pageParam.before}` +
          (pageParam.id ? `&doneBeforeId=${encodeURIComponent(pageParam.id)}` : "") +
          (skill ? `&skillId=${encodeURIComponent(skill)}` : ""),
      ),
    getNextPageParam: (last) =>
      last.olderDoneBefore === null
        ? undefined
        : { before: last.olderDoneBefore, id: last.olderDoneBeforeId },
  });
  const olderDone = (
    <OlderDone
      hasOlder={olderStart !== null && (!showOlder || older.hasNextPage)}
      loading={older.isFetching}
      failed={older.isError}
      onMore={() => (showOlder ? void older.fetchNextPage() : setShowOlder(true))}
    />
  );
  const skills = useQuery({ ...skillsQuery, enabled: seesSkills });
  const setStatus = useSetTaskStatus();
  const now = list.dataUpdatedAt;

  // Changing a filter replaces the address rather than adding to the history, so Back leaves the page.
  const setSearch = (changes: Partial<TasksSearch>) =>
    void navigate({
      to: "/tasks",
      search: (prev: TasksSearch) => ({ ...prev, ...changes }),
      replace: true,
    });
  const applyView = (view: SavedView) =>
    void navigate({ to: "/tasks", search: searchOfView(view), replace: true });
  const clearView = () => void navigate({ to: "/tasks", search: {}, replace: true });

  const all = [
    ...(list.data?.tasks ?? []),
    ...(older.data?.pages.flatMap((page) => page.tasks) ?? []),
  ];
  const options = filterOptions(all);
  // A filter for a project or person no longer in the list would hide everything, so it's dropped. A saved view's
  // project or person may have gone quiet, though, so a view's own filters stay.
  const keep = (id: string | undefined, known: boolean) =>
    id !== undefined && (known || search.view !== undefined) ? id : "";
  const project = keep(
    search.project,
    options.projects.some((p) => p.id === search.project),
  );
  const person = keep(
    search.person,
    search.person === NOBODY || options.people.some((p) => p.id === search.person),
  );
  const status: ViewStatus | undefined = search.status;
  const due: DueFilter | undefined = search.due;
  const layout = search.layout ?? "board";
  const words = filter.trim();
  const filtered = Boolean(words || project || person || skill || due || status);
  const tasks = filterTasks(all, {
    words,
    projectId: project,
    personId: person,
    due: due ? { range: due, now, timeZone } : undefined,
  });
  const inStatus = (column: BoardColumn) => tasks.filter((t) => inColumn(column, t.status));
  const columns = status ? BOARD_COLUMNS.filter((c) => c.key === status) : BOARD_COLUMNS;
  const listed = status ? inStatus(status) : tasks;
  const tab: BoardColumn = status ?? "todo";
  const act = (task: TaskSummary, action: CardAction) => {
    if (action.kind === "status") setStatus.mutate({ id: task.id, status: action.status });
    // Handing in and reviewing need a note, so they happen on the task.
    else void navigate({ to: "/tasks/$id", params: { id: task.id }, hash: "review" });
  };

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
        onChange={(e) => setSearch({ project: e.target.value || undefined })}
        className={cn(scopeSelect, "min-w-0")}
      >
        <option value="">All projects</option>
        {options.projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
        {project && !options.projects.some((p) => p.id === project) && (
          <option value={project}>A project with no tasks here</option>
        )}
      </select>
      <select
        aria-label="Person"
        value={person}
        onChange={(e) => setSearch({ person: e.target.value || undefined })}
        className={cn(scopeSelect, "min-w-0")}
      >
        <option value="">Anyone</option>
        {options.people.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
        {person && person !== NOBODY && !options.people.some((p) => p.id === person) && (
          <option value={person}>Someone with no tasks here</option>
        )}
        <option value={NOBODY}>Nobody yet</option>
      </select>
      {seesSkills && (
        <select
          aria-label="Skill"
          value={skill ?? ""}
          onChange={(e) => setSearch({ skill: e.target.value || undefined })}
          className={cn(scopeSelect, "min-w-0")}
        >
          <option value="">Any skill</option>
          {(skills.data?.skills ?? []).map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
          {skill && skills.data && !skills.data.skills.some((s) => s.id === skill) && (
            <option value={skill}>A skill no longer listed</option>
          )}
        </select>
      )}
      <select
        aria-label="Due"
        value={due ?? ""}
        onChange={(e) => {
          const value = e.target.value;
          setSearch({ due: value in DUE_LABELS ? (value as ViewDue) : undefined });
        }}
        className={cn(scopeSelect, "min-w-0")}
      >
        <option value="">Any due date</option>
        {(Object.keys(DUE_LABELS) as ViewDue[]).map((key) => (
          <option key={key} value={key}>
            {DUE_LABELS[key]}
          </option>
        ))}
      </select>
    </>
  );

  const statusPicker = (
    <select
      aria-label="Status"
      value={status ?? ""}
      onChange={(e) => {
        const column = BOARD_COLUMNS.find((c) => c.key === e.target.value);
        setSearch({ status: column?.key });
      }}
      className={cn(scopeSelect, "min-w-0")}
    >
      <option value="">Any status</option>
      {BOARD_COLUMNS.map((column) => (
        <option key={column.key} value={column.key}>
          {column.label}
        </option>
      ))}
    </select>
  );

  const layoutToggle = (
    <div
      role="group"
      aria-label="Layout"
      className="flex rounded-lg border border-border bg-card p-0.5"
    >
      {(["board", "list"] as const).map((value) => (
        <button
          key={value}
          type="button"
          aria-pressed={layout === value}
          onClick={() => setSearch({ layout: value === "board" ? undefined : value })}
          className={cn(
            "min-h-11 cursor-pointer rounded-md px-3 text-sm font-semibold",
            layout === value ? "bg-accent text-foreground" : "text-muted-foreground",
          )}
        >
          {value === "board" ? "Board" : "List"}
        </button>
      ))}
    </div>
  );

  // Step 4.04: tasks from meeting notes, offered while AI is on and the person can make tasks.
  const aiAvailable = useAiAvailable(canCreateAnyTask(me));
  const notesLink = aiAvailable && canCreateAnyTask(me) && (
    <Link
      to="/tasks/notes"
      aria-label="Tasks from notes"
      title="Tasks from notes"
      className="flex size-11 flex-none items-center justify-center rounded-sm border border-border bg-card text-foreground hover:text-foreground md:w-auto md:gap-1.5 md:rounded-lg md:px-3 md:text-base md:font-semibold md:no-underline"
    >
      <NotesIcon size={18} />
      <span className="hidden md:inline">From notes</span>
    </Link>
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

  const empty = (column: BoardColumn) =>
    filtered
      ? "No tasks match that."
      : column === "done"
        ? "Nothing finished yet."
        : column === "doing"
          ? "Nothing in progress. Start something from To do."
          : column === "review"
            ? "Nothing waiting for review."
            : "Nothing to do. Add a task when something comes up.";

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
              {notesLink}
              {calendarLink}
              {scopePicker}
            </div>
          </div>
          <div
            role="tablist"
            aria-label="Task status"
            className="flex gap-1 overflow-x-auto rounded-md border border-border bg-card p-1"
          >
            {/* Four columns don't fit a phone's width with their counts, so the tabs scroll sideways. */}
            {BOARD_COLUMNS.map((column) => (
              <button
                key={column.key}
                type="button"
                role="tab"
                aria-selected={tab === column.key}
                onClick={() =>
                  setSearch({ status: column.key === "todo" ? undefined : column.key })
                }
                className={cn(
                  "min-h-11 flex-1 cursor-pointer rounded-sm px-3 text-sm font-semibold whitespace-nowrap",
                  tab === column.key ? "bg-accent text-foreground" : "text-muted-foreground",
                )}
              >
                {column.label}
                {list.data ? ` · ${inStatus(column.key).length}` : ""}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2">{filters}</div>
          <div className="flex gap-2">
            <SavedViews search={search} onApply={applyView} onClear={clearView} compact />
          </div>
        </header>
        <div className="flex flex-col gap-2.5 px-5 pt-1 pb-[120px]">
          {list.isError && (
            <ErrorNote error={list.error} fallback="Couldn't load tasks. Reload to try again." />
          )}
          {setStatus.isError && (
            <ErrorNote error={setStatus.error} fallback="Couldn't save that. Try again." />
          )}
          {list.isPending && <ListSkeleton />}
          {list.data && inStatus(tab).length === 0 && (
            <p className="text-base text-muted-foreground">{empty(tab)}</p>
          )}
          {inStatus(tab).map((task) => (
            <PhoneCard
              key={task.id}
              task={task}
              now={now}
              timeZone={timeZone}
              action={cardAction(actor, task)}
              onAction={(action) => act(task, action)}
            />
          ))}
          {tab === "done" && olderDone}
        </div>
        <NewTaskFab />
      </div>

      {/* Laptop */}
      <div
        data-testid="tasks-laptop"
        className="hidden flex-col gap-[22px] px-8 pt-7 pb-10 md:flex"
      >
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
            {calendarLink}
            {scopePicker}
            {notesLink}
            <NewTaskButton />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {filters}
          {statusPicker}
          {layoutToggle}
          <span className="mx-1 hidden h-6 w-px bg-border lg:block" aria-hidden="true" />
          <SavedViews search={search} onApply={applyView} onClear={clearView} />
        </div>
        {list.isError && (
          <ErrorNote error={list.error} fallback="Couldn't load tasks. Reload to try again." />
        )}
        {layout === "list" ? (
          <section aria-label="Task list" className="rounded-lg border border-border bg-card">
            <div
              aria-hidden="true"
              className="grid grid-cols-[minmax(0,1fr)_minmax(0,160px)_minmax(0,160px)_120px_120px] gap-4 border-b border-border px-4 py-2 text-xs font-semibold text-muted-foreground"
            >
              <span>Task</span>
              <span>Project</span>
              <span>Person</span>
              <span>Status</span>
              <span>Due</span>
            </div>
            {list.isPending && <ListSkeleton rows={3} />}
            {list.data && listed.length === 0 && (
              <p className="px-4 py-3 text-sm text-secondary-foreground">
                {filtered
                  ? "No tasks match that."
                  : "No tasks yet. Add one when something comes up."}
              </p>
            )}
            <ul className="flex flex-col">
              {listed.map((task) => (
                <ListRow key={task.id} task={task} now={now} timeZone={timeZone} />
              ))}
            </ul>
            {(status === undefined || status === "done") && (
              <div className="border-t border-border px-4 py-2 empty:hidden">{olderDone}</div>
            )}
          </section>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(260px,1fr))] items-start gap-4">
            {columns.map((column) => (
              <section
                key={column.key}
                aria-label={column.label}
                className="flex flex-col gap-2.5 rounded-lg bg-muted p-3"
              >
                <h2 className="flex items-center gap-2 px-1.5 py-1 text-base font-bold">
                  {column.label}
                  <span className="rounded-lg bg-card px-2 py-px text-xs font-semibold text-muted-foreground">
                    {inStatus(column.key).length}
                  </span>
                </h2>
                {list.isPending && <ListSkeleton rows={2} />}
                {list.data && inStatus(column.key).length === 0 && (
                  <p className="px-1.5 pb-1 text-sm text-secondary-foreground">
                    {filtered ? "No tasks match that." : "Nothing here yet."}
                  </p>
                )}
                {inStatus(column.key).map((task) => (
                  <BoardCard key={task.id} task={task} now={now} timeZone={timeZone} />
                ))}
                {column.key === "done" && olderDone}
              </section>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

/** Step 5.09: loads done tasks finished before the list's last 14 days, a page at a time. */
function OlderDone(props: {
  hasOlder: boolean;
  loading: boolean;
  failed: boolean;
  onMore: () => void;
}) {
  if (!props.hasOlder && !props.failed) return null;
  return (
    <div className="flex flex-col gap-1">
      {props.failed && (
        <p role="alert" className="text-sm text-danger">
          Couldn&apos;t load older tasks. Try again.
        </p>
      )}
      {props.hasOlder && (
        <button
          type="button"
          onClick={props.onMore}
          disabled={props.loading}
          className="min-h-11 cursor-pointer rounded-md px-3 text-sm font-semibold text-link disabled:cursor-default disabled:opacity-60"
        >
          {props.loading ? "Loading…" : "Show older done tasks"}
        </button>
      )}
    </div>
  );
}
