import {
  type Actor,
  can,
  canMoveStatus,
  DEFAULT_TIME_ZONE,
  dueBucketIn,
  formatDueIn,
  formatOverdueIn,
  formatZonedWeekdayDay,
  type HomeResponse,
  type ListTasksResponse,
  okResponseSchema,
  queryKeys,
  type StatusMover,
  type TaskDetail,
  type TaskStatus,
  type TaskSummary,
} from "@tishu/shared";
import {
  type InfiniteData,
  type QueryClient,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { api } from "@/lib/api";

export type DueTone = "overdue" | "today" | "plain" | "done";

export const DUE_TEXT: Record<DueTone, string> = {
  overdue: "text-danger",
  today: "text-warn",
  plain: "text-muted-foreground",
  done: "text-ok",
};

export const DUE_CHIP: Record<DueTone, string> = {
  overdue: "bg-danger-soft text-danger",
  today: "bg-warn-soft text-warn",
  plain: "text-muted-foreground",
  done: "bg-ok-soft text-ok",
};

export const STATUS_LABELS: Record<TaskStatus, string> = {
  todo: "To do",
  doing: "In progress",
  submitted: "In review",
  changes_requested: "Changes asked",
  done: "Done",
};

/** The board's columns (step 1.13). "Changes asked" sits with In progress: the work is back with the member. */
export const BOARD_COLUMNS = [
  { key: "todo", label: "To do", statuses: ["todo"] },
  { key: "doing", label: "In progress", statuses: ["doing", "changes_requested"] },
  { key: "review", label: "In review", statuses: ["submitted"] },
  { key: "done", label: "Done", statuses: ["done"] },
] as const satisfies readonly { key: string; label: string; statuses: readonly TaskStatus[] }[];
export type BoardColumn = (typeof BOARD_COLUMNS)[number]["key"];

export const inColumn = (column: BoardColumn, status: TaskStatus) =>
  (BOARD_COLUMNS.find((c) => c.key === column)?.statuses as readonly TaskStatus[]).includes(status);

/** What the one button on a task card does: change the status, or open the task to hand in or review it. */
export type CardAction =
  { kind: "status"; label: string; status: TaskStatus } | { kind: "open"; label: string };

/**
 * The card's button for this member, from the same rules the server uses (`canMoveStatus`, `can`). Null when there's
 * nothing they can do from the card. The server still decides on every request.
 */
export function cardAction(
  actor: Actor | null,
  task: Pick<TaskSummary, "status" | "projectId" | "createdBy" | "assigneeId" | "reviewerId">,
): CardAction | null {
  if (!actor) return null;
  const who: StatusMover = {
    works: can(actor, "edit_task", { ...task, part: "status" }),
    reviews: can(actor, "review_submission", task),
    needsReview: task.reviewerId !== null,
  };
  const may = (to: TaskStatus) => canMoveStatus(task.status, to, who);
  switch (task.status) {
    case "todo":
      return may("doing") ? { kind: "status", label: "Start", status: "doing" } : null;
    case "doing":
    case "changes_requested":
      if (may("done")) return { kind: "status", label: "Mark done", status: "done" };
      return task.assigneeId === actor.id ? { kind: "open", label: "Hand in" } : null;
    case "submitted":
      return who.reviews ? { kind: "open", label: "Review" } : null;
    case "done":
      return may("todo") ? { kind: "status", label: "Reopen", status: "todo" } : null;
  }
}

/**
 * Home shows only the step that finishes a task: the tick box, or Hand in when someone else checks the work. Work not
 * started yet can be finished straight from Home too, so a to-do gets the same step it would get once started.
 */
export function homeAction(
  actor: Actor | null,
  task: Pick<TaskSummary, "status" | "projectId" | "createdBy" | "assigneeId" | "reviewerId">,
): CardAction | null {
  if (task.status === "todo") {
    const next = cardAction(actor, { ...task, status: "doing" });
    if (next && !(next.kind === "status" && next.status !== "done")) return next;
  }
  return cardAction(actor, task);
}

/** Days are the team's days: pass the team's timezone (screens get it from `useTeamTimeZone`). */
export function dueTone(
  task: Pick<TaskSummary, "status" | "dueAt">,
  now: number,
  timeZone = DEFAULT_TIME_ZONE,
): DueTone {
  if (task.status === "done") return "done";
  if (task.dueAt === null) return "plain";
  const bucket = dueBucketIn(task.dueAt, now, timeZone);
  return bucket === "overdue" ? "overdue" : bucket === "today" ? "today" : "plain";
}

export function dueText(
  task: Pick<TaskSummary, "status" | "dueAt" | "doneAt">,
  now: number,
  options: { short?: boolean; plainDone?: boolean; timeZone?: string } = {},
) {
  const timeZone = options.timeZone ?? DEFAULT_TIME_ZONE;
  if (task.status === "done") {
    const date = task.doneAt === null ? "Done" : formatZonedWeekdayDay(task.doneAt, timeZone);
    return options.plainDone || task.doneAt === null ? date : `Done · ${date}`;
  }
  if (task.dueAt === null) return "No deadline";
  return task.dueAt < now
    ? formatOverdueIn(task.dueAt, now, timeZone, options)
    : formatDueIn(task.dueAt, now, timeZone, options);
}

/** "" means any; NOBODY picks tasks no one has yet. */
export const NOBODY = "nobody";

/** The projects and people in the list, for its filters, each once and in name order. */
export function filterOptions(tasks: TaskSummary[]) {
  const projects = new Map<string, string>();
  const people = new Map<string, string>();
  for (const task of tasks) {
    projects.set(task.projectId, task.projectName);
    if (task.assigneeId && task.assigneeName) people.set(task.assigneeId, task.assigneeName);
  }
  const sorted = (map: Map<string, string>) =>
    [...map].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  return { projects: sorted(projects), people: sorted(people) };
}

export type DueFilter = "overdue" | "today" | "week" | "later" | "none";

/**
 * Whether a task falls in a due range, in the team's timezone (step 3.10): the same buckets as Home, plus tasks with
 * no date. A finished task is never overdue.
 */
export function inDueRange(
  task: Pick<TaskSummary, "dueAt" | "status">,
  due: DueFilter,
  now: number,
  timeZone: string,
) {
  if (task.dueAt === null) return due === "none";
  if (due === "none") return false;
  const bucket = dueBucketIn(task.dueAt, now, timeZone);
  return bucket === due && !(due === "overdue" && task.status === "done");
}

/**
 * Filters the list by its search words (title or key), project, person and, from step 3.10, the due range. The skill
 * filter is the server's, and the status is the board's columns.
 */
export function filterTasks(
  tasks: TaskSummary[],
  {
    words,
    projectId,
    personId,
    due,
  }: {
    words: string;
    projectId: string;
    personId: string;
    due?: { range: DueFilter; now: number; timeZone: string };
  },
) {
  const search = words.trim().toLowerCase();
  return tasks.filter(
    (t) =>
      (!search || t.title.toLowerCase().includes(search) || t.key.toLowerCase() === search) &&
      (!projectId || t.projectId === projectId) &&
      (!personId || (personId === NOBODY ? t.assigneeId === null : t.assigneeId === personId)) &&
      (!due || inDueRange(t, due.range, due.now, due.timeZone)),
  );
}

export function invalidateTask(queryClient: QueryClient, id?: string) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.allTasks }),
    queryClient.invalidateQueries({ queryKey: queryKeys.home }),
    queryClient.invalidateQueries({ queryKey: ["projects"] }),
    ...(id ? [queryClient.invalidateQueries({ queryKey: queryKeys.task(id) })] : []),
  ]);
}

