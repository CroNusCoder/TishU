import {
  DEFAULT_TIME_ZONE,
  dueBucketIn,
  formatDueIn,
  formatOverdueIn,
  formatZonedWeekdayDay,
  type HomeResponse,
  type ListTasksResponse,
  type MeResponse,
  okResponseSchema,
  queryKeys,
  type TaskDetail,
  type TaskStatus,
  type TaskSummary,
} from "@tishu/shared";
import { type QueryClient, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { managesTeam } from "@/lib/me";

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
  done: "Done",
};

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

/** Filters the list by its search words (title or key), project and person. */
export function filterTasks(
  tasks: TaskSummary[],
  { words, projectId, personId }: { words: string; projectId: string; personId: string },
) {
  const search = words.trim().toLowerCase();
  return tasks.filter(
    (t) =>
      (!search || t.title.toLowerCase().includes(search) || t.key.toLowerCase() === search) &&
      (!projectId || t.projectId === projectId) &&
      (!personId || (personId === NOBODY ? t.assigneeId === null : t.assigneeId === personId)),
  );
}

/** The server decides, on every request. This only hides buttons that would be refused. */
export function canWork(
  me: MeResponse | null,
  task: Pick<TaskSummary, "assigneeId" | "createdBy">,
) {
  if (!me) return false;
  return managesTeam(me) || task.assigneeId === me.member.id || task.createdBy === me.member.id;
}

export function invalidateTask(queryClient: QueryClient, id?: string) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.allTasks }),
    queryClient.invalidateQueries({ queryKey: queryKeys.home }),
    queryClient.invalidateQueries({ queryKey: ["projects"] }),
    ...(id ? [queryClient.invalidateQueries({ queryKey: queryKeys.task(id) })] : []),
  ]);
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
      queryClient.setQueriesData<ListTasksResponse>({ queryKey: queryKeys.allTasks }, (current) =>
        current
          ? { tasks: current.tasks.map((t) => (t.id === id ? { ...t, status, doneAt } : t)) }
          : current,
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