/** A cached task list: one list, or the pages of older done tasks that "Show older" loads (step 5.09). */
export type TaskListData = ListTasksResponse | InfiniteData<ListTasksResponse>;

/** `current` with one task's status and finish time changed, in either shape of task list. */
export function withTaskStatus(
  current: TaskListData | undefined,
  id: string,
  status: TaskStatus,
  doneAt: number | null,
): TaskListData | undefined {
  const change = (list: ListTasksResponse): ListTasksResponse => ({
    ...list,
    tasks: list.tasks.map((t) => (t.id === id ? { ...t, status, doneAt } : t)),
  });
  if (!current) return current;
  if ("pages" in current) return { ...current, pages: current.pages.map(change) };
  return change(current);
}

/** Changes a task's status straight away. If the save fails, the refetch puts the real value back. */
export function useSetTaskStatus() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: TaskStatus }) =>
      api.patch(okResponseSchema, `/api/tasks/${id}`, { status }),
    onMutate: async ({ id, status }) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: queryKeys.allTasks }),
        queryClient.cancelQueries({ queryKey: queryKeys.home }),
        queryClient.cancelQueries({ queryKey: queryKeys.task(id) }),
      ]);
      const doneAt = status === "done" ? Date.now() : null;
      // The task lists, and the pages of older done tasks under them (step 5.09).
      queryClient.setQueriesData<TaskListData>({ queryKey: queryKeys.allTasks }, (current) =>
        withTaskStatus(current, id, status, doneAt),
      );
      queryClient.setQueryData<TaskDetail>(
        queryKeys.task(id),
        (current) => current && { ...current, status, doneAt },
      );
      if (status === "done") {
        const without = (list: TaskSummary[]) => list.filter((t) => t.id !== id);
        queryClient.setQueryData<HomeResponse>(
          queryKeys.home,
          (current) =>
            current && {
              ...current,
              toReview: without(current.toReview),
              overdue: without(current.overdue),
              today: without(current.today),
              week: without(current.week),
            },
        );
      }
    },
    onSettled: (_data, _error, { id }) => invalidateTask(queryClient, id),
  });
}
